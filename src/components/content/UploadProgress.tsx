import { progressPercent, UPLOAD_PROGRESS_LABELS } from '@/lib/uploadProgress';
import type { SiteLanguage } from '@/lib/localization';

export function UploadProgress({ value, language = 'ar' }: { value: number; language?: SiteLanguage }) {
  const percent = progressPercent(value);
  const label = UPLOAD_PROGRESS_LABELS[language];
  return (
    <div className="mt-3" aria-live="polite">
      <div className="flex items-center justify-between gap-3 text-xs font-semibold text-slate-600">
        <span>{label}</span>
        <span>{percent}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="mt-1 h-2 overflow-hidden rounded-full bg-slate-200"
      >
        <div
          className="h-full rounded-full bg-emerald-800 transition-[width] duration-200"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}
