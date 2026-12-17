const express = require('express');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const { Op } = require('sequelize');
const {
  PrivateDocument,
  StoreOrder,
  ReturnRequest,
  User
} = require('../models');
const { authenticate, allowRoles } = require('../middleware/authorization');
const { recordAudit } = require('../utils/audit');
const { logError } = require('../utils/errorLogging');
const { enqueueDeletionJob } = require('../utils/deletionJobs');
const {
  createPrivateDocumentKey,
  ensureLocalStorageDirectories,
  getLocalUploadDirectory,
  getMaxDocumentBytes,
  getDocumentMetadata,
  storeLocalUploadFile,
  deleteDocumentObject,
  isLocalStorageKey,
  readDocumentObject
} = require('../utils/documentStorage');

const router = express.Router();
const admins = [authenticate, allowRoles('ADMIN', 'SUPER_ADMIN')];
const ENTITY_TYPES = ['order', 'return', 'customer'];
const MAX_PAGE_SIZE = 200;

function httpError(status, message, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

function parseEntityType(value) {
  const entityType = String(value || '').trim().toLowerCase();
  if (!ENTITY_TYPES.includes(entityType)) {
    throw httpError(400, 'Type de document invalide.', 'INVALID_ENTITY_TYPE');
  }
  return entityType;
}

function parseEntityId(value, label = 'Identifiant') {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw httpError(400, `${label} invalide.`, 'INVALID_ID');
  }
  return parsed;
}

function safeFileName(value) {
  const base = String(value || '').split(/[\\/]/).pop() || 'document';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
    .trim()
    .slice(0, 200);
  return cleaned || 'document';
}

