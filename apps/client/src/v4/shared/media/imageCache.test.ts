import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearImageCache,
  decodeImage,
  isImageDecoded,
  toLqipUrl,
  toThumbUrl,
} from './imageCache';

class MockImage {
  static instances: MockImage[] = [];
  src = '';
  decoding = 'auto';
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  decode = vi.fn(() => Promise.resolve());

  constructor() {
    MockImage.instances.push(this);
  }
}

describe('imageCache', () => {
  const originalImage = globalThis.Image;

  beforeEach(() => {
    clearImageCache();
    MockImage.instances = [];
    globalThis.Image = MockImage as unknown as typeof Image;
  });

  afterEach(() => {
    globalThis.Image = originalImage;
    clearImageCache();
  });

  it('maps content card/hero/land URLs to thumb and lqip WebP paths', () => {
    expect(toThumbUrl('/content/cards/corn/aeromancer-dbdf045.webp')).toBe(
      '/content-thumbs/thumb/cards/corn/aeromancer-dbdf045.webp',
    );
    expect(toLqipUrl('/content/heroes/bmo.png')).toBe('/content-thumbs/lqip/heroes/bmo.webp');
    expect(toThumbUrl('/content/lands/blue/plains.jpg')).toBe('/content-thumbs/thumb/lands/blue/plains.webp');
  });

  it('passes through non-content URLs unchanged', () => {
    expect(toThumbUrl('/icons/icon-192.png')).toBe('/icons/icon-192.png');
    expect(toLqipUrl('https://example.com/pic.png')).toBe('https://example.com/pic.png');
    expect(toThumbUrl('data:image/png;base64,abc')).toBe('data:image/png;base64,abc');
  });

  it('deduplicates concurrent decodeImage calls and caches decoded URLs', async () => {
    const url = '/content-thumbs/thumb/cards/test.webp';
    const p1 = decodeImage(url);
    const p2 = decodeImage(url);
    expect(MockImage.instances).toHaveLength(1);
    expect(isImageDecoded(url)).toBe(false);

    MockImage.instances[0]!.onload?.();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(true);
    expect(r2).toBe(true);
    expect(isImageDecoded(url)).toBe(true);

    // Subsequent call resolves immediately without creating a new Image.
    const r3 = await decodeImage(url);
    expect(r3).toBe(true);
    expect(MockImage.instances).toHaveLength(1);
  });

  it('handles decode errors cleanly without marking URL as decoded', async () => {
    const url = '/content-thumbs/thumb/cards/missing.webp';
    const p = decodeImage(url);
    MockImage.instances[0]!.onerror?.();
    expect(await p).toBe(false);
    expect(isImageDecoded(url)).toBe(false);
  });
});
