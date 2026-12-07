import { describe, expect, it } from 'vitest';
import {
  UPLOAD_MAX_DIMENSION,
  UPLOAD_TARGET_BYTES,
  compressImageFile,
  compressImageForUpload,
  compressedFileName,
  scaledImageSize,
  type CompressionCanvas,
  type CompressionSource,
  type ImageCompressionDeps
} from '@/lib/imageCompression';

type CanvasRequest = { type?: string; quality?: number };

function fakeCanvas(sizes: number[], requests: CanvasRequest[] = [], drawn: unknown[][] = []) {
  const canvas: CompressionCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage: (...args: unknown[]) => {
        drawn.push(args);
      }
    }),
    toBlob: (callback, type, quality) => {
      requests.push({ type, quality });
      const size = sizes[Math.min(requests.length - 1, sizes.length - 1)];
      callback(new Blob([new Uint8Array(size)], { type: type || 'image/webp' }));
    }
  };
  return { canvas, requests, drawn };
}

function depsFor(
  canvas: CompressionCanvas,
  loaded: CompressionSource = { width: 3200, height: 1800, source: { id: 'bitmap' } }
): ImageCompressionDeps {
  return {
    loadSource: async () => loaded,
    createCanvas: () => canvas
  };
}

describe('browser image compression', () => {
  it('reduces the largest dimension without distorting the image', () => {
    expect(scaledImageSize({ width: 3200, height: 1800 })).toEqual({ width: 1600, height: 900 });
    expect(scaledImageSize({ width: 900, height: 1200 })).toEqual({ width: 900, height: 1200 });
    expect(scaledImageSize({ width: 0, height: 0 })).toEqual({ width: 0, height: 0 });
    expect(UPLOAD_MAX_DIMENSION).toBe(1600);
  });

  it('lowers the quality until the file fits the target and reports progress', async () => {
    const file = new File([new Uint8Array(2 * 1024 * 1024)], 'photo.PNG', { type: 'image/png' });
    const { canvas, requests, drawn } = fakeCanvas([900 * 1024, 120 * 1024]);
    const loaded = { width: 3200, height: 1800, source: { id: 'bitmap' } };
    const progress: number[] = [];

    const result = await compressImageFile(
      file,
      { targetBytes: 250 * 1024, qualities: [0.85, 0.6], onProgress: (value) => progress.push(value) },
      depsFor(canvas, loaded)
    );

    expect(requests.map((request) => request.quality)).toEqual([0.85, 0.6]);
    expect(requests.every((request) => request.type === 'image/webp')).toBe(true);
    expect(drawn[0]).toEqual([loaded.source, 0, 0, 1600, 900]);
    expect(result).toMatchObject({
      width: 1600,
      height: 900,
      quality: 0.6,
      mimeType: 'image/webp',
      bytes: 120 * 1024,
      originalBytes: file.size
    });
    expect(result.file.name).toBe('photo.webp');
    expect(result.file.type).toBe('image/webp');
    expect(progress[0]).toBe(0.02);
    expect(progress[progress.length - 1]).toBe(1);
    expect(progress).toEqual([...progress].sort((left, right) => left - right));
  });

  it('keeps the nominal quality when the first encode already fits', async () => {
    const file = new File([new Uint8Array(800 * 1024)], 'cover.jpg', { type: 'image/jpeg' });
    const { canvas, requests } = fakeCanvas([200 * 1024]);

    const result = await compressImageFile(
      file,
      { qualities: [0.85, 0.7] },
      depsFor(canvas, { width: 800, height: 600, source: {} })
    );

    expect(requests).toHaveLength(1);
    expect(result.quality).toBe(0.85);
    expect(result.width).toBe(800);
    expect(result.bytes).toBeLessThanOrEqual(UPLOAD_TARGET_BYTES);
  });

  it('fails when the browser cannot encode WebP', async () => {
    const canvas: CompressionCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: () => {} }),
      toBlob: (callback) => callback(new Blob(['x'], { type: 'image/png' }))
    };

    await expect(
      compressImageFile(
        new File(['x'], 'a.png', { type: 'image/png' }),
        {},
        depsFor(canvas, { width: 100, height: 100, source: {} })
      )
    ).rejects.toThrow(/WebP/);
  });

  it('falls back to the original file when compression fails or grows the file', async () => {
    const file = new File([new Uint8Array(100 * 1024)], 'small.jpg', { type: 'image/jpeg' });

    const bigger = fakeCanvas([400 * 1024]).canvas;
    const kept = await compressImageForUpload(file, {}, depsFor(bigger, { width: 800, height: 600, source: {} }));
    expect(kept).toBe(file);

    const failing = await compressImageForUpload(file, {}, {
      loadSource: async () => {
        throw new Error('boom');
      }
    });
    expect(failing).toBe(file);
  });

  it('names the compressed file after the output format', () => {
    expect(compressedFileName('photo.JPEG', 'image/webp')).toBe('photo.webp');
    expect(compressedFileName('sans-extension', 'image/jpeg')).toBe('sans-extension.jpg');
  });
});
