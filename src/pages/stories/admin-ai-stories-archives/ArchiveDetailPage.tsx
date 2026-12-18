import { useEffect, useState } from 'react';
import { ArrowLeft, Download, Loader2, Lock, Trash2 } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '@/lib/api';
import { useAdminLanguage } from '@/hooks/useLanguage';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import type { ArchiveDetailResponse, IneligibleEntry } from './types';
import { copy } from './translations';
import {
  consentTypeLabel,
  downloadBlob,
  formatAddressLines,
  formatAmount,
  formatDate,
  formatDateTime,
  formatProductLines,
  motifLabel,
  paymentMethodLabel,
  resiliationLabel,
  statusLabel
} from './format';
import { IneligibleList } from './IneligibleList';
import { DeleteDialog } from './DeleteDialog';

export function AdminAiStoriesArchiveDetailPage() {
  const language = useAdminLanguage();
  const text = copy[language];
  const { archiveId } = useParams();
  const navigate = useNavigate();
  const { user, isLoading } = useStoryAuth();
  const [detail, setDetail] = useState<ArchiveDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ineligible, setIneligible] = useState<IneligibleEntry[] | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [invoiceBusyId, setInvoiceBusyId] = useState<number | null>(null);

  useEffect(() => {
    if (!user || !['ADMIN', 'SUPER_ADMIN'].includes(user.role) || !archiveId) return;
    let active = true;
    setLoading(true);
    setError(null);
    api.get<ArchiveDetailResponse>(`/admin/aistories-archives/${archiveId}`)
      .then((response) => { if (active) setDetail(response); })
      .catch((caught: unknown) => { if (active) setError(caught instanceof Error ? caught.message : text.error); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [archiveId, user?.id, user?.role, text.error]);

  if (isLoading) return <main role="status" className="grid min-h-screen place-items-center text-slate-600"><Loader2 className="animate-spin" aria-hidden="true" /><span className="sr-only">{text.loading}</span></main>;
  if (!user) return <Link to={`/${language}/admin/login`}>{text.back}</Link>;
  if (!['ADMIN', 'SUPER_ADMIN'].includes(user.role)) return <p className="p-6 text-sm text-red-700">{text.error}</p>;

  async function downloadInvoice(factureId: number, numeroFacture?: string | null) {
    if (!archiveId) return;
    setInvoiceBusyId(factureId);
    setError(null);
    try {
      const blob = await api.getBlob(`/admin/aistories-archives/${archiveId}/facture?factureId=${factureId}`);
      const filename = `facture-${String(numeroFacture || `archive-${factureId}`).replace(/[^A-Za-z0-9._-]/g, '_')}.pdf`;
      downloadBlob(blob, filename);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : text.error);
    } finally {
      setInvoiceBusyId(null);
    }
  }

  async function confirmDelete() {
    if (!archiveId) return;
    setDeleteBusy(true);
    setError(null);
    setIneligible(null);
    try {
      await api.delete(`/admin/aistories-archives/${archiveId}`);
      navigate(`/${language}/admin/archives/aistories`, { replace: true });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : text.error);
      setIneligible(caught instanceof ApiError && caught.ineligible?.length ? caught.ineligible : null);
      setDialogOpen(false);
    } finally {
      setDeleteBusy(false);
    }
  }

  const commande = detail?.commande;
  const factures = detail?.factures || [];
  const paiements = detail?.paiements || [];
  const consentements = detail?.consentements || [];
  const retractations = detail?.retractations || [];
  const resiliations = detail?.resiliations || [];
  const addressLines = formatAddressLines(commande?.adresse_facturation, language);
  const productLines = formatProductLines(commande?.plan_ou_produit, language);

  return <main className="mx-auto max-w-6xl space-y-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Link to={`/${language}/admin/archives/aistories`} className="inline-flex items-center gap-2 text-sm font-semibold text-emerald-800"><ArrowLeft size={16} aria-hidden="true" /> {text.back}</Link>
      {commande && <button type="button" disabled={!commande.supprimable} title={!commande.supprimable ? `${text.conservationUntil} ${formatDate(commande.date_suppression_autorisee, language)}` : undefined} onClick={() => setDialogOpen(true)} className="inline-flex items-center gap-2 rounded-xl bg-red-700 px-4 py-2 text-sm font-bold text-white disabled:cursor-not-allowed disabled:bg-slate-300">
        {commande.supprimable ? <Trash2 size={16} aria-hidden="true" /> : <Lock size={16} aria-hidden="true" />} {text.delete}
      </button>}
    </div>

    <p className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-900"><Lock size={16} aria-hidden="true" /> {text.readOnly}</p>
    {error && <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm font-semibold text-red-800">{error}</p>}
    {ineligible && <IneligibleList entries={ineligible} language={language} />}
    {loading && <div role="status" className="grid place-items-center py-16 text-slate-500"><Loader2 className="animate-spin" aria-hidden="true" /><span className="sr-only">{text.loading}</span></div>}
    {!loading && commande && <>
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h1 className="text-2xl font-black text-slate-900">{commande.numero_commande}</h1>
        <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <div><dt className="text-slate-500">{text.client}</dt><dd className="font-semibold text-slate-900">{commande.client_nom || '—'}</dd><dd className="text-slate-600">{commande.client_email || ''}</dd></div>
          <div><dt className="text-slate-500">{text.type}</dt><dd className="font-semibold text-slate-900">{commande.type_commande === 'abonnement' ? text.subscription : text.purchase}</dd></div>
          <div><dt className="text-slate-500">{text.total}</dt><dd className="font-semibold text-slate-900">{formatAmount(commande.prix_total, commande.devise, language)}</dd></div>
          <div><dt className="text-slate-500">{text.paymentDate}</dt><dd className="font-semibold text-slate-900">{formatDate(commande.date_paiement, language)}</dd></div>
          <div><dt className="text-slate-500">{text.archiveDate}</dt><dd className="font-semibold text-slate-900">{formatDate(commande.date_archivage, language)}</dd></div>
          <div><dt className="text-slate-500">{text.deletionAllowed}</dt><dd className="font-semibold text-slate-900">{formatDate(commande.date_suppression_autorisee, language)}</dd></div>
          <div><dt className="text-slate-500">{text.status}</dt><dd className="font-semibold text-slate-900">{statusLabel(commande.statut, language)}</dd></div>
          <div><dt className="text-slate-500">{text.paymentMethod}</dt><dd className="font-semibold text-slate-900">{paymentMethodLabel(commande.mode_paiement, language)}</dd></div>
          <div><dt className="text-slate-500">{text.reference}</dt><dd className="break-all font-mono text-xs text-slate-700">{commande.reference_transaction || '—'}</dd></div>
          <div><dt className="text-slate-500">{text.archivedBy}</dt><dd className="font-semibold text-slate-900">{commande.archive_par || '—'}</dd></div>
        </dl>
        {commande.adresse_facturation && <div className="mt-4 rounded-xl bg-slate-50 p-4 text-sm text-slate-700">
          <p className="font-semibold">{text.billingAddress}</p>
          {addressLines.length
            ? <ul className="mt-2 space-y-1">{addressLines.map((line, index) => <li key={index}>{line}</li>)}</ul>
            : <p className="mt-2 text-slate-500">{text.noData}</p>}
        </div>}
        {commande.plan_ou_produit && <div className="mt-4 rounded-xl bg-slate-50 p-4 text-sm text-slate-700">
          <p className="font-semibold">{text.planProduct}</p>
          {productLines.length
            ? <ul className="mt-2 space-y-1">{productLines.map((line, index) => <li key={index}>{line}</li>)}</ul>
            : <p className="mt-2 text-slate-500">{text.noData}</p>}
        </div>}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-bold text-slate-900">{text.payments}</h2>
        {!paiements.length ? <p className="mt-2 text-sm text-slate-500">{text.noData}</p> : <div className="mt-3 overflow-x-auto"><table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th scope="col" className="px-3 py-2 text-start">{text.date}</th><th scope="col" className="px-3 py-2 text-start">{text.amount}</th><th scope="col" className="px-3 py-2 text-start">{text.method}</th><th scope="col" className="px-3 py-2 text-start">{text.reference}</th><th scope="col" className="px-3 py-2 text-start">{text.status}</th></tr></thead>
          <tbody>{paiements.map((paiement) => <tr key={String(paiement.id)} className="border-t border-slate-100">
            <td className="whitespace-nowrap px-3 py-2">{formatDate(String(paiement.date_paiement || ''), language)}</td>
            <td className="whitespace-nowrap px-3 py-2 font-semibold">{formatAmount(String(paiement.montant ?? ''), String(paiement.devise || ''), language)}</td>
            <td className="px-3 py-2">{paymentMethodLabel(paiement.mode_paiement, language)}</td>
            <td className="px-3 py-2 font-mono text-xs">{String(paiement.reference_transaction || '—')}</td>
            <td className="px-3 py-2">{statusLabel(paiement.statut, language)}</td>
          </tr>)}</tbody>
        </table></div>}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-bold text-slate-900">{text.invoices}</h2>
        {!factures.length ? <p className="mt-2 text-sm text-slate-500">{text.noData}</p> : <ul className="mt-3 space-y-2">{factures.map((facture) => <li key={String(facture.id)} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 text-sm">
          <div><p className="font-semibold text-slate-900">{String(facture.numero_facture || `Archive-${facture.id}`)}</p><p className="text-xs text-slate-500">{formatDate(String(facture.date_facture || ''), language)} · {formatAmount(String(facture.prix_total ?? ''), String(facture.devise || ''), language)}</p></div>
          <button type="button" onClick={() => void downloadInvoice(Number(facture.id), facture.numero_facture ? String(facture.numero_facture) : null)} disabled={invoiceBusyId === Number(facture.id)} className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50"><Download size={14} aria-hidden="true" /> {invoiceBusyId === Number(facture.id) ? text.loading : text.downloadInvoice}</button>
        </li>)}</ul>}
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <h2 className="text-lg font-bold text-slate-900">{text.consents}</h2>
          {!consentements.length ? <p className="mt-2 text-sm text-slate-500">{text.noData}</p> : <ul className="mt-3 space-y-2 text-sm">{consentements.map((consentement) => <li key={String(consentement.id)} className="rounded-xl bg-slate-50 p-3">
            <p className="font-semibold text-slate-900">{consentTypeLabel(consentement.type_consentement, language)} · {consentement.consenti ? text.yes : text.no}</p>
            <p className="text-xs text-slate-600">{text.termsVersion} : {String(consentement.version_cgv || '—')} · {text.ipAddress} : {String(consentement.adresse_ip || '—')}</p>
            <p className="text-xs text-slate-600">{formatDateTime(String(consentement.date_consentement || ''), language)}</p>
          </li>)}</ul>}
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <h2 className="text-lg font-bold text-slate-900">{text.retractions}</h2>
          {!retractations.length ? <p className="mt-2 text-sm text-slate-500">{text.noData}</p> : <ul className="mt-3 space-y-2 text-sm">{retractations.map((retractation) => <li key={String(retractation.id)} className="rounded-xl bg-slate-50 p-3">
            <p className="font-semibold text-slate-900">{String(retractation.numero_rma || `#${retractation.id}`)} · {statusLabel(retractation.statut, language)}</p>
            {retractation.motif && <p className="text-xs text-slate-600">{motifLabel(retractation.motif, language)}</p>}
            <p className="text-xs text-slate-600">{formatDate(String(retractation.date_demande || ''), language)}</p>
          </li>)}</ul>}
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <h2 className="text-lg font-bold text-slate-900">{text.cancellations}</h2>
          {!resiliations.length ? <p className="mt-2 text-sm text-slate-500">{text.noData}</p> : <ul className="mt-3 space-y-2 text-sm">{resiliations.map((resiliation) => <li key={String(resiliation.id)} className="rounded-xl bg-slate-50 p-3">
            <p className="font-semibold text-slate-900">{resiliationLabel(resiliation.statut, resiliation.resilie, language)}</p>
            {resiliation.motif && <p className="text-xs text-slate-600">{motifLabel(resiliation.motif, language)}</p>}
            <p className="text-xs text-slate-600">{formatDate(String(resiliation.date_resiliation || ''), language)}</p>
          </li>)}</ul>}
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <h2 className="text-lg font-bold text-slate-900">{text.history}</h2>
          {!(commande.historique_statuts || []).length ? <p className="mt-2 text-sm text-slate-500">{text.noData}</p> : <ul className="mt-3 space-y-2 text-sm">{commande.historique_statuts.map((entry, index) => {
            const fromStatus = entry.fromStatus ?? entry.from_status;
            const toStatus = entry.toStatus ?? entry.to_status;
            const status = entry.statut ?? entry.status;
            const date = entry.date ?? entry.createdAt ?? entry.at;
            const cancelAtPeriodEnd = entry.cancelAtPeriodEnd === true;
            const message = entry.message ?? entry.label ?? (cancelAtPeriodEnd ? text.cancelAtPeriodEnd : null);
            let label = '—';
            if (fromStatus && toStatus) label = `${statusLabel(fromStatus, language)} → ${statusLabel(toStatus, language)}`;
            else if (toStatus) label = statusLabel(toStatus, language);
            else if (fromStatus) label = statusLabel(fromStatus, language);
            else if (status) label = statusLabel(status, language);
            else if (entry.type) label = String(entry.type);
            if (!fromStatus && !toStatus && !status && !date && !message && !entry.type) {
              return <li key={index} className="rounded-xl bg-slate-50 p-3 font-mono text-xs text-slate-700">{JSON.stringify(entry)}</li>;
            }
            return <li key={index} className="rounded-xl bg-slate-50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">{label}</span>
                {date && <span className="text-xs text-slate-500">{formatDateTime(String(date), language)}</span>}
              </div>
              {message && <p className="mt-1 text-xs text-slate-600">{String(message)}</p>}
            </li>;
          })}</ul>}
        </div>
      </section>
    </>}

    {dialogOpen && <DeleteDialog key={`single-${archiveId}`} language={language} mode="single" count={1} label={commande?.numero_commande} busy={deleteBusy} onCancel={() => setDialogOpen(false)} onConfirm={() => void confirmDelete()} />}
  </main>;
}
