import { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { SiteLanguage } from '@/lib/localization';
import { copy } from './translations';

export function DeleteDialog({
  language,
  mode,
  count,
  label,
  busy,
  onCancel,
  onConfirm
}: {
  language: SiteLanguage;
  mode: 'single' | 'batch';
  count: number;
  label?: string | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const text = copy[language];
  const [confirmation, setConfirmation] = useState('');
  const canConfirm = !busy && confirmation.trim() === 'SUPPRIMER';
  const titleId = 'archive-delete-title';
  const descriptionId = 'archive-delete-description';
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(busy);
  const cancelRef = useRef(onCancel);
  busyRef.current = busy;
  cancelRef.current = onCancel;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current) {
        cancelRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (!focusables || !focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (previous && document.contains(previous)) previous.focus();
    };
  }, []);

  return <div
    ref={dialogRef}
    className="fixed inset-0 z-50 grid place-items-center bg-slate-950/50 p-4"
    role="dialog"
    aria-modal="true"
    aria-labelledby={titleId}
    aria-describedby={descriptionId}
    onClick={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}
  >
    <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
      <span className="grid h-11 w-11 place-items-center rounded-2xl bg-red-50 text-red-700"><Trash2 size={20} aria-hidden="true" /></span>
      <h2 id={titleId} className="mt-4 text-lg font-black text-slate-900">{mode === 'single' ? text.confirmSingle : text.confirmBatch}</h2>
      <div id={descriptionId}>
        {mode === 'single' && label && <p className="mt-2 text-sm text-slate-600">{text.orderNumber} : <span className="font-mono font-semibold text-slate-900">{label}</span></p>}
        {mode === 'batch' && <p className="mt-2 text-sm text-slate-600">{count} {text.selected}</p>}
      </div>
      <label className="mt-4 block text-sm font-semibold text-slate-700">{text.typeToConfirm}
        <input
          ref={inputRef}
          value={confirmation}
          disabled={busy}
          onChange={(event) => setConfirmation(event.target.value)}
          placeholder="SUPPRIMER"
          autoComplete="off"
          spellCheck={false}
          dir="ltr"
          className="mt-1.5 w-full rounded-xl border border-slate-300 px-3 py-2.5 disabled:bg-slate-50"
        />
      </label>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={busy} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 disabled:opacity-50">{text.cancel}</button>
        <button type="button" onClick={onConfirm} disabled={!canConfirm} className="rounded-xl bg-red-700 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">{busy ? text.deleting : text.confirm}</button>
      </div>
    </div>
  </div>;
}
