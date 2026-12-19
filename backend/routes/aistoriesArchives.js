'use strict';

/**
 * Routes admin de l'onglet « Archives AI stories » (lecture seule + suppression
 * après 10 ans). Toutes les routes sont réservées à ADMIN / SUPER_ADMIN.
 */

const express = require('express');
const { z } = require('zod');
const { Op } = require('sequelize');
const {
  AiStoriesCommandeArchive,
  AiStoriesPaiementArchive,
  AiStoriesFactureArchive,
  AiStoriesConsentementArchive,
  AiStoriesRetractationArchive,
  AiStoriesResiliationArchive
} = require('../models');
const { authenticate, allowRoles } = require('../middleware/authorization');
const { validateBody } = require('../middleware/validation');
const { readBackupDetails } = require('../services/backupHealth');
const { renderInvoicePdf } = require('../utils/orderInvoice');
const { toCsv } = require('../utils/csv');
const {
  effectiveDeletionDateAttributes,
  effectiveDeletionDateFilter,
  effectiveDeletionDateValue,
  deleteArchivedCommandes,
  logAudit
} = require('../utils/aistoriesArchives');

const router = express.Router();
const admins = [authenticate, allowRoles('ADMIN', 'SUPER_ADMIN')];
const deleteBatchSchema = z.object({
  ids: z.array(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).max(1000).optional().default([]),
  allOver10Years: z.boolean().optional().default(false),
  q: z.string().trim().max(200).optional(),
  type: z.enum(['achat', 'abonnement']).optional(),
  from: z.string().trim().max(32).optional(),
  to: z.string().trim().max(32).optional(),
  minAmount: z.union([z.string().trim().max(32), z.number()]).optional(),
  maxAmount: z.union([z.string().trim().max(32), z.number()]).optional()
}).strict();

