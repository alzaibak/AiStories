import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Download,
  FileText,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  Upload
} from 'lucide-react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { api } from '@/lib/api';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import { useAdminLanguage } from '@/hooks/useLanguage';
import type { SiteLanguage } from '@/lib/localization';

type EntityType = 'order' | 'return' | 'customer';

type TargetOption = {
  id: number;
  label: string;
};

type PrivateDocumentRecord = {
  id: number;
  entityType: EntityType;
  entityId: number;
  fileName: string;
  mimeType: string;
  fileSize: number;
  uploadedBy: number | null;
  createdAt: string;
  updatedAt?: string;
};

type DocumentCopy = {
  eyebrow: string;
  title: string;
  subtitle: string;
  tabs: Record<EntityType, string>;
  target: string;
  chooseTarget: string;
  searchTarget: string;
  noTargets: string;
  add: string;
  file: string;
  chooseFile: string;
  noFileChosen: string;
  upload: string;
  uploading: string;
  selectTargetFirst: string;
  documents: string;
  empty: string;
  loading: string;
  targetsLoading: string;
  targetColumn: string;
  fileColumn: string;
  sizeColumn: string;
  dateColumn: string;
  actionsColumn: string;
  download: string;
  delete: string;
  deleting: string;
  confirmDelete: string;
  refresh: string;
  uploaded: string;
  deleted: string;
  downloadError: string;
  deleteError: string;
  uploadError: string;
  loadError: string;
  targetsError: string;
  targetFallback: string;
};

const COPY: Record<SiteLanguage, DocumentCopy> = {
  ar: {
    eyebrow: 'التجارة',
    title: 'المستندات',
    subtitle: 'مستندات خاصة بالطلبات والمرتجعات والعملاء. تتوفر فقط في لوحة الإدارة.',
    tabs: { order: 'الطلبات', return: 'المرتجعات', customer: 'العملاء' },
    target: 'العنصر المرتبط',
    chooseTarget: 'كل العناصر (لعرض المستندات فقط)',
    searchTarget: 'بحث في العناصر',
    noTargets: 'لا توجد عناصر مرتبطة.',
    add: 'إضافة مستند',
    file: 'الملف',
    chooseFile: 'اختيار ملف',
    noFileChosen: 'لم يتم اختيار ملف',
    upload: 'رفع المستند',
    uploading: 'جارٍ الرفع…',
    selectTargetFirst: 'اختر عنصرًا قبل رفع مستند.',
    documents: 'المستندات المرفقة',
    empty: 'لا توجد مستندات لهذا الاختيار.',
    loading: 'جارٍ تحميل المستندات…',
    targetsLoading: 'جارٍ تحميل العناصر…',
    targetColumn: 'العنصر',
    fileColumn: 'الملف',
    sizeColumn: 'الحجم',
    dateColumn: 'التاريخ',
    actionsColumn: 'إجراءات',
    download: 'تنزيل',
    delete: 'حذف',
    deleting: 'جارٍ الحذف…',
    confirmDelete: 'هل تريد حذف هذا المستند نهائيًا؟',
    refresh: 'تحديث',
    uploaded: 'تم رفع المستند.',
    deleted: 'تم حذف المستند.',
    downloadError: 'تعذر تنزيل المستند.',
    deleteError: 'تعذر حذف المستند.',
    uploadError: 'تعذر رفع المستند.',
    loadError: 'تعذر تحميل المستندات.',
    targetsError: 'تعذر تحميل العناصر.',
    targetFallback: 'عنصر'
  },
  en: {
    eyebrow: 'Commerce',
    title: 'Documents',
    subtitle: 'Private documents for orders, returns, and customers. Available only in the admin dashboard.',
    tabs: { order: 'Orders', return: 'Returns', customer: 'Customers' },
    target: 'Linked item',
    chooseTarget: 'All items (view documents only)',
    searchTarget: 'Search items',
    noTargets: 'No linked items found.',
    add: 'Add a document',
    file: 'File',
    chooseFile: 'Choose file',
    noFileChosen: 'No file chosen',
    upload: 'Upload document',
    uploading: 'Uploading…',
    selectTargetFirst: 'Select an item before uploading a document.',
    documents: 'Attached documents',
    empty: 'No documents for this selection.',
    loading: 'Loading documents…',
    targetsLoading: 'Loading items…',
    targetColumn: 'Item',
    fileColumn: 'File',
    sizeColumn: 'Size',
    dateColumn: 'Date',
    actionsColumn: 'Actions',
    download: 'Download',
    delete: 'Delete',
    deleting: 'Deleting…',
    confirmDelete: 'Delete this document permanently?',
    refresh: 'Refresh',
    uploaded: 'Document uploaded.',
    deleted: 'Document deleted.',
    downloadError: 'Could not download the document.',
    deleteError: 'Could not delete the document.',
    uploadError: 'Could not upload the document.',
    loadError: 'Could not load documents.',
    targetsError: 'Could not load items.',
    targetFallback: 'Item'
  },
  fr: {
    eyebrow: 'Commerce',
    title: 'Documents',
    subtitle: 'Documents privés liés aux commandes, retours et clients. Visibles uniquement dans l’administration.',
    tabs: { order: 'Commandes', return: 'Retours', customer: 'Clients' },
    target: 'Élément lié',
    chooseTarget: 'Tous les éléments (consultation uniquement)',
    searchTarget: 'Rechercher un élément',
    noTargets: 'Aucun élément lié.',
    add: 'Ajouter un document',
    file: 'Fichier',
    chooseFile: 'Choisir un fichier',
    noFileChosen: 'Aucun fichier choisi',
    upload: 'Déposer le document',
    uploading: 'Envoi…',
    selectTargetFirst: 'Choisissez un élément avant de déposer un document.',
    documents: 'Documents déposés',
    empty: 'Aucun document pour cette sélection.',
    loading: 'Chargement des documents…',
    targetsLoading: 'Chargement des éléments…',
    targetColumn: 'Élément',
    fileColumn: 'Fichier',
    sizeColumn: 'Taille',
    dateColumn: 'Date',
    actionsColumn: 'Actions',
    download: 'Télécharger',
    delete: 'Supprimer',
    deleting: 'Suppression…',
    confirmDelete: 'Supprimer définitivement ce document ?',
    refresh: 'Actualiser',
    uploaded: 'Document déposé.',
    deleted: 'Document supprimé.',
    downloadError: 'Impossible de télécharger le document.',
    deleteError: 'Impossible de supprimer le document.',
    uploadError: 'Impossible de déposer le document.',
    loadError: 'Impossible de charger les documents.',
    targetsError: 'Impossible de charger les éléments.',
    targetFallback: 'Élément'
  }
};

