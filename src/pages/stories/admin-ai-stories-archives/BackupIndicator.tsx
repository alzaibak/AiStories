import { CheckCircle2, ShieldAlert, XCircle } from 'lucide-react';
import type { SiteLanguage } from '@/lib/localization';
import type { BackupDetails } from './types';
import { copy } from './translations';
import { formatDateTime } from './format';

export function BackupIndicator({ backup, language }: { backup: BackupDetails | null; language: SiteLanguage }) {
  const text = copy[language];
  if (!backup) return null;
  const badge = (ok: boolean, label: string, lastBackup: string | null) => (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>
      {ok ? <CheckCircle2 size={14} aria-hidden="true" /> : <XCircle size={14} aria-hidden="true" />}
      {label}: {ok ? text.backupOk : text.backupKo}
      {ok && lastBackup ? ` · ${formatDateTime(lastBackup, language)}` : ''}
    </span>
  );
  return <div className="rounded-2xl border border-slate-200 bg-white p-4">
    <p className="text-sm font-bold text-slate-900">{text.backupTitle}</p>
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {badge(backup.local?.ok, text.localBackup, backup.local?.lastBackup)}
      {backup.remote?.configured
        ? badge(backup.remote?.ok, text.remoteBackup, backup.remote?.lastBackup)
        : <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">{text.remoteBackup}: {text.backupKo}</span>}
    </div>
    {backup.ok === false && <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-red-700"><XCircle size={14} aria-hidden="true" /> {text.backupFailed}{backup.reason ? ` : ${backup.reason}` : ''}</p>}
    {backup.archiveCountsMatch === false && <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-red-700"><ShieldAlert size={14} aria-hidden="true" /> {text.backupCountsMismatch}</p>}
    {backup.archiveCountsSkipped && <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-amber-700"><ShieldAlert size={14} aria-hidden="true" /> {text.backupCountsSkipped}</p>}
  </div>;
}
