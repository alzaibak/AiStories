import { useState } from 'react';
import { Download, Loader2, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import type { SiteLanguage } from '@/lib/localization';

const COPY: Record<SiteLanguage, {
  exportTitle: string;
  exportText: string;
  exportButton: string;
  exportError: string;
  deleteTitle: string;
  deleteText: string;
  passwordLabel: string;
  confirmLabel: string;
  deleteButton: string;
  deleteError: string;
}> = {
  ar: {
    exportTitle: 'بياناتي الشخصية',
    exportText: 'نزّل نسخة JSON من بياناتك: الملف الشخصي، الطلبات، التبرعات، التقييمات وتقدّم القراءة.',
    exportButton: 'تنزيل بياناتي',
    exportError: 'تعذر تنزيل البيانات. حاول مرة أخرى.',
    deleteTitle: 'حذف الحساب',
    deleteText: 'يُعطّل الحساب نهائيًا وتُحذف بياناته الشخصية. تبقى الطلبات والتبرعات اللازمة للمحاسبة بصيغة مجهولة الهوية. تُلغى الاشتراكات والتبرعات الشهرية النشطة.',
    passwordLabel: 'كلمة المرور الحالية',
    confirmLabel: 'أؤكد أنني أريد حذف حسابي نهائيًا.',
    deleteButton: 'حذف حسابي',
    deleteError: 'تعذر حذف الحساب. تحقق من كلمة المرور وحاول مرة أخرى.'
  },
  en: {
    exportTitle: 'My personal data',
    exportText: 'Download a JSON copy of your data: profile, orders, donations, reviews and reading progress.',
    exportButton: 'Download my data',
    exportError: 'Could not download the data. Please try again.',
    deleteTitle: 'Delete account',
    deleteText: 'The account is permanently disabled and personal data is erased. Orders and donations needed for accounting are kept anonymised. Active subscriptions and monthly donations are cancelled.',
    passwordLabel: 'Current password',
    confirmLabel: 'I confirm that I want to permanently delete my account.',
    deleteButton: 'Delete my account',
    deleteError: 'Could not delete the account. Check the password and try again.'
  },
  fr: {
    exportTitle: 'Mes données personnelles',
    exportText: 'Téléchargez une copie JSON de vos données : profil, commandes, dons, avis et progression de lecture.',
    exportButton: 'Télécharger mes données',
    exportError: 'Impossible de télécharger les données. Réessayez.',
    deleteTitle: 'Supprimer mon compte',
    deleteText: 'Le compte est désactivé définitivement et les données personnelles sont effacées. Les commandes et dons nécessaires à la comptabilité sont conservés anonymisés. Les abonnements et dons mensuels actifs sont annulés.',
    passwordLabel: 'Mot de passe actuel',
    confirmLabel: 'Je confirme vouloir supprimer définitivement mon compte.',
    deleteButton: 'Supprimer mon compte',
    deleteError: 'Impossible de supprimer le compte. Vérifiez le mot de passe et réessayez.'
  }
};

export function PrivacySettingsCard({ language }: { language: SiteLanguage }) {
  const copy = COPY[language];
  const { logout } = useStoryAuth();
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function downloadData() {
    setExporting(true);
    setExportError(null);
    try {
      const blob = await api.getBlob('/me/export-data');
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `mes-donnees-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch {
      setExportError(copy.exportError);
    } finally {
      setExporting(false);
    }
  }

  async function deleteAccount(event: React.FormEvent) {
    event.preventDefault();
    if (!password || !confirmed) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.delete('/me/account', { password, acceptDeletion: true });
      try { await logout(); } catch { /* le compte est déjà supprimé */ }
      window.location.assign(`/${language}`);
    } catch {
      setDeleteError(copy.deleteError);
      setDeleting(false);
    }
  }

  return (
    <>
      <div className="rounded-2xl border border-line bg-surface p-5" dir={language === 'ar' ? 'rtl' : 'ltr'}>
        <h2 className="text-sm font-semibold uppercase tracking-wide text-brand-ink">{copy.exportTitle}</h2>
        <p className="mt-2 text-xs leading-6 text-ink-muted">{copy.exportText}</p>
        <button
          type="button"
          onClick={() => void downloadData()}
          disabled={exporting}
          className="mt-3 inline-flex items-center gap-2 rounded-full border border-line px-4 py-2 text-sm font-semibold text-brand-ink disabled:opacity-60"
        >
          {exporting ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
          {copy.exportButton}
        </button>
        {exportError && <p role="alert" className="mt-2 text-sm font-semibold text-danger">{exportError}</p>}
      </div>

      <form onSubmit={deleteAccount} className="rounded-2xl border border-danger/40 bg-surface p-5" dir={language === 'ar' ? 'rtl' : 'ltr'}>
        <h2 className="text-sm font-semibold uppercase tracking-wide text-danger">{copy.deleteTitle}</h2>
        <p className="mt-2 text-xs leading-6 text-ink-muted">{copy.deleteText}</p>
        <label className="mt-3 block text-sm font-semibold text-ink">
          {copy.passwordLabel}
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="mt-1 w-full rounded-xl border border-line px-3 py-2 text-sm"
          />
        </label>
        <label className="mt-3 flex items-start gap-2 text-xs leading-6 text-ink">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
            className="mt-1"
          />
          {copy.confirmLabel}
        </label>
        <button
          type="submit"
          disabled={deleting || !password || !confirmed}
          className="mt-3 inline-flex items-center gap-2 rounded-full border border-danger px-4 py-2 text-sm font-semibold text-danger disabled:opacity-50"
        >
          {deleting ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
          {copy.deleteButton}
        </button>
        {deleteError && <p role="alert" className="mt-2 text-sm font-semibold text-danger">{deleteError}</p>}
      </form>
    </>
  );
}
