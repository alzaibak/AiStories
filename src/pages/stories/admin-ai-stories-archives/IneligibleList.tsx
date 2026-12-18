import type { SiteLanguage } from '@/lib/localization';
import type { IneligibleEntry } from './types';
import { copy } from './translations';
import { formatDate } from './format';

export function IneligibleList({ entries, language }: { entries: IneligibleEntry[]; language: SiteLanguage }) {
  const text = copy[language];
  if (!entries.length) return null;
  return <div role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-800">
    <p className="font-semibold">{text.ineligibleTitle}</p>
    <ul className="mt-2 list-disc space-y-1 ps-5">
      {entries.map((entry) => <li key={`${entry.id}-${entry.raison || ''}`}>
        {entry.numero_commande || `#${entry.id}`} — {entry.raison === 'introuvable'
          ? text.ineligibleMissing
          : entry.date_suppression_autorisee
            ? `${text.ineligibleRetention} ${formatDate(entry.date_suppression_autorisee, language)}`
            : text.ineligibleUnknownDate}
      </li>)}
    </ul>
  </div>;
}
