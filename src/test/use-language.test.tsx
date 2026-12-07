import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { duplicateEmailMessages } from '@/lib/authErrors';
import { SITE_LANGUAGES, isSiteLanguage } from '@/lib/localization';

let root: Root | undefined;
let container: HTMLDivElement | undefined;

function Probe() {
  const language = useSiteLanguage();
  return <span>{language}</span>;
}

async function renderAt(path: string) {
  container?.remove();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/:locale/*" element={<Probe />} />
          <Route path="*" element={<Probe />} />
        </Routes>
      </MemoryRouter>
    );
  });
  return container.textContent;
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

describe('shared language helpers', () => {
  it('reads the locale from the route and falls back to Arabic', async () => {
    expect(await renderAt('/fr/stories')).toBe('fr');
    expect(await renderAt('/en/stories')).toBe('en');
    expect(await renderAt('/ar/stories')).toBe('ar');
    expect(await renderAt('/xx/stories')).toBe('ar');
    expect(await renderAt('/')).toBe('ar');
  });

  it('recognises only the supported languages', () => {
    expect(SITE_LANGUAGES).toEqual(['ar', 'en', 'fr']);
    expect(isSiteLanguage('fr')).toBe(true);
    expect(isSiteLanguage('de')).toBe(false);
    expect(isSiteLanguage(undefined)).toBe(false);
  });

  it('keeps a non-empty duplicate-email message for each language', () => {
    for (const language of SITE_LANGUAGES) {
      expect(duplicateEmailMessages[language].length).toBeGreaterThan(20);
    }
  });
});
