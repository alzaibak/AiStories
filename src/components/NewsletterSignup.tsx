import { useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import type { SiteLanguage } from '@/lib/localization';

const COPY: Record<SiteLanguage, {
  title: string;
  text: string;
  emailLabel: string;
  button: string;
  busy: string;
  success: string;
  error: string;
}> = {
  ar: {
    title: 'النشرة البريدية',
    text: 'أخبار المشروع والقصص الجديدة، برسالة واحدة عند الإصدار. التأكيد برابط في البريد.',
    emailLabel: 'البريد الإلكتروني',
    button: 'اشترك',
    busy: 'جارٍ الإرسال…',
    success: 'إن كانت هذه الإضافة ممكنة، فقد أُرسل إليك رابط التأكيد.',
    error: 'تعذر إرسال الطلب. حاول مرة أخرى.'
  },
  en: {
    title: 'Newsletter',
    text: 'Project news and new stories, one message at release. Confirm with a link sent by email.',
    emailLabel: 'Email address',
    button: 'Subscribe',
    busy: 'Sending…',
    success: 'If this address can be confirmed, a confirmation link has been sent.',
    error: 'Could not send the request. Please try again.'
  },
  fr: {
    title: 'Newsletter',
    text: 'Les actualités du projet et les nouvelles histoires, un seul message à chaque sortie. Confirmation par lien envoyé par e-mail.',
    emailLabel: 'Adresse e-mail',
    button: 'S’inscrire',
    busy: 'Envoi…',
    success: 'Si cette adresse peut être confirmée, un lien de confirmation vient d’être envoyé.',
    error: 'Impossible d’envoyer la demande. Réessayez.'
  }
};

export function NewsletterSignup({ language, compact = false }: { language: SiteLanguage; compact?: boolean }) {
  const copy = COPY[language];
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await api.post('/newsletter/subscribe', { email, language });
      setMessage(copy.success);
      setEmail('');
    } catch {
      setError(copy.error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div dir={language === 'ar' ? 'rtl' : 'ltr'} className={compact ? '' : 'rounded-2xl border border-line bg-surface p-5'}>
      <p className="text-sm font-semibold text-brand-ink">{copy.title}</p>
      {!compact && <p className="mt-1 text-xs leading-6 text-ink-muted">{copy.text}</p>}
      <form onSubmit={submit} className="mt-3 flex flex-wrap items-end gap-2">
        <label className="sr-only" htmlFor={`newsletter-email-${compact ? 'footer' : 'page'}`}>{copy.emailLabel}</label>
        <input
          id={`newsletter-email-${compact ? 'footer' : 'page'}`}
          type="email"
          required
          maxLength={255}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder={copy.emailLabel}
          autoComplete="email"
          dir="ltr"
          className="min-w-48 flex-1 rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink"
        />
        <button disabled={busy} className="rounded-full bg-brand px-4 py-2 text-sm font-semibold text-brand-on disabled:opacity-50">
          {busy ? copy.busy : copy.button}
        </button>
      </form>
      {message && <p role="status" className="mt-2 text-xs font-semibold text-brand-ink">{message}</p>}
      {error && <p role="alert" className="mt-2 text-xs font-semibold text-danger">{error}</p>}
    </div>
  );
}
