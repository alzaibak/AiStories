// Pages légales (mentions légales, CGV, confidentialité, cookies).
// Le texte vient de l'API (`/legal/:code`) : version enregistrée par l'admin
// ou modèle par défaut dans la langue active.
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { translateText as t } from '@/lib/localization';
import { useSiteLanguage } from '@/hooks/useLanguage';
import type { LegalCode } from '@/lib/legalDocuments';
import { SiteLayout, Container, LoadingState, ErrorState } from './StoryPlatform';

type LegalDocumentResponse = { code: string; title: string; body: string; path: string };

export function LegalPage({ code }: { code: LegalCode }) {
  const language = useSiteLanguage();
  const [document, setDocument] = useState<LegalDocumentResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setDocument(null);
    setError(null);
    api.get<LegalDocumentResponse>(`/legal/${code}?lang=${language}`)
      .then((response) => { if (active) setDocument(response); })
      .catch((caught) => {
        if (active) setError(caught instanceof Error ? caught.message : t('تعذر تحميل الصفحة.', language));
      });
    return () => { active = false; };
  }, [code, language]);

  return (
    <SiteLayout>
      <main>
        <Container className="max-w-4xl py-12 sm:py-16">
          {!document && !error && <LoadingState />}
          {error && <ErrorState message={error} />}
          {document && (
            <>
              <p className="text-sm font-semibold tracking-widest text-brand-ink">{t('المعلومات القانونية', language)}</p>
              <h1 className="mt-3 text-3xl font-semibold leading-relaxed text-brand-ink sm:text-4xl">{document.title}</h1>
              <article className="mt-7 whitespace-pre-wrap rounded-2xl border border-line bg-surface p-6 leading-8 text-ink">
                {document.body}
              </article>
            </>
          )}
        </Container>
      </main>
    </SiteLayout>
  );
}
