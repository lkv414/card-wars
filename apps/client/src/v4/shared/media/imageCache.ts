const CONTENT_IMAGE_RE = /^\/content\/(cards|heroes|lands)\/(.+?)\.(webp|png|jpe?g)(\?.*)?$/i;
const MAX_RETAINED_IMAGES = 400;

const decodedUrls = new Set<string>();
const inflight = new Map<string, Promise<boolean>>();
const retained = new Map<string, HTMLImageElement>();

/**
 * Maps a `/content/(cards|heroes|lands)/...` URL to its lightweight WebP thumbnail URL.
 * Non-matching URLs pass through unchanged.
 */
export function toThumbUrl(originalSrc: string): string {
  const m = CONTENT_IMAGE_RE.exec(originalSrc);
  if (!m) return originalSrc;
  return `/content-thumbs/thumb/${m[1]}/${m[2]}.webp`;
}

/**
 * Maps a `/content/(cards|heroes|lands)/...` URL to its tiny blurred LQIP preview URL.
 * Non-matching URLs pass through unchanged.
 */
export function toLqipUrl(originalSrc: string): string {
  const m = CONTENT_IMAGE_RE.exec(originalSrc);
  if (!m) return originalSrc;
  return `/content-thumbs/lqip/${m[1]}/${m[2]}.webp`;
}

export function isImageDecoded(url: string): boolean {
  return decodedUrls.has(url);
}

function retainDecoded(url: string, img: HTMLImageElement): void {
  if (retained.has(url)) {
    retained.delete(url);
  }
  retained.set(url, img);
  while (retained.size > MAX_RETAINED_IMAGES) {
    const oldestKey = retained.keys().next().value;
    if (oldestKey === undefined) break;
    retained.delete(oldestKey);
    decodedUrls.delete(oldestKey);
  }
}

/**
 * Fetches and decodes an image off the main paint path before marking it ready.
 * Deduplicates concurrent requests for the same URL and retains recent bitmaps in memory
 * so revisiting cards renders instantaneously without progressive scanlines.
 */
export function decodeImage(url: string): Promise<boolean> {
  if (!url) return Promise.resolve(false);
  if (decodedUrls.has(url)) return Promise.resolve(true);

  const existing = inflight.get(url);
  if (existing) return existing;

  if (typeof Image === 'undefined') {
    return Promise.resolve(false);
  }

  const promise = new Promise<boolean>((resolve) => {
    const img = new Image();
    img.decoding = 'async';

    const finish = (ok: boolean) => {
      inflight.delete(url);
      if (ok) {
        decodedUrls.add(url);
        retainDecoded(url, img);
      }
      resolve(ok);
    };

    img.onload = () => {
      if (typeof img.decode === 'function') {
        img.decode().then(() => finish(true)).catch(() => finish(false));
      } else {
        finish(true);
      }
    };
    img.onerror = () => finish(false);
    img.src = url;
  });

  inflight.set(url, promise);
  return promise;
}

export function clearImageCache(): void {
  decodedUrls.clear();
  inflight.clear();
  retained.clear();
}
