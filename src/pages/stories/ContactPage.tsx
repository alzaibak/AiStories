import { useState, type FormEvent } from 'react';
import { Mail, Send } from 'lucide-react';
import { api } from '@/lib/api';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { translateText } from '@/lib/localization';
import { Container, SiteLayout } from './StoryPlatform';
import { NewsletterSignup } from '@/components/NewsletterSignup';

const COPY = {
  ar: {
    eyebrow: 'تواصل معنا',
    title: 'اتصل بنا',
    intro: 'سؤال حول طلب أو كتاب أو اقتراح؟ اكتب لنا وسنرد في أقرب وقت.',
    name: 'الاسم',
    email: 'البريد الإلكتروني',
    subject: 'الموضوع',
    message: 'الرسالة',
    submit: 'إرسال الرسالة',
    busy: 'جارٍ الإرسال…',
    success: 'تم إرسال رسالتك. شكرًا لك!',
    error: 'تعذر إرسال الرسالة. حاول مرة أخرى.'
  },
  en: {
    eyebrow: 'Contact',
    title: 'Contact us',
    intro: 'A question about an order, a book or a suggestion? Write to us and we will reply as soon as possible.',
    name: 'Name',
    email: 'Email address',
    subject: 'Subject',
    message: 'Message',
    submit: 'Send message',
    busy: 'Sending…',
    success: 'Your message has been sent. Thank you!',
    error: 'Could not send the message. Please try again.'
  },
  fr: {
    eyebrow: 'Contact',
    title: 'Nous contacter',
    intro: 'Une question sur une commande, un livre ou une suggestion ? Écrivez-nous, nous répondrons dès que possible.',
    name: 'Nom',
    email: 'Adresse e-mail',
    subject: 'Objet',
    message: 'Message',
    submit: 'Envoyer le message',
    busy: 'Envoi…',
    success: 'Votre message a bien été envoyé. Merci !',
    error: 'Impossible d’envoyer le message. Réessayez.'
  }
} as const;

export function ContactPage() {
  const language = useSiteLanguage();
  const copy = COPY[language];
  const [form, setForm] = useState({ name: '', email: '', subject: '', message: '' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api.post('/contact', { ...form, language });
      setNotice(copy.success);
      setForm({ name: '', email: '', subject: '', message: '' });
    } catch {
      setError(copy.error);
    } finally {
      setBusy(false);
    }
  }

  const fieldClass = 'mt-1.5 w-full rounded-xl border border-line bg-surface px-3 py-2.5 text-sm text-ink';

  return (
    <SiteLayout>
      <main id="main-content">
        <Container className="max-w-3xl py-12 sm:py-16">
          <p className="text-sm font-semibold tracking-widest text-brand-ink">{copy.eyebrow}</p>
          <h1 className="mt-3 flex items-center gap-3 text-3xl font-semibold text-brand-ink sm:text-4xl">
            <Mail size={28} aria-hidden="true" /> {copy.title}
          </h1>
          <p className="mt-3 leading-8 text-ink-muted">{copy.intro}</p>
          {notice && <p role="status" className="mt-5 rounded-xl bg-brand-soft p-4 text-sm font-semibold text-brand-ink">{notice}</p>}
          {error && <p role="alert" className="mt-5 rounded-xl bg-red-50 p-4 text-sm font-semibold text-red-800">{error}</p>}
          <form onSubmit={submit} className="mt-7 space-y-4 rounded-2xl border border-line bg-surface p-5 sm:p-6">
            <label className="block text-sm font-semibold text-ink">{copy.name}
              <input required minLength={2} maxLength={120} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} className={fieldClass} autoComplete="name" />
            </label>
            <label className="block text-sm font-semibold text-ink">{copy.email}
              <input required type="email" maxLength={255} dir="ltr" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} className={fieldClass} autoComplete="email" />
            </label>
            <label className="block text-sm font-semibold text-ink">{copy.subject}
              <input required minLength={2} maxLength={200} value={form.subject} onChange={(event) => setForm({ ...form, subject: event.target.value })} className={fieldClass} />
            </label>
            <label className="block text-sm font-semibold text-ink">{copy.message}
              <textarea required minLength={10} maxLength={5000} rows={6} value={form.message} onChange={(event) => setForm({ ...form, message: event.target.value })} className={fieldClass} />
            </label>
            <button disabled={busy} className="inline-flex items-center gap-2 rounded-full bg-brand px-5 py-3 text-sm font-semibold text-brand-on disabled:opacity-50">
              <Send size={15} aria-hidden="true" /> {busy ? copy.busy : copy.submit}
            </button>
          </form>
          <div className="mt-8">
            <NewsletterSignup language={language} />
          </div>
          <p className="mt-5 text-xs text-ink-faint">{translateText('المعلومات القانونية', language)}</p>
        </Container>
      </main>
    </SiteLayout>
  );
}
