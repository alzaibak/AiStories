// Pages légales (mentions légales, CGV, confidentialité, cookies).
// Le texte vient de l'API (`/legal/:code`) : fichier local édité à la main
// (`backend/data/legal-pages.json`) ou modèle par défaut.
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { translateText as t } from '@/lib/localization';
import { useSiteLanguage } from '@/hooks/useLanguage';
import type { LegalCode } from '@/lib/legalDocuments';
import { SiteLayout, Container, LoadingState, ErrorState } from './StoryPlatform';

type LegalDocumentResponse = { code: string; title: string; body: string; path: string; html?: boolean };

const ALLOWED_LEGAL_TAGS = new Set([
  'H1', 'H2', 'H3', 'H4', 'P', 'STRONG', 'EM', 'B', 'I', 'U', 'UL', 'OL', 'LI',
  'BR', 'BLOCKQUOTE', 'A', 'HR', 'SPAN'
]);

/* Garde un sous-ensemble sûr du HTML saisi à la main dans legal-pages.json. */
function sanitizeLegalHtml(html: string): string {
  if (typeof document === 'undefined') return '';
  const container = document.createElement('div');
  container.innerHTML = html;
  const clean = (parent: ParentNode) => {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === 8) {
        parent.removeChild(node);
        continue;
      }
      if (node.nodeType !== 1) continue;
      const element = node as HTMLElement;
      if (!ALLOWED_LEGAL_TAGS.has(element.tagName)) {
        clean(element);
        while (element.firstChild) parent.insertBefore(element.firstChild, element);
        parent.removeChild(element);
        continue;
      }
      for (const attribute of Array.from(element.attributes)) {
        const name = attribute.name.toLowerCase();
        const safeHref = element.tagName === 'A' && name === 'href'
          && /^(https?:\/\/|mailto:|\/)/i.test(attribute.value.trim());
        if (!safeHref) element.removeAttribute(attribute.name);
      }
      if (element.tagName === 'A') {
        element.setAttribute('rel', 'noopener noreferrer');
        element.setAttribute('target', '_blank');
      }
      clean(element);
    }
  };
  clean(container);
  return container.innerHTML;
}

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
              {document.html ? (
                <article
                  className="mt-7 rounded-2xl border border-line bg-surface p-6 leading-8 text-ink [&_a]:underline [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:mt-6 [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:mt-5 [&_h3]:text-lg [&_h3]:font-semibold [&_li]:mt-1 [&_ol]:mt-3 [&_ol]:list-decimal [&_ol]:ps-6 [&_p]:mt-3 [&_strong]:font-semibold [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:ps-6"
                  dangerouslySetInnerHTML={{ __html: sanitizeLegalHtml(document.body) }}
                />
              ) : (
                <article className="mt-7 whitespace-pre-wrap rounded-2xl border border-line bg-surface p-6 leading-8 text-ink">
                  {document.body}
                </article>
              )}
            </>
          )}
        </Container>
      </main>
    </SiteLayout>
  );
}
