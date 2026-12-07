import { describe, expect, it } from 'vitest';
import { UPLOAD_PROGRESS_LABELS, progressPercent } from '@/lib/uploadProgress';

describe('upload progress', () => {
  it('clamps and rounds the progress value', () => {
    expect(progressPercent(0)).toBe(0);
    expect(progressPercent(0.424)).toBe(42);
    expect(progressPercent(1)).toBe(100);
    expect(progressPercent(1.4)).toBe(100);
    expect(progressPercent(-1)).toBe(0);
    expect(progressPercent(Number.NaN)).toBe(0);
  });

  it('labels the progress in the three site languages', () => {
    expect(UPLOAD_PROGRESS_LABELS.ar).toMatch(/جارٍ/);
    expect(UPLOAD_PROGRESS_LABELS.fr).toMatch(/téléversement/i);
    expect(UPLOAD_PROGRESS_LABELS.en).toMatch(/uploading/i);
  });
});
