import { clearImageCache } from '../media/imageCache';

export const THUMBS_CACHE_NAME = 'card-wars-thumbs-v1';
export const CONTENT_CACHE_NAME = 'card-wars-content-v1';

export interface OfflineCacheStats {
  thumbCount: number;
  hdCount: number;
  estimatedUsageMb: number;
  estimatedQuotaMb: number;
}

export interface OfflinePackProgress {
  done: number;
  total: number;
  cachedAlready: number;
}

interface OfflineManifest {
  version: number;
  count: number;
  thumbs: string[];
  lqips: string[];
}

export async function getOfflineCacheStats(): Promise<OfflineCacheStats> {
  if (typeof caches === 'undefined') {
    return { thumbCount: 0, hdCount: 0, estimatedUsageMb: 0, estimatedQuotaMb: 0 };
  }

  let thumbCount = 0;
  let hdCount = 0;
  try {
    const [thumbsCache, hdCache] = await Promise.all([
      caches.open(THUMBS_CACHE_NAME),
      caches.open(CONTENT_CACHE_NAME),
    ]);
    const [thumbKeys, hdKeys] = await Promise.all([thumbsCache.keys(), hdCache.keys()]);
    thumbCount = thumbKeys.length;
    hdCount = hdKeys.length;
  } catch {
    // ignore cache errors on restricted contexts
  }

  let estimatedUsageMb = 0;
  let estimatedQuotaMb = 0;
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      estimatedUsageMb = Math.round(((est.usage ?? 0) / (1024 * 1024)) * 10) / 10;
      estimatedQuotaMb = Math.round((est.quota ?? 0) / (1024 * 1024));
    } catch {
      // ignore storage estimate errors
    }
  }

  return { thumbCount, hdCount, estimatedUsageMb, estimatedQuotaMb };
}

/**
 * Downloads all lightweight thumbnails & LQIP previews listed in `/content-thumbs/offline-manifest.json`
 * into `card-wars-thumbs-v1` in batches of 8 for full offline catalog & tabletop readiness.
 */
export async function downloadOfflinePack(
  onProgress?: (progress: OfflinePackProgress) => void,
  signal?: AbortSignal,
): Promise<OfflinePackProgress> {
  if (typeof caches === 'undefined') {
    return { done: 0, total: 0, cachedAlready: 0 };
  }

  const res = await fetch('/content-thumbs/offline-manifest.json', { signal });
  if (!res.ok) {
    throw new Error(`Не удалось загрузить манифест миниатюр (${res.status})`);
  }

  const manifest = (await res.json()) as OfflineManifest;
  const urls = [...(manifest.lqips ?? []), ...(manifest.thumbs ?? [])];
  const total = urls.length;
  const cache = await caches.open(THUMBS_CACHE_NAME);

  let done = 0;
  let cachedAlready = 0;
  const BATCH_SIZE = 8;

  for (let i = 0; i < total; i += BATCH_SIZE) {
    if (signal?.aborted) break;
    const batch = urls.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (url) => {
        if (signal?.aborted) return;
        const existing = await cache.match(url);
        if (existing) {
          cachedAlready += 1;
          done += 1;
          return;
        }
        try {
          const resp = await fetch(url, { signal });
          const ct = resp.headers.get('content-type') || '';
          if (resp.ok && !ct.includes('text/html')) {
            await cache.put(url, resp);
          }
        } catch {
          // tolerate single-file transient failures during offline pack sync
        } finally {
          done += 1;
        }
      }),
    );
    onProgress?.({ done, total, cachedAlready });
  }

  return { done, total, cachedAlready };
}

export async function clearOfflineArtCache(): Promise<void> {
  clearImageCache();
  if (typeof caches === 'undefined') return;
  await Promise.all([
    caches.delete(THUMBS_CACHE_NAME),
    caches.delete(CONTENT_CACHE_NAME),
  ]);
}