const ENTITY_TYPES: EntityType[] = ['order', 'return', 'customer'];

function parseUrlEntityType(value: string | null): EntityType | null {
  const normalized = String(value || '').trim().toLowerCase();
  return ENTITY_TYPES.includes(normalized as EntityType) ? normalized as EntityType : null;
}

function parseUrlEntityId(value: string | null): string {
  const normalized = String(value || '').trim();
  return /^[1-9]\d*$/.test(normalized) ? normalized : '';
}

function formatFileSize(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = Math.max(0, Number(bytes) || 0);
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const rounded = index === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[index]}`;
}

function formatDate(value: string, language: SiteLanguage) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(language, { year: 'numeric', month: 'short', day: 'numeric' });
}

export default function AdminDocumentsPage() {
  const language = useAdminLanguage();
  const copy = COPY[language];
  const { user, isLoading } = useStoryAuth();
  const [searchParams] = useSearchParams();
  const urlEntityType = parseUrlEntityType(searchParams.get('entityType') || searchParams.get('type'));
  const urlEntityId = parseUrlEntityId(searchParams.get('entityId') || searchParams.get('targetId'));
  const previousUrlTypeRef = useRef<EntityType | null>(urlEntityType);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [entityType, setEntityType] = useState<EntityType>(urlEntityType || 'order');
  const [targets, setTargets] = useState<TargetOption[]>([]);
  const [targetsLoading, setTargetsLoading] = useState(true);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  const [targetsKey, setTargetsKey] = useState(0);
  const [targetQuery, setTargetQuery] = useState('');
  const [selectedTargetId, setSelectedTargetId] = useState(urlEntityId);
  const [documents, setDocuments] = useState<PrivateDocumentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const canAccess = Boolean(user && ['ADMIN', 'SUPER_ADMIN'].includes(user.role));

  useEffect(() => {
    if (urlEntityType && urlEntityType !== previousUrlTypeRef.current) {
      previousUrlTypeRef.current = urlEntityType;
      setEntityType(urlEntityType);
      setSelectedTargetId(urlEntityId);
      setTargetQuery('');
      setSelectedFile(null);
      setError(null);
      setNotice(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    if (urlEntityType) previousUrlTypeRef.current = urlEntityType;
    if (urlEntityId) setSelectedTargetId(urlEntityId);
    else if (urlEntityType) setSelectedTargetId('');
  }, [urlEntityId, urlEntityType]);

  useEffect(() => {
    if (!canAccess) return;
    let active = true;
    setTargetsLoading(true);
    setTargetsError(null);
    api.get<{ items: TargetOption[] }>(`/admin/documents/targets?entityType=${entityType}`)
      .then((payload) => {
        if (active) setTargets(Array.isArray(payload?.items) ? payload.items : []);
      })
      .catch((caught: unknown) => {
        if (!active) return;
        setTargets([]);
        setTargetsError(caught instanceof Error ? caught.message : copy.targetsError);
      })
      .finally(() => {
        if (active) setTargetsLoading(false);
      });
    return () => { active = false; };
  }, [canAccess, entityType, targetsKey, copy]);

  useEffect(() => {
    if (!canAccess) return;
    let active = true;
    setLoading(true);
    setLoadError(null);
    const params = new URLSearchParams({ entityType });
    if (selectedTargetId) params.set('entityId', selectedTargetId);
    api.get<{ items: PrivateDocumentRecord[] }>(`/admin/documents?${params.toString()}`)
      .then((payload) => {
        if (active) setDocuments(Array.isArray(payload?.items) ? payload.items : []);
      })
      .catch((caught: unknown) => {
        if (!active) return;
        setDocuments([]);
        setLoadError(caught instanceof Error ? caught.message : copy.loadError);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [canAccess, copy, entityType, reloadKey, selectedTargetId]);

  const visibleTargets = useMemo(() => {
    const query = targetQuery.trim().toLowerCase();
    if (!query) return targets;
    return targets.filter((target) =>
      target.label.toLowerCase().includes(query) || String(target.id) === query
    );
  }, [targetQuery, targets]);

  const selectedTarget = targets.find((target) => String(target.id) === selectedTargetId)
    || (selectedTargetId ? { id: Number(selectedTargetId), label: `${copy.targetFallback} #${selectedTargetId}` } : null);
  const targetOptions = selectedTarget && !visibleTargets.some((target) => target.id === selectedTarget.id)
    ? [selectedTarget, ...visibleTargets]
    : visibleTargets;

  function changeType(next: EntityType) {
    if (next === entityType) return;
    setEntityType(next);
    setSelectedTargetId('');
    setTargetQuery('');
    setSelectedFile(null);
    setError(null);
    setNotice(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function refresh() {
    setReloadKey((value) => value + 1);
    setTargetsKey((value) => value + 1);
  }

  async function upload(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    if (!selectedTargetId) {
      setError(copy.selectTargetFirst);
      return;
    }
    if (!selectedFile) {
      setError(copy.uploadError);
      return;
    }
    setUploading(true);
    try {
      await api.uploadFile<{ document: PrivateDocumentRecord }>('/admin/documents', selectedFile, {
        entityType,
        entityId: selectedTargetId
      });
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setNotice(copy.uploaded);
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.uploadError);
    } finally {
      setUploading(false);
    }
  }

  async function download(document: PrivateDocumentRecord) {
    setError(null);
    setNotice(null);
    setDownloadingId(document.id);
    try {
      const blob = await api.getBlob(`/admin/documents/${document.id}/download`);
      const url = URL.createObjectURL(blob);
      const link = window.document.createElement('a');
      link.href = url;
      link.download = document.fileName || `document-${document.id}`;
      window.document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.downloadError);
    } finally {
      setDownloadingId(null);
    }
  }

  async function remove(document: PrivateDocumentRecord) {
    if (!window.confirm(copy.confirmDelete)) return;
    setError(null);
    setNotice(null);
    setDeletingId(document.id);
    try {
      await api.delete(`/admin/documents/${document.id}`);
      setNotice(copy.deleted);
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.deleteError);
    } finally {
      setDeletingId(null);
    }
  }

  function targetLabel(document: PrivateDocumentRecord) {
    const found = targets.find((target) => target.id === document.entityId);
    return found?.label || `${copy.targetFallback} #${document.entityId}`;
  }

  function renderActions(document: PrivateDocumentRecord, asButtons = false) {
    const base = asButtons
      ? 'inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-bold disabled:opacity-50'
      : 'inline-flex items-center gap-1.5 text-sm font-bold underline disabled:opacity-50';
    return <div className="flex flex-wrap gap-3">
      <button
        type="button"
        onClick={() => void download(document)}
        disabled={downloadingId === document.id}
        className={`${base} ${asButtons ? 'text-emerald-900 hover:bg-emerald-50' : 'text-emerald-800'}`}
      >
        {downloadingId === document.id ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
        {copy.download}
      </button>
      <button
        type="button"
        onClick={() => void remove(document)}
        disabled={deletingId === document.id}
        className={`${base} text-red-700 ${asButtons ? 'hover:bg-red-50' : ''}`}
      >
        {deletingId === document.id ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Trash2 size={15} aria-hidden="true" />}
        {deletingId === document.id ? copy.deleting : copy.delete}
      </button>
    </div>;
  }

  if (isLoading) {
    return <main className="p-8 text-center text-slate-500">{copy.loading}</main>;
  }
  if (!user) return <Navigate to={`/${language}/admin/login`} replace />;
  if (!canAccess) return <Navigate to={`/${language}/admin`} replace />;

  return <main className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6 lg:p-8">
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <p className="text-sm font-bold text-emerald-700">{copy.eyebrow}</p>
        <h1 className="mt-1 text-3xl font-black text-slate-900">{copy.title}</h1>
        <p className="mt-2 max-w-2xl text-sm text-slate-600">{copy.subtitle}</p>
      </div>
      <button
        type="button"
        onClick={refresh}
        className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-50"
      >
        <RefreshCw size={16} aria-hidden="true" />
        {copy.refresh}
      </button>
    </header>

    <div role="tablist" aria-label={copy.title} className="flex flex-wrap gap-2">
      {ENTITY_TYPES.map((type) => <button
        key={type}
        type="button"
        role="tab"
        aria-selected={entityType === type}
        onClick={() => changeType(type)}
        className={`rounded-xl px-4 py-2.5 text-sm font-bold transition ${entityType === type
          ? 'bg-emerald-900 text-white'
          : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}
      >
        {copy.tabs[type]}
      </button>)}
    </div>

    {error && <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm font-semibold text-red-800">{error}</p>}
    {notice && <p role="status" className="rounded-xl bg-emerald-50 p-4 text-sm font-semibold text-emerald-900">{notice}</p>}

    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="text-sm font-extrabold uppercase tracking-wide text-slate-500">{copy.target}</h2>
      {targetsError && <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-800">{targetsError}</p>}
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <label className="relative block text-sm font-semibold text-slate-600">
          <span className="sr-only">{copy.searchTarget}</span>
          <Search size={16} className="pointer-events-none absolute bottom-3 start-3 text-slate-400" aria-hidden="true" />
          <input
            value={targetQuery}
            onChange={(event) => setTargetQuery(event.target.value)}
            placeholder={copy.searchTarget}
            className="w-full rounded-xl border border-slate-200 py-2.5 pe-3 ps-9 text-sm outline-none focus:border-emerald-700"
          />
        </label>
        <label className="text-sm font-semibold text-slate-600">
          <span className="sr-only">{copy.target}</span>
          <select
            value={selectedTargetId}
            onChange={(event) => setSelectedTargetId(event.target.value)}
            className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-emerald-700"
          >
            <option value="">{copy.chooseTarget}</option>
            {targetOptions.map((target) => <option key={target.id} value={String(target.id)}>{target.label}</option>)}
          </select>
        </label>
      </div>
      {targetsLoading && <p className="mt-3 text-xs text-slate-500">{copy.targetsLoading}</p>}
      {!targetsLoading && !targetsError && !targets.length && <p className="mt-3 text-xs text-slate-500">{copy.noTargets}</p>}
    </section>

    <form onSubmit={upload} className="rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="text-sm font-extrabold uppercase tracking-wide text-slate-500">{copy.add}</h2>
      <div className="mt-4 grid items-end gap-4 md:grid-cols-[1fr_auto]">
        <div className="min-w-0 text-sm font-semibold text-slate-600">
          <p>{copy.file}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <label htmlFor="private-document-file" className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold text-emerald-900 hover:bg-slate-50 focus-within:ring-2 focus-within:ring-emerald-700/30">
              <Upload size={16} aria-hidden="true" />
              {copy.chooseFile}
              <input
                id="private-document-file"
                ref={fileInputRef}
                type="file"
                onChange={(event) => setSelectedFile(event.target.files?.[0] || null)}
                className="sr-only"
              />
            </label>
            <span className="min-w-0 break-all font-normal text-slate-600" title={selectedFile?.name}>
              {selectedFile ? selectedFile.name : copy.noFileChosen}
            </span>
          </div>
        </div>
        <button
          type="submit"
          disabled={uploading || !selectedTargetId || !selectedFile}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-900 px-5 py-3 text-sm font-bold text-white disabled:opacity-50"
        >
          {uploading ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Upload size={16} aria-hidden="true" />}
          {uploading ? copy.uploading : copy.upload}
        </button>
      </div>
      {!selectedTargetId && <p className="mt-3 text-xs text-slate-500">{copy.selectTargetFirst}</p>}
    </form>

    <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="text-sm font-extrabold uppercase tracking-wide text-slate-500">{copy.documents}</h2>
      {loadError && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{loadError}</p>}
      {loading && <p role="status" className="py-8 text-center text-sm text-slate-500">{copy.loading}</p>}
      {!loading && !loadError && !documents.length && <p className="rounded-xl bg-slate-50 p-8 text-center text-sm text-slate-600">{copy.empty}</p>}
      {!loading && !!documents.length && <>
        <div className="space-y-3 md:hidden">
          {documents.map((document) => <article key={document.id} className="rounded-xl border border-slate-200 p-4">
            <div className="flex items-start gap-2">
              <FileText size={18} className="mt-0.5 shrink-0 text-emerald-700" aria-hidden="true" />
              <div className="min-w-0">
                <p className="break-all text-sm font-bold text-slate-800">{document.fileName}</p>
                <p className="mt-1 text-xs text-slate-600">{targetLabel(document)}</p>
                <p className="mt-1 text-xs tabular-nums text-slate-500">{formatFileSize(document.fileSize)} · {formatDate(document.createdAt, language)}</p>
              </div>
            </div>
            <div className="mt-3">{renderActions(document, true)}</div>
          </article>)}
        </div>
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[680px] text-start text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-3 py-3 font-bold text-start">{copy.fileColumn}</th>
                <th className="px-3 py-3 font-bold text-start">{copy.targetColumn}</th>
                <th className="px-3 py-3 font-bold text-start">{copy.sizeColumn}</th>
                <th className="px-3 py-3 font-bold text-start">{copy.dateColumn}</th>
                <th className="px-3 py-3 font-bold text-start">{copy.actionsColumn}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {documents.map((document) => <tr key={document.id}>
                <td className="px-3 py-4">
                  <div className="flex items-start gap-2">
                    <FileText size={18} className="mt-0.5 shrink-0 text-emerald-700" aria-hidden="true" />
                    <span className="break-all font-semibold text-slate-800">{document.fileName}</span>
                  </div>
                </td>
                <td className="px-3 py-4 text-xs text-slate-600">{targetLabel(document)}</td>
                <td className="whitespace-nowrap px-3 py-4 text-xs tabular-nums text-slate-600">{formatFileSize(document.fileSize)}</td>
                <td className="whitespace-nowrap px-3 py-4 text-xs text-slate-600">{formatDate(document.createdAt, language)}</td>
                <td className="px-3 py-4">{renderActions(document)}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
      </>}
    </section>
  </main>;
}
