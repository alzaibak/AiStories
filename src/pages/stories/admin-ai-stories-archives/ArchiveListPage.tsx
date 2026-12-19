import { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Download,
  Eye,
  FileText,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Trash2
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '@/lib/api';
import { useAdminLanguage } from '@/hooks/useLanguage';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import type { ArchiveListResponse, IneligibleEntry } from './types';
import { copy } from './translations';
import { downloadBlob, formatAmount, formatDate } from './format';
import { BackupIndicator } from './BackupIndicator';
import { IneligibleList } from './IneligibleList';
import { DeleteDialog } from './DeleteDialog';

export function AdminAiStoriesArchivesPage() {
  const language = useAdminLanguage();
  const text = copy[language];
  const { user, isLoading } = useStoryAuth();
  const [filters, setFilters] = useState({ q: '', type: '', from: '', to: '', minAmount: '', maxAmount: '' });
  const [appliedFilters, setAppliedFilters] = useState(filters);
  const [page, setPage] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);
  const [data, setData] = useState<ArchiveListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ineligible, setIneligible] = useState<IneligibleEntry[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [selectAllOver10, setSelectAllOver10] = useState(false);
  const [over10Count, setOver10Count] = useState(0);
  const [dialog, setDialog] = useState<{ mode: 'single' | 'batch'; id?: number; label?: string } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [exporting, setExporting] = useState(false);

  const appliedFilterValues = useMemo(() => ({
    ...(appliedFilters.q.trim() ? { q: appliedFilters.q.trim() } : {}),
    ...(appliedFilters.type ? { type: appliedFilters.type } : {}),
    ...(appliedFilters.from ? { from: appliedFilters.from } : {}),
    ...(appliedFilters.to ? { to: appliedFilters.to } : {}),
    ...(appliedFilters.minAmount ? { minAmount: appliedFilters.minAmount } : {}),
    ...(appliedFilters.maxAmount ? { maxAmount: appliedFilters.maxAmount } : {})
  }), [appliedFilters]);

  const filterQuery = useMemo(() => new URLSearchParams(appliedFilterValues).toString(), [appliedFilterValues]);
  const hasActiveFilters = Object.keys(appliedFilterValues).length > 0;

  const query = useMemo(() => {
    const params = new URLSearchParams(filterQuery);
    params.set('page', String(page));
    params.set('limit', '20');
    return params.toString();
  }, [filterQuery, page]);

  useEffect(() => {
    if (!user || !['ADMIN', 'SUPER_ADMIN'].includes(user.role)) return;
    let active = true;
    setLoading(true);
    setError(null);
    api.get<ArchiveListResponse>(`/admin/aistories-archives?${query}`)
      .then((response) => { if (active) setData(response); })
      .catch((caught: unknown) => { if (active) setError(caught instanceof Error ? caught.message : text.error); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [query, reloadKey, user?.id, user?.role, text.error]);

  useEffect(() => {
    if (!user || !['ADMIN', 'SUPER_ADMIN'].includes(user.role)) return;
    let active = true;
    const params = new URLSearchParams(filterQuery);
    params.set('over10Years', 'true');
    params.set('limit', '1');
    api.get<ArchiveListResponse>(`/admin/aistories-archives?${params.toString()}`)
      .then((response) => { if (active) setOver10Count(response.total); })
      .catch(() => { if (active) setOver10Count(0); });
    return () => { active = false; };
  }, [filterQuery, reloadKey, user?.id, user?.role]);

  if (isLoading) return <main role="status" className="grid min-h-screen place-items-center text-slate-600"><Loader2 className="animate-spin" aria-hidden="true" /><span className="sr-only">{text.loading}</span></main>;
  if (!user) return <Link to={`/${language}/admin/login`}>{text.back}</Link>;
  if (!['ADMIN', 'SUPER_ADMIN'].includes(user.role)) return <p className="p-6 text-sm text-red-700">{text.error}</p>;

  const totalPages = Math.max(1, Math.ceil((data?.total || 0) / (data?.limit || 20)));
  const pageSupprimableIds = (data?.items || []).filter((item) => item.supprimable).map((item) => item.id);
  const allPageSelected = pageSupprimableIds.length > 0 && pageSupprimableIds.every((id) => selected.has(id));
  const selectionCount = selectAllOver10 ? over10Count : selected.size;

  function toggleSelected(id: number) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function togglePage() {
    setSelected((current) => {
      const next = new Set(current);
      if (allPageSelected) pageSupprimableIds.forEach((id) => next.delete(id));
      else pageSupprimableIds.forEach((id) => next.add(id));
      return next;
    });
  }

  async function exportCsv() {
    setExporting(true);
    setError(null);
    setNotice(null);
    try {
      const params = new URLSearchParams(query);
      params.delete('page');
      params.delete('limit');
      if (selectAllOver10) params.set('over10Years', 'true');
      else if (selected.size) params.set('ids', [...selected].join(','));
      const blob = await api.getBlob(`/admin/aistories-archives/export.csv?${params.toString()}`);
      downloadBlob(blob, `archives-ai-stories-${new Date().toISOString().slice(0, 10)}.csv`);
      setNotice(text.exported);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : text.error);
    } finally {
      setExporting(false);
    }
  }

  async function confirmDelete() {
    if (!dialog) return;
    setDeleteBusy(true);
    setError(null);
    setIneligible(null);
    setNotice(null);
    try {
      let deletedCount = 0;
      if (dialog.mode === 'single' && dialog.id) {
        const result = await api.delete<{ deleted?: number }>(`/admin/aistories-archives/${dialog.id}`);
        deletedCount = Number(result?.deleted ?? 1);
      } else {
        const result = await api.post<{ deleted?: number }>('/admin/aistories-archives/delete-batch', {
          ids: selectAllOver10 ? [] : [...selected],
          allOver10Years: selectAllOver10,
          ...(selectAllOver10 ? appliedFilterValues : {})
        });
        deletedCount = Number(result?.deleted ?? 0);
      }
      const currentPageRows = data?.items.length || 0;
      setDialog(null);
      setSelected(new Set());
      setSelectAllOver10(false);
      setNotice(deletedCount === 0
        ? text.nothingDeleted
        : dialog.mode === 'single'
          ? text.deleted
          : text.deletedCount.replace('{count}', String(deletedCount)));
      if (dialog.mode === 'batch') setPage(1);
      else if (page > 1 && currentPageRows <= deletedCount) setPage(page - 1);
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : text.error);
      setIneligible(caught instanceof ApiError && caught.ineligible?.length ? caught.ineligible : null);
      setDialog(null);
    } finally {
      setDeleteBusy(false);
    }
  }

  return <main className="mx-auto max-w-7xl space-y-6">
    <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 flex-1">
        <h1 className="flex items-center gap-2 text-2xl font-black text-slate-900"><Archive size={24} aria-hidden="true" /> {text.title}</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">{text.subtitle}</p>
      </div>
      <div className="flex flex-wrap gap-2 sm:shrink-0 sm:ms-auto">
        <button type="button" onClick={() => setReloadKey((value) => value + 1)} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700"><RefreshCw size={16} aria-hidden="true" /> {text.refresh}</button>
        <button type="button" onClick={() => void exportCsv()} disabled={exporting} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50"><Download size={16} aria-hidden="true" /> {exporting ? text.exporting : text.exportCsv}</button>
      </div>
    </header>

    <BackupIndicator backup={data?.lastBackup || null} language={language} />

    <form lang={language} onSubmit={(event) => { event.preventDefault(); setPage(1); setAppliedFilters(filters); setSelected(new Set()); setSelectAllOver10(false); }} className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-4">
      <label className="text-sm font-semibold text-slate-700 sm:col-span-2">{text.search}
        <div className="mt-1.5 flex items-center gap-2 rounded-xl border border-slate-300 px-3 py-2">
          <Search size={16} className="text-slate-400" aria-hidden="true" />
          <input type="search" value={filters.q} onChange={(event) => setFilters((value) => ({ ...value, q: event.target.value }))} className="min-w-0 flex-1 text-sm outline-none" />
        </div>
      </label>
      <label className="text-sm font-semibold text-slate-700">{text.type}
        <select value={filters.type} onChange={(event) => setFilters((value) => ({ ...value, type: event.target.value }))} className="mt-1.5 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm">
          <option value="">{text.allTypes}</option>
          <option value="achat">{text.purchase}</option>
          <option value="abonnement">{text.subscription}</option>
        </select>
      </label>
      <label className="text-sm font-semibold text-slate-700">{text.from}
        <input type="date" lang={language} value={filters.from} onChange={(event) => setFilters((value) => ({ ...value, from: event.target.value }))} className="mt-1.5 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
      </label>
      <label className="text-sm font-semibold text-slate-700">{text.to}
        <input type="date" lang={language} value={filters.to} onChange={(event) => setFilters((value) => ({ ...value, to: event.target.value }))} className="mt-1.5 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
      </label>
      <label className="text-sm font-semibold text-slate-700">{text.minAmount}
        <input type="number" min="0" step="0.01" value={filters.minAmount} onChange={(event) => setFilters((value) => ({ ...value, minAmount: event.target.value }))} className="mt-1.5 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
      </label>
      <label className="text-sm font-semibold text-slate-700">{text.maxAmount}
        <input type="number" min="0" step="0.01" value={filters.maxAmount} onChange={(event) => setFilters((value) => ({ ...value, maxAmount: event.target.value }))} className="mt-1.5 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
      </label>
      <div className="flex items-end gap-2">
        <button type="submit" className="rounded-xl bg-emerald-900 px-4 py-2.5 text-sm font-bold text-white">{text.filter}</button>
        <button type="button" onClick={() => { const empty = { q: '', type: '', from: '', to: '', minAmount: '', maxAmount: '' }; setFilters(empty); setAppliedFilters(empty); setPage(1); setSelected(new Set()); setSelectAllOver10(false); }} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700">{text.reset}</button>
      </div>
    </form>

    {error && <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm font-semibold text-red-800">{error}</p>}
    {ineligible && <IneligibleList entries={ineligible} language={language} />}
    {notice && <p role="status" className="rounded-xl bg-emerald-50 p-4 text-sm font-semibold text-emerald-900">{notice}</p>}

    <section className="rounded-2xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4">
        <label className="inline-flex items-center gap-2 text-sm font-semibold text-slate-700">
          <input type="checkbox" checked={selectAllOver10} onChange={(event) => { setSelectAllOver10(event.target.checked); setSelected(new Set()); }} className="h-4 w-4" />
          {hasActiveFilters ? text.selectOver10Filtered : text.selectOver10} ({over10Count})
        </label>
        <button type="button" onClick={() => setDialog({ mode: 'batch' })} disabled={selectionCount === 0} className="inline-flex items-center gap-2 rounded-xl bg-red-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-40">
          <Trash2 size={16} aria-hidden="true" /> {text.deleteSelected} ({selectionCount})
        </button>
      </div>
      <div className="overflow-x-auto">
        <table aria-label={text.title} className="min-w-full text-sm">
          <thead className="bg-slate-50 text-start text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th scope="col" className="px-1.5 py-3"><input type="checkbox" aria-label={text.selectPage} checked={allPageSelected} disabled={selectAllOver10 || pageSupprimableIds.length === 0} onChange={togglePage} className="h-4 w-4" /></th>
              <th scope="col" className="px-1.5 py-3 text-start">{text.orderNumber}</th>
              <th scope="col" className="px-1.5 py-3 text-start">{text.paymentDate}</th>
              <th scope="col" className="px-1.5 py-3 text-start">{text.archiveDate}</th>
              <th scope="col" className="px-1.5 py-3 text-start">{text.client}</th>
              <th scope="col" className="px-1.5 py-3 text-start">{text.type}</th>
              <th scope="col" className="px-1.5 py-3 text-start">{text.total}</th>
              <th scope="col" className="px-1.5 py-3 text-start">{text.deletionAllowed}</th>
              <th scope="col" className="px-1.5 py-3 text-start">{text.actions}</th>
            </tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan={9} className="px-4 py-10 text-center text-slate-500"><Loader2 className="mx-auto animate-spin" aria-hidden="true" /><span className="sr-only">{text.loading}</span></td></tr>}
            {!loading && !(data?.items || []).length && <tr><td colSpan={9} className="px-4 py-10 text-center text-slate-500">{text.empty}</td></tr>}
            {(data?.items || []).map((item) => <tr key={item.id} className="border-t border-slate-100 align-top">
              <td className="px-1.5 py-3">
                <input
                  type="checkbox"
                  aria-label={item.numero_commande}
                  checked={selectAllOver10 ? item.supprimable : selected.has(item.id)}
                  disabled={selectAllOver10 || !item.supprimable}
                  title={!item.supprimable ? `${text.conservationUntil} ${formatDate(item.date_suppression_autorisee, language)}` : undefined}
                  onChange={() => toggleSelected(item.id)}
                  className="h-4 w-4 disabled:cursor-not-allowed disabled:opacity-40"
                />
              </td>
              <td className="px-1.5 py-3 font-mono text-xs font-semibold text-slate-900"><span className="block max-w-[110px] truncate" title={item.numero_commande}>{item.numero_commande}</span></td>
              <td className="whitespace-nowrap px-1.5 py-3 text-slate-600">{formatDate(item.date_paiement, language)}</td>
              <td className="whitespace-nowrap px-1.5 py-3 text-slate-600">{formatDate(item.date_archivage, language)}</td>
              <td className="px-1.5 py-3">
                <p className="max-w-[130px] truncate font-semibold text-slate-900" title={item.client_nom || undefined}>{item.client_nom || '—'}</p>
                <p className="max-w-[130px] truncate text-xs text-slate-500" title={item.client_email || undefined}>{item.client_email || ''}</p>
              </td>
              <td className="px-1.5 py-3"><span className="whitespace-nowrap rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-700">{item.type_commande === 'abonnement' ? text.subscription : text.purchase}</span></td>
              <td className="whitespace-nowrap px-1.5 py-3 font-semibold text-slate-900">{formatAmount(item.prix_total, item.devise, language)}</td>
              <td className="whitespace-nowrap px-1.5 py-3 text-slate-600">{formatDate(item.date_suppression_autorisee, language)}</td>
              <td className="px-1.5 py-3">
                <div className="flex flex-nowrap items-center gap-1">
                  <Link to={`/${language}/admin/archives/aistories/${item.id}`} aria-label={text.view} title={text.view} className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 px-1.5 py-1.5 text-xs font-semibold text-slate-700"><Eye size={14} aria-hidden="true" /><span className="hidden min-[1400px]:inline">{text.view}</span></Link>
                  {item.facture_disponible && <Link to={`/${language}/admin/archives/aistories/${item.id}`} aria-label={text.invoice} title={text.invoice} className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 px-1.5 py-1.5 text-xs font-semibold text-slate-700"><FileText size={14} aria-hidden="true" /><span className="hidden min-[1400px]:inline">{text.invoice}</span></Link>}
                  <button type="button" disabled={!item.supprimable} title={!item.supprimable ? `${text.conservationUntil} ${formatDate(item.date_suppression_autorisee, language)}` : undefined} onClick={() => setDialog({ mode: 'single', id: item.id, label: item.numero_commande })} className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-red-200 px-1.5 py-1.5 text-xs font-semibold text-red-700 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400">
                    {item.supprimable ? <Trash2 size={14} aria-hidden="true" /> : <Lock size={14} aria-hidden="true" />} {text.delete}
                  </button>
                </div>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 p-4 text-sm text-slate-600">
        <span>{text.page} {data?.page || page} {text.of} {totalPages} · {data?.total || 0}</span>
        <div className="flex gap-2">
          <button type="button" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))} className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold disabled:opacity-40">{text.previous}</button>
          <button type="button" disabled={page >= totalPages} onClick={() => setPage((value) => value + 1)} className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold disabled:opacity-40">{text.next}</button>
        </div>
      </div>
    </section>

    {dialog && <DeleteDialog key={`${dialog.mode}-${dialog.id ?? 'batch'}`} language={language} mode={dialog.mode} count={selectionCount} label={dialog.label} busy={deleteBusy} onCancel={() => setDialog(null)} onConfirm={() => void confirmDelete()} />}
  </main>;
}
