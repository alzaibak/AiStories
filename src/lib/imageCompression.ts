/**
 * Compression des images côté navigateur, avant l'envoi : le fichier est
 * redimensionné (1600 px max), ré-encodé en WebP par canvas et sa qualité
 * descend par paliers jusqu'à passer sous la cible. Le serveur applique ensuite
 * son propre pipeline (1200 px, variantes, image sociale) sur un fichier déjà
 * léger, ce qui raccourcit l'envoi sans dégrader le rendu final.
 */
export const UPLOAD_MAX_DIMENSION = 1600;
export const UPLOAD_TARGET_BYTES = 500 * 1024;
export const UPLOAD_QUALITY_STEPS = [0.85, 0.78, 0.7, 0.62, 0.55];

export type ImageSize = { width: number; height: number };

export type CompressionCanvas = {
  width: number;
  height: number;
  getContext: (contextId: '2d') => { drawImage: (source: unknown, x: number, y: number, width: number, height: number) => void } | null;
  toBlob: (callback: (blob: Blob | null) => void, type?: string, quality?: number) => void;
};

export type CompressionSource = ImageSize & { source: unknown; close?: () => void };

export type ImageCompressionDeps = {
  loadSource?: (file: File) => Promise<CompressionSource>;
  createCanvas?: (width: number, height: number) => CompressionCanvas;
};

export type ImageCompressionOptions = {
  maxDimension?: number;
  targetBytes?: number;
  qualities?: number[];
  onProgress?: (value: number) => void;
};

export type ImageCompressionResult = {
  file: File;
  width: number;
  height: number;
  quality: number;
  mimeType: string;
  originalBytes: number;
  bytes: number;
};

/** Dimensions après réduction proportionnelle, jamais agrandies. */
export function scaledImageSize({ width, height }: ImageSize, maxDimension = UPLOAD_MAX_DIMENSION): ImageSize {
  const largest = Math.max(width, height);
  if (!Number.isFinite(largest) || largest <= 0) return { width: 0, height: 0 };
  const scale = Math.min(1, maxDimension / largest);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function compressedFileName(name: string, mimeType: string) {
  const base = name.replace(/\.[^.]+$/, '').trim() || 'image';
  return `${base}.${mimeType === 'image/webp' ? 'webp' : 'jpg'}`;
}

async function loadBrowserSource(file: File): Promise<CompressionSource> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    return { width: bitmap.width, height: bitmap.height, source: bitmap, close: () => bitmap.close() };
  }
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('Image illisible.'));
      element.src = url;
    });
    return {
      width: image.naturalWidth,
      height: image.naturalHeight,
      source: image,
      close: () => URL.revokeObjectURL(url)
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function browserCanvas(width: number, height: number): CompressionCanvas {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function encode(canvas: CompressionCanvas, type: string, quality: number) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Encodage canvas impossible.'))),
      type,
      quality
    );
  });
}

export async function compressImageFile(
  file: File,
  options: ImageCompressionOptions = {},
  deps: ImageCompressionDeps = {}
): Promise<ImageCompressionResult> {
  const {
    maxDimension = UPLOAD_MAX_DIMENSION,
    targetBytes = UPLOAD_TARGET_BYTES,
    qualities = UPLOAD_QUALITY_STEPS,
    onProgress
  } = options;
  const report = (value: number) => onProgress?.(Math.min(1, Math.max(0, value)));

  report(0.02);
  const loaded = await (deps.loadSource || loadBrowserSource)(file);
  try {
    const size = scaledImageSize(loaded, maxDimension);
    if (!size.width || !size.height) throw new Error('Dimensions de l’image inconnues.');
    const canvas = (deps.createCanvas || browserCanvas)(size.width, size.height);
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D indisponible.');
    context.drawImage(loaded.source, 0, 0, size.width, size.height);
    report(0.15);

    let blob: Blob | null = null;
    let quality = qualities[qualities.length - 1];
    for (let index = 0; index < qualities.length; index += 1) {
      quality = qualities[index];
      blob = await encode(canvas, 'image/webp', quality);
      if (blob.type && blob.type !== 'image/webp') {
        throw new Error('WebP n’est pas pris en charge par ce navigateur.');
      }
      report(0.15 + 0.8 * ((index + 1) / qualities.length));
      if (blob.size <= targetBytes) break;
    }
    if (!blob) throw new Error('Encodage canvas impossible.');

    report(1);
    return {
      file: new File([blob], compressedFileName(file.name, blob.type), {
        type: blob.type,
        lastModified: Date.now()
      }),
      width: size.width,
      height: size.height,
      quality,
      mimeType: blob.type,
      originalBytes: file.size,
      bytes: blob.size
    };
  } finally {
    loaded.close?.();
  }
}

/**
 * Variante utilisée avant l'envoi : renvoie le fichier d'origine si la
 * compression échoue ou ne réduit pas son poids, pour ne jamais bloquer un
 * téléversement.
 */
export async function compressImageForUpload(
  file: File,
  options: ImageCompressionOptions = {},
  deps: ImageCompressionDeps = {}
): Promise<File> {
  try {
    const result = await compressImageFile(file, options, deps);
    return result.bytes < file.size ? result.file : file;
  } catch {
    return file;
  }
}