function contentDispositionFor(fileName) {
  const fallback = fileName
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_') || 'document';
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

function serializeDocument(document) {
  return {
    id: document.id,
    entityType: document.entityType,
    entityId: document.entityId,
    fileName: document.fileName,
    mimeType: document.mimeType,
    fileSize: Number(document.fileSize) || 0,
    uploadedBy: document.uploadedBy || null,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt
  };
}

async function assertTargetExists(entityType, entityId) {
  const Model = {
    order: StoreOrder,
    return: ReturnRequest,
    customer: User
  }[entityType];
  const target = await Model.findByPk(entityId, { attributes: ['id'] });
  if (!target) {
    throw httpError(404, 'Élément lié introuvable.', 'DOCUMENT_TARGET_NOT_FOUND');
  }
}

function customerLabel(user) {
  return [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim() || user?.email || '';
}

function uploadPrivateDocument(req, res, next) {
  const upload = multer({
    storage: multer.diskStorage({
      destination(_request, _file, callback) {
        ensureLocalStorageDirectories()
          .then(() => callback(null, getLocalUploadDirectory()))
          .catch(callback);
      },
      filename(_request, _file, callback) {
        callback(null, crypto.randomUUID());
      }
    }),
    limits: { fileSize: getMaxDocumentBytes(), files: 1 }
  }).single('file');
  upload(req, res, next);
}

router.get('/admin/documents/targets', ...admins, async (req, res, next) => {
  try {
    const entityType = parseEntityType(req.query.entityType || req.query.type);
    const q = String(req.query.q || '').trim();
    const like = `%${q}%`;
    const numeric = /^\d+$/.test(q) ? Number(q) : null;
    const validNumeric = Number.isSafeInteger(numeric) && numeric > 0 ? numeric : null;
    let items = [];

    if (entityType === 'order') {
      const where = {};
      if (q) {
        where[Op.or] = [
          ...(validNumeric ? [{ id: validNumeric }] : []),
          { orderNumber: { [Op.like]: like } },
          { customerEmail: { [Op.like]: like } }
        ];
      }
      const orders = await StoreOrder.findAll({
        where,
        include: [{ model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'email'], required: false }],
        order: [['createdAt', 'DESC']],
        limit: 100
      });
      items = orders.map((order) => ({
        id: order.id,
        label: [
          `#${order.id}`,
          order.orderNumber || null,
          customerLabel(order.user) || order.customerEmail || null
        ].filter(Boolean).join(' · ')
      }));
    } else if (entityType === 'return') {
      const where = {};
      if (q) {
        where[Op.or] = [
          ...(validNumeric ? [{ id: validNumeric }] : []),
          { rmaNumber: { [Op.like]: like } }
        ];
      }
      const returns = await ReturnRequest.findAll({
        where,
        include: [{ model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'email'], required: false }],
        order: [['requestedAt', 'DESC']],
        limit: 100
      });
      items = returns.map((request) => ({
        id: request.id,
        label: [
          `#${request.id}`,
          request.rmaNumber || null,
          customerLabel(request.user) || request.user?.email || null
        ].filter(Boolean).join(' · ')
      }));
    } else {
      const where = {};
      if (q) {
        where[Op.or] = [
          ...(validNumeric ? [{ id: validNumeric }] : []),
          { email: { [Op.like]: like } },
          { firstName: { [Op.like]: like } },
          { lastName: { [Op.like]: like } }
        ];
      }
      const customers = await User.findAll({
        where,
        attributes: ['id', 'firstName', 'lastName', 'email'],
        order: [['createdAt', 'DESC']],
        limit: 100
      });
      items = customers.map((user) => ({
        id: user.id,
        label: [customerLabel(user), user.email || null].filter(Boolean).join(' · ')
      }));
    }

    res.set('Cache-Control', 'private, no-store');
    res.json({ items });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/documents', ...admins, async (req, res, next) => {
  try {
    const where = {};
    const typeValue = req.query.entityType || req.query.type;
    if (typeValue !== undefined && typeValue !== '') {
      where.entityType = parseEntityType(typeValue);
    }
    const entityIdValue = req.query.entityId || req.query.targetId;
    if (entityIdValue !== undefined && entityIdValue !== '') {
      if (!where.entityType) {
        throw httpError(400, 'Le type est requis avec l’identifiant.', 'INVALID_ENTITY_TYPE');
      }
      where.entityId = parseEntityId(entityIdValue);
    }
    const q = String(req.query.q || '').trim();
    if (q) where.fileName = { [Op.like]: `%${q}%` };
    const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Number(req.query.limit) || 100));
    const documents = await PrivateDocument.findAll({
      where,
      order: [['createdAt', 'DESC']],
      limit
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({ items: documents.map(serializeDocument), total: documents.length });
  } catch (error) {
    next(error);
  }
});

router.post('/admin/documents', ...admins, uploadPrivateDocument, async (req, res, next) => {
  const temporaryPath = req.file?.path;
  let storageKey = null;
  try {
    const entityType = parseEntityType(req.body.entityType || req.body.type);
    const entityId = parseEntityId(req.body.entityId ?? req.body.targetId);
    await assertTargetExists(entityType, entityId);
    if (!req.file) {
      throw httpError(400, 'Aucun fichier reçu.', 'INVALID_UPLOAD');
    }
    if (!Number.isFinite(req.file.size) || req.file.size < 1) {
      throw httpError(400, 'Fichier vide.', 'INVALID_UPLOAD');
    }
    if (req.file.size > getMaxDocumentBytes()) {
      throw httpError(413, 'Le fichier dépasse la taille maximale autorisée.', 'UPLOAD_TOO_LARGE');
    }

    const fileName = safeFileName(req.file.originalname);
    storageKey = createPrivateDocumentKey();
    await storeLocalUploadFile({ sourcePath: req.file.path, key: storageKey });

    let metadata;
    try {
      metadata = await getDocumentMetadata(storageKey);
    } catch (error) {
      await deleteDocumentObject(storageKey).catch(() => {});
      storageKey = null;
      throw error;
    }
    const fileSize = Number(metadata.ContentLength);
    if (!Number.isFinite(fileSize) || fileSize < 1 || fileSize > getMaxDocumentBytes()) {
      await deleteDocumentObject(storageKey).catch(() => {});
      storageKey = null;
      throw httpError(400, 'Le fichier déposé est invalide.', 'INVALID_UPLOAD');
    }

    const document = await PrivateDocument.create({
      entityType,
      entityId,
      fileName,
      storageKey,
      mimeType: metadata.DetectedContentType || 'application/octet-stream',
      fileSize,
      uploadedBy: req.user.id
    });
    storageKey = null; // le fichier appartient maintenant à la ligne créée

    await recordAudit(req, 'UPLOAD_PRIVATE_DOCUMENT', 'PrivateDocument', document.id, {
      entityType: document.entityType,
      entityId: document.entityId,
      fileName: document.fileName,
      fileSize: document.fileSize
    });
    res.status(201).json({ document: serializeDocument(document) });
  } catch (error) {
    if (storageKey) {
      await deleteDocumentObject(storageKey).catch(() => {});
    }
    next(error);
  } finally {
    if (temporaryPath) {
      try {
        await fs.promises.rm(temporaryPath, { force: true });
      } catch (cleanupError) {
        logError('Échec du nettoyage du fichier temporaire :', cleanupError);
      }
    }
  }
});

router.get('/admin/documents/:id/download', ...admins, async (req, res, next) => {
  try {
    const document = await PrivateDocument.findByPk(parseEntityId(req.params.id, 'Document'));
    if (!document || !isLocalStorageKey(document.storageKey)) {
      return res.status(404).json({ message: 'Document introuvable.' });
    }
    let buffer;
    try {
      buffer = await readDocumentObject(document.storageKey);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return res.status(404).json({ message: 'Document introuvable.' });
      }
      throw error;
    }
    const fileName = safeFileName(document.fileName);
    res.setHeader('Content-Type', document.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDispositionFor(fileName));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Length', buffer.length);
    await recordAudit(req, 'DOWNLOAD_PRIVATE_DOCUMENT', 'PrivateDocument', document.id, {
      entityType: document.entityType,
      entityId: document.entityId,
      fileName: document.fileName
    });
    res.send(buffer);
  } catch (error) {
    next(error);
  }
});

router.delete('/admin/documents/:id', ...admins, async (req, res, next) => {
  try {
    const document = await PrivateDocument.findByPk(parseEntityId(req.params.id, 'Document'));
    if (!document) return res.status(404).json({ message: 'Document introuvable.' });
    try {
      await deleteDocumentObject(document.storageKey);
    } catch (error) {
      logError(`Échec de la suppression du fichier du document ${document.id} :`, error);
      try {
        await enqueueDeletionJob({
          storageKey: document.storageKey,
          error,
          source: 'private-document'
        });
      } catch (queueError) {
        logError(`Échec de la mise en file de suppression du document ${document.id} :`, queueError);
        throw error;
      }
    }
    await recordAudit(req, 'DELETE_PRIVATE_DOCUMENT', 'PrivateDocument', document.id, {
      entityType: document.entityType,
      entityId: document.entityId,
      fileName: document.fileName
    });
    await document.destroy();
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

module.exports = { router };