function httpError(status, message, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

function parseId(value, label = 'Identifiant') {
  const raw = String(value ?? '').trim();
  if (!/^\d+$/.test(raw)) {
    const error = new Error(`${label} invalide.`);
    error.status = 400;
    throw error;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    const error = new Error(`${label} invalide.`);
    error.status = 400;
    throw error;
  }
  return parsed;
}

function parseDate(value, endOfDay = false) {
  if (!value) return null;
  const raw = String(value).trim();
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  if (endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    date.setUTCHours(23, 59, 59, 999);
  }
  return date;
}

function hasFilterValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function validateDeleteFilters(body) {
  const filters = {};
  if (hasFilterValue(body.q)) filters.q = String(body.q).trim();
  if (hasFilterValue(body.type)) {
    if (!['achat', 'abonnement'].includes(String(body.type))) {
      throw httpError(400, 'Type de filtre invalide.', 'ARCHIVE_FILTER_INVALID');
    }
    filters.type = String(body.type);
  }
  let from = null;
  let to = null;
  if (hasFilterValue(body.from)) {
    from = parseDate(body.from);
    if (!from) throw httpError(400, 'Date de début de filtre invalide.', 'ARCHIVE_FILTER_INVALID');
    filters.from = String(body.from).trim();
  }
  if (hasFilterValue(body.to)) {
    to = parseDate(body.to, true);
    if (!to) throw httpError(400, 'Date de fin de filtre invalide.', 'ARCHIVE_FILTER_INVALID');
    filters.to = String(body.to).trim();
  }
  if (from && to && from > to) {
    throw httpError(400, 'La date de début doit précéder la date de fin.', 'ARCHIVE_FILTER_INVALID');
  }
  let minAmount = null;
  let maxAmount = null;
  for (const key of ['minAmount', 'maxAmount']) {
    if (!hasFilterValue(body[key])) continue;
    const amount = Number(body[key]);
    if (!Number.isFinite(amount) || amount < 0) {
      throw httpError(400, 'Montant de filtre invalide.', 'ARCHIVE_FILTER_INVALID');
    }
    if (key === 'minAmount') minAmount = amount;
    else maxAmount = amount;
    filters[key] = amount;
  }
  if (minAmount !== null && maxAmount !== null && minAmount > maxAmount) {
    throw httpError(400, 'Le montant minimum doit être inférieur ou égal au montant maximum.', 'ARCHIVE_FILTER_INVALID');
  }
  return filters;
}

function buildWhere(query = {}, now = new Date()) {
  const where = {};
  const q = String(query.q || '').trim().slice(0, 200);
  if (q) {
    const like = `%${q}%`;
    where[Op.or] = [
      { numero_commande: { [Op.like]: like } },
      { client_nom: { [Op.like]: like } },
      { client_email: { [Op.like]: like } }
    ];
  }
  if (query.type && ['achat', 'abonnement'].includes(String(query.type))) {
    where.type_commande = String(query.type);
  }
  const from = parseDate(query.from);
  const to = parseDate(query.to, true);
  if (from || to) {
    where.date_paiement = {};
    if (from) where.date_paiement[Op.gte] = from;
    if (to) where.date_paiement[Op.lte] = to;
  }
  const minAmount = query.minAmount === undefined || query.minAmount === '' ? NaN : Number(query.minAmount);
  const maxAmount = query.maxAmount === undefined || query.maxAmount === '' ? NaN : Number(query.maxAmount);
  if (Number.isFinite(minAmount) || Number.isFinite(maxAmount)) {
    where.prix_total = {};
    if (Number.isFinite(minAmount)) where.prix_total[Op.gte] = minAmount;
    if (Number.isFinite(maxAmount)) where.prix_total[Op.lte] = maxAmount;
  }
  if (String(query.over10Years || '').toLowerCase() === 'true') {
    const existingAnd = Array.isArray(where[Op.and]) ? where[Op.and] : [];
    where[Op.and] = [...existingAnd, effectiveDeletionDateFilter(now)];
  }
  return where;
}

function serializeListItem(commande, now = new Date()) {
  const effectiveDate = effectiveDeletionDateValue(commande);
  const suppressionDate = effectiveDate ? new Date(effectiveDate) : null;
  return {
    id: commande.id,
    numero_commande: commande.numero_commande,
    date_paiement: commande.date_paiement,
    date_archivage: commande.date_archivage,
    client_nom: commande.client_nom,
    client_email: commande.client_email,
    type_commande: commande.type_commande,
    prix_total: commande.prix_total,
    devise: commande.devise,
    date_suppression_autorisee: effectiveDate,
    supprimable: Boolean(suppressionDate && suppressionDate <= now),
    numero_facture: commande.numero_facture || null,
    facture_disponible: Boolean(commande.numero_facture)
  };
}

router.get('/admin/aistories-archives', ...admins, async (req, res, next) => {
  try {
    const rawPage = Number(req.query.page);
    const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1;
    const rawLimit = Number(req.query.limit);
    const limit = Number.isSafeInteger(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 20;
    const now = new Date();
    const where = buildWhere(req.query, now);
    const result = await AiStoriesCommandeArchive.findAndCountAll({
      where,
      attributes: effectiveDeletionDateAttributes(),
      order: [['date_archivage', 'DESC'], ['id', 'DESC']],
      limit,
      offset: (page - 1) * limit
    });
    await logAudit({
      action: 'ARCHIVE_LIST',
      idAdmin: req.user.id,
      ip: req.ip,
      detail: {
        page,
        limit,
        total: result.count,
        filtres: {
          q: req.query.q ? String(req.query.q).slice(0, 200) : null,
          type: req.query.type || null,
          from: req.query.from || null,
          to: req.query.to || null,
          minAmount: req.query.minAmount || null,
          maxAmount: req.query.maxAmount || null,
          over10Years: req.query.over10Years || null
        }
      }
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({
      items: result.rows.map((commande) => serializeListItem(commande, now)),
      total: result.count,
      page,
      limit,
      lastBackup: readBackupDetails()
    });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/aistories-archives/export.csv', ...admins, async (req, res, next) => {
  try {
    const now = new Date();
    const where = buildWhere(req.query, now);
    const rawIds = String(req.query.ids || '').trim();
    let ids = [];
    if (rawIds) {
      const parts = rawIds.split(',').map((value) => value.trim()).filter(Boolean);
      if (!parts.length || parts.length > 5000 || parts.some((value) => !/^\d+$/.test(value))) {
        throw httpError(400, 'Identifiants invalides.', 'ARCHIVE_SELECTION_EMPTY');
      }
      ids = parts.map((value) => Number(value));
      if (ids.some((value) => !Number.isSafeInteger(value) || value < 1)) {
        throw httpError(400, 'Identifiants invalides.', 'ARCHIVE_SELECTION_EMPTY');
      }
    }
    if (ids.length) where.id = { [Op.in]: ids };
    const commandes = await AiStoriesCommandeArchive.findAll({
      where,
      attributes: effectiveDeletionDateAttributes(),
      order: [['date_archivage', 'DESC'], ['id', 'DESC']],
      limit: 5000
    });
    const rows = [
      ['Numero de commande', 'Date de paiement', 'Date d archivage', 'Client', 'Email', 'Type', 'Prix total', 'Devise', 'Date de suppression autorisee'],
      ...commandes.map((commande) => {
        const effectiveDate = effectiveDeletionDateValue(commande);
        return [
          commande.numero_commande,
          commande.date_paiement ? new Date(commande.date_paiement).toISOString() : '',
          commande.date_archivage ? new Date(commande.date_archivage).toISOString() : '',
          commande.client_nom || '',
          commande.client_email || '',
          commande.type_commande,
          Number(commande.prix_total).toFixed(2),
          commande.devise,
          effectiveDate ? new Date(effectiveDate).toISOString() : ''
        ];
      })
    ];
    await logAudit({
      action: 'ARCHIVE_EXPORT',
      idAdmin: req.user.id,
      ip: req.ip,
      detail: {
        count: commandes.length,
        ids: ids.length ? ids : null,
        filtres: {
          q: req.query.q ? String(req.query.q).slice(0, 200) : null,
          type: req.query.type || null,
          from: req.query.from || null,
          to: req.query.to || null,
          minAmount: req.query.minAmount || null,
          maxAmount: req.query.maxAmount || null
        }
      }
    });
    res.set('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="archives-ai-stories-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(`\uFEFF${toCsv(rows)}`);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/aistories-archives/delete-batch', ...admins, validateBody(deleteBatchSchema), async (req, res, next) => {
  try {
    const allOver10Years = req.body.allOver10Years === true;
    const ids = req.body.ids || [];
    if (!allOver10Years && !ids.length) {
      throw httpError(400, 'Aucune commande sélectionnée.', 'ARCHIVE_SELECTION_EMPTY');
    }
    const filters = allOver10Years ? validateDeleteFilters(req.body) : {};
    const filterWhere = Object.keys(filters).length ? buildWhere(filters) : null;
    const result = await deleteArchivedCommandes({
      ids,
      allOver10Years,
      filterWhere,
      adminId: req.user.id,
      ip: req.ip
    });
    res.set('Cache-Control', 'private, no-store');
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/aistories-archives/:id', ...admins, async (req, res, next) => {
  try {
    const id = parseId(req.params.id, 'Archive');
    const commande = await AiStoriesCommandeArchive.findByPk(id, {
      attributes: effectiveDeletionDateAttributes(),
      include: [
        { model: AiStoriesPaiementArchive, as: 'paiements' },
        { model: AiStoriesFactureArchive, as: 'factures' },
        { model: AiStoriesConsentementArchive, as: 'consentements' },
        { model: AiStoriesRetractationArchive, as: 'retractations' },
        { model: AiStoriesResiliationArchive, as: 'resiliations' }
      ]
    });
    if (!commande) throw httpError(404, 'Archive introuvable.');
    await logAudit({
      action: 'ARCHIVE_VIEW',
      idCommande: commande.numero_commande,
      idAdmin: req.user.id,
      ip: req.ip,
      detail: { archiveId: commande.id }
    });
    const value = commande.toJSON();
    const now = new Date();
    res.set('Cache-Control', 'private, no-store');
    res.json({
      commande: {
        ...serializeListItem(commande, now),
        statut: value.statut,
        historique_statuts: value.historique_statuts || [],
        adresse_facturation: value.adresse_facturation || null,
        plan_ou_produit: value.plan_ou_produit || null,
        mode_paiement: value.mode_paiement || null,
        reference_transaction: value.reference_transaction || null,
        date_conservation_fin: value.date_conservation_fin || null,
        archive_par: value.archive_par || null,
        snapshot: value.snapshot || null
      },
      paiements: (value.paiements || []).sort((a, b) => a.id - b.id),
      factures: (value.factures || []).sort((a, b) => a.id - b.id),
      consentements: (value.consentements || []).sort((a, b) => a.id - b.id),
      retractations: (value.retractations || []).sort((a, b) => a.id - b.id),
      resiliations: (value.resiliations || []).sort((a, b) => a.id - b.id)
    });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/aistories-archives/:id/facture', ...admins, async (req, res, next) => {
  try {
    const id = parseId(req.params.id, 'Archive');
    const commande = await AiStoriesCommandeArchive.findByPk(id);
    if (!commande) throw httpError(404, 'Archive introuvable.');
    const where = { id_commande_archive: commande.id };
    if (req.query.factureId) where.id = parseId(req.query.factureId, 'Facture');
    const facture = await AiStoriesFactureArchive.findOne({ where, order: [['id', 'ASC']] });
    if (!facture) throw httpError(404, 'Facture introuvable dans l’archive.');
    const snapshot = typeof facture.snapshot === 'string' ? JSON.parse(facture.snapshot) : (facture.snapshot || {});
    const pdf = await renderInvoicePdf({
      number: facture.numero_facture || `ARCHIVE-${facture.id}`,
      issuedAt: facture.date_facture || facture.date_archivage,
      currency: facture.devise,
      total: facture.prix_total,
      snapshot
    });
    await logAudit({
      action: 'ARCHIVE_VIEW',
      idCommande: commande.numero_commande,
      idAdmin: req.user.id,
      ip: req.ip,
      detail: { archiveId: commande.id, factureId: facture.id, telechargementFacture: true }
    });
    const filename = `facture-${facture.numero_facture || `archive-${facture.id}`}.pdf`;
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(pdf);
  } catch (error) {
    next(error);
  }
});

router.delete('/admin/aistories-archives/:id', ...admins, async (req, res, next) => {
  try {
    const id = parseId(req.params.id, 'Archive');
    const commande = await AiStoriesCommandeArchive.findByPk(id);
    if (!commande) throw httpError(404, 'Archive introuvable.');
    const result = await deleteArchivedCommandes({
      ids: [id],
      adminId: req.user.id,
      ip: req.ip
    });
    res.set('Cache-Control', 'private, no-store');
    res.json(result);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
