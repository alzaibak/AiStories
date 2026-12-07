import type { ReactNode } from 'react';

type PageHeaderProps = {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  actions?: ReactNode;
};

/**
 * En-tête commun aux pages publiques : un seul titre de page, un sous-titre
 * facultatif qui dit à quoi sert l'écran, et des actions alignées à droite.
 */
export function PageHeader({ eyebrow, title, subtitle, actions }: PageHeaderProps) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow && <p className="text-sm font-semibold tracking-widest text-brand-ink">{eyebrow}</p>}
        <h1 className="mt-3 text-3xl font-semibold text-brand-ink sm:text-4xl">{title}</h1>
        {subtitle && <p className="mt-3 max-w-2xl leading-8 text-ink-muted">{subtitle}</p>}
      </div>
      {actions}
    </header>
  );
}
