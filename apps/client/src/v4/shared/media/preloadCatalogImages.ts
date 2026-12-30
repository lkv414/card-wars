import { cards, heroes, lands } from '@card-wars/content';
import { toLqipUrl, toThumbUrl } from './imageCache';

// Keep in sync with apps/client/public/sw.js
export const CONTENT_CACHE_NAME = 'card-wars-content-v1';
export const THUMBS_CACHE_NAME = 'card-wars-thumbs-v1';
const CARD_BACK_URL = '/content/other/card-back-6cefc0e.webp';

export interface PreloadImagesProgress {
  done: number;
  total: number;
  cached: number;
  downloaded: number;
  failed: number;
}

/**
 * Returns the deduplicated list of all catalog artwork URLs:
 * full scans (/content/...), WebP thumbnails, and LQIP previews (/content-thumbs/...).
 */
export function collectCatalogImageUrls(options?: { includeFull?: boolean; includeThumbs?: boolean }): string[] {
  const includeFull = options?.includeFull ?? true;
  const includeThumbs = options?.includeThumbs ?? true;
  const urls = new Set<string>();

  if (includeFull) {
    urls.add(CARD_BACK_URL);
  }

  const pushAsset = (src?: string) => {
    if (!src) return;
    if (includeFull) {
      urls.add(src);
    }
    if (includeThumbs) {
      const thumb = toThumbUrl(src);
      if (thumb !== src) urls.add(thumb);
      const lqip = toLqipUrl(src);
      if (lqip !== src) urls.add(lqip);
    }
  };

  for (const c of cards) pushAsset(c.image);
  for (const h of heroes) pushAsset(h.image);
  for (const l of lands) pushAsset(l.image);

  return [...urls];
}

function cacheNameForUrl(url: string): string {
  return url.startsWith('/content-thumbs/') ? THUMBS_CACHE_NAME : CONTENT_CACHE_NAME;
}

/** Counts how many of the given URLs are already stored in Cache Storage. */
export async function countCachedCatalogImages(urls: readonly string[]): Promise<number> {
  if (typeof caches === 'undefined' || urls.length === 0) return 0;
  try {
    const [contentCache, thumbsCache] = await Promise.all([
      caches.open(CONTENT_CACHE_NAME),
      caches.open(THUMBS_CACHE_NAME),
    ]);
    const [contentKeys, thumbsKeys] = await Promise.all([
      contentCache.keys(),
      thumbsCache.keys(),
    ]);
    const cachedPaths = new Set<string>();
    for (const req of contentKeys) {
      try {
        cachedPaths.add(new URL(req.url).pathname);
      } catch {
        cachedPaths.add(req.url);
      }
    }
    for (const req of thumbsKeys) {
      try {
        cachedPaths.add(new URL(req.url).pathname);
      } catch {
        cachedPaths.add(req.url);
      }
    }
    let count = 0;
    for (const url of urls) {
      if (cachedPaths.has(url)) count += 1;
    }
    return count;
  } catch {
    return 0;
  }
}

/**
 * Downloads and stores all given image URLs into the Service Worker's Cache Storage
 * using bounded concurrency and cooperative AbortSignal cancellation.
 * Already-cached entries are skipped without network requests.
 */
export async function preloadCatalogImages(
  urls: readonly string[],
  options?: {
    concurrency?: number;
    signal?: AbortSignal;
    onProgress?: (progress: PreloadImagesProgress) => void;
  },
): Promise<PreloadImagesProgress> {
  const total = urls.length;
  const progress: PreloadImagesProgress = {
    done: 0,
    total,
    cached: 0,
    downloaded: 0,
    failed: 0,
  };
  if (total === 0) {
    options?.onProgress?.({ ...progress });
    return progress;
  }

  const concurrency = Math.max(1, options?.concurrency ?? 8);
  const signal = options?.signal;
  const hasCaches = typeof caches !== 'undefined';

  let contentCache: Cache | null = null;
  let thumbsCache: Cache | null = null;
  if (hasCaches) {
    try {
      [contentCache, thumbsCache] = await Promise.all([
        caches.open(CONTENT_CACHE_NAME),
        caches.open(THUMBS_CACHE_NAME),
      ]);
    } catch {
      contentCache = null;
      thumbsCache = null;
    }
  }

  let cursor = 0;
  const report = () => {
    options?.onProgress?.({ ...progress });
  };

  const worker = async () => {
    while (cursor < total) {
      if (signal?.aborted) return;
      const idx = cursor++;
      const url = urls[idx]!;
      const cache = cacheNameForUrl(url) === THUMBS_CACHE_NAME ? thumbsCache : contentCache;

      try {
        if (cache) {
          const hit = await cache.match(url);
          if (hit) {
            progress.cached += 1;
            progress.done += 1;
            report();
            continue;
          }
        }
        const res = await fetch(url, { signal, credentials: 'same-origin' });
        if (!res.ok) {
          progress.failed += 1;
        } else {
          const ct = res.headers.get('content-type') || '';
          if (ct.includes('text/html')) {
            progress.failed += 1;
          } else {
            if (cache) {
              try {
                await cache.put(url, res.clone());
              } catch {
                // ignore quota errors
              }
            }
            progress.downloaded += 1;
          }
        }
      } catch (err) {
        if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          return;
        }
        progress.failed += 1;
      }

      progress.done += 1;
      report();
    }
  };

  report();
  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()));
  return progress;
}
