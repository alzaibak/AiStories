import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CookieConsentBanner,
  COOKIE_CONSENT_STORAGE_KEY,
  hasNonEssentialConsent,
  openCookieConsentSettings
} from '@/components/CookieConsentBanner';
import { LEGAL_DOCUMENTS } from '@/lib/legalDocuments';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  window.localStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(locale = 'fr') {
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[`/${locale}`]}>
        <Routes>
          <Route path="/:locale" element={<CookieConsentBanner />} />
        </Routes>
      </MemoryRouter>
    );
  });
}

function click(button: HTMLButtonElement) {
  act(() => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

describe('bandeau de consentement aux cookies', () => {
  it('affiche le bandeau en français sans consentement préalable', () => {
    render('fr');
    expect(container.textContent).toContain('Tout accepter');
    expect(container.textContent).toContain('Refuser');
    expect(container.textContent).toContain('Personnaliser');
    expect(hasNonEssentialConsent('analytics')).toBe(false);
  });

  it('refuse tous les cookies non essentiels et mémorise le choix', () => {
    render('fr');
    const refuse = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Refuser');
    expect(refuse).toBeTruthy();
    click(refuse as HTMLButtonElement);
    const stored = JSON.parse(window.localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY) || '{}');
    expect(stored.analytics).toBe(false);
    expect(stored.marketing).toBe(false);
    expect(stored.necessary).toBe(true);
    expect(hasNonEssentialConsent('analytics')).toBe(false);
    expect(container.textContent).not.toContain('Tout accepter');
  });

  it('accepte tout et permet un choix personnalisé', () => {
    render('en');
    const customize = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Customise');
    click(customize as HTMLButtonElement);
    const checkboxes = container.querySelectorAll('input[type="checkbox"]');
    expect(checkboxes.length).toBe(3);
    expect((checkboxes[0] as HTMLInputElement).disabled).toBe(true);
    act(() => {
      (checkboxes[1] as HTMLInputElement).click();
    });
    const save = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Save choice');
    click(save as HTMLButtonElement);
    expect(hasNonEssentialConsent('analytics')).toBe(true);
    expect(hasNonEssentialConsent('marketing')).toBe(false);
  });

  it('ne réaffiche pas le bandeau quand un choix est déjà enregistré', () => {
    window.localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY, JSON.stringify({ necessary: true, analytics: false, marketing: false, savedAt: '2026-12-17T00:00:00.000Z' }));
    render('ar');
    expect(container.textContent).toBe('');
  });

  it('rouvre le bandeau pour modifier un choix déjà enregistré', () => {
    window.localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY, JSON.stringify({ necessary: true, analytics: true, marketing: false, savedAt: '2026-12-17T00:00:00.000Z' }));
    render('fr');
    expect(container.textContent).toBe('');
    act(() => { openCookieConsentSettings(); });
    expect(container.textContent).toContain('Enregistrer mes choix');
    const checkboxes = container.querySelectorAll('input[type="checkbox"]');
    expect((checkboxes[1] as HTMLInputElement).checked).toBe(true);
    expect((checkboxes[2] as HTMLInputElement).checked).toBe(false);
    act(() => { (checkboxes[1] as HTMLInputElement).click(); });
    const save = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Enregistrer mes choix');
    click(save as HTMLButtonElement);
    expect(hasNonEssentialConsent('analytics')).toBe(false);
    expect(hasNonEssentialConsent('marketing')).toBe(false);
    expect(container.textContent).not.toContain('Enregistrer mes choix');
  });

  it('les quatre pages légales ont un chemin et un libellé dans les trois langues', () => {
    expect(LEGAL_DOCUMENTS).toHaveLength(4);
    for (const document of LEGAL_DOCUMENTS) {
      for (const language of ['ar', 'en', 'fr'] as const) {
        expect(document.label[language].length).toBeGreaterThan(2);
      }
    }
  });
});
