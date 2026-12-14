import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  writeFile: vi.fn(),
  getUri: vi.fn(),
  share: vi.fn()
}));

vi.mock('@capacitor/filesystem', () => ({
  Filesystem: { writeFile: native.writeFile, getUri: native.getUri },
  Directory: { Data: 'DATA' }
}));

vi.mock('@capacitor/share', () => ({
  Share: { share: native.share }
}));

import { deliverEbook } from '@/lib/offline/ebooks';

describe('deliverEbook on a phone', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (window as unknown as { Capacitor?: { isNativePlatform: () => boolean } }).Capacitor = {
      isNativePlatform: () => true
    };
    native.writeFile.mockResolvedValue({ uri: 'file:///data/Hikayat/book.pdf' });
    native.getUri.mockResolvedValue({ uri: 'file:///data/Hikayat/book.pdf' });
    native.share.mockResolvedValue(undefined);
  });

  it('writes the PDF as base64 bytes before sharing it', async () => {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
    const blob = new Blob([bytes], { type: 'application/pdf' });

    await expect(deliverEbook(blob, 'book.pdf', 'Book')).resolves.toBe('shared');

    expect(native.writeFile).toHaveBeenCalledWith({
      path: 'Hikayat/book.pdf',
      data: btoa('%PDF-1.4'),
      directory: 'DATA',
      recursive: true
    });
    expect(native.share).toHaveBeenCalledWith({
      title: 'Book',
      url: 'file:///data/Hikayat/book.pdf',
      dialogTitle: 'Book'
    });
  });
});
