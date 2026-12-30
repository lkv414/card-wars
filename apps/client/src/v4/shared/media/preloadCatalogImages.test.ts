import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONTENT_CACHE_NAME,
  THUMBS_CACHE_NAME,
  collectCatalogImageUrls,
  countCachedCatalogImages,
  preloadCatalogImages,
} from './preloadCatalogImages';

function makeMockCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const getStore = (name: string) => {
    let s = stores.get(name);
    if (!s) {
      s = new Map();
      stores.set(name, s);
    }
    return s;
  };
  const mock = {
    open: vi.fn(async (name: string) => {
      const s = getStore(name);
      return {
        match: vi.fn(async (url: string) => s.get(url)),
        put: vi.fn(async (url: string, res: Response) => {
          s.set(url, res);
        }),
        keys: vi.fn(async () => [...s.keys()].map((url) => ({ url }))),
      };
    }),
  };
  return { mock, stores };
}

describe('preloadCatalogImages', () => {
  const origCaches = globalThis.caches;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'caches', { value: origCaches, configurable: true, writable: true });
    globalThis.fetch = origFetch;
  });

  it('collects deduplicated full, thumb, and lqip URLs for the whole catalog', () => {
    const urls = collectCatalogImageUrls();
    expect(urls.length).toBeGreaterThan(2000);
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls.some((u) => u.startsWith('/content/cards/'))).toBe(true);
    expect(urls.some((u) => u.startsWith('/content/heroes/'))).toBe(true);
    expect(urls.some((u) => u.startsWith('/content/lands/'))).toBe(true);
    expect(urls.some((u) => u.startsWith('/content-thumbs/thumb/'))).toBe(true);
    expect(urls.some((u) => u.startsWith('/content-thumbs/lqip/'))).toBe(true);
  });

  it('downloads uncached images into SW caches and skips already-cached entries', async () => {
    const { mock, stores } = makeMockCaches();
    Object.defineProperty(globalThis, 'caches', { value: mock, configurable: true, writable: true });
    stores.set(CONTENT_CACHE_NAME, new Map([['/content/cards/already.webp', new Response('ok')]]));

    const fetchMock = vi.fn(async () => new Response('img', { status: 200, headers: { 'content-type': 'image/webp' } }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const urls = [
      '/content/cards/already.webp',
      '/content/cards/new.webp',
      '/content-thumbs/thumb/cards/new.webp',
    ];
    const progress = await preloadCatalogImages(urls, { concurrency: 2 });
    expect(progress).toEqual({ done: 3, total: 3, cached: 1, downloaded: 2, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(stores.get(CONTENT_CACHE_NAME)?.has('/content/cards/new.webp')).toBe(true);
    expect(stores.get(THUMBS_CACHE_NAME)?.has('/content-thumbs/thumb/cards/new.webp')).toBe(true);

    const cachedCount = await countCachedCatalogImages(urls);
    expect(cachedCount).toBe(3);
  });

  it('stops cleanly when aborted', async () => {
    const { mock } = makeMockCaches();
    Object.defineProperty(globalThis, 'caches', { value: mock, configurable: true, writable: true });
    const ac = new AbortController();
    ac.abort();
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const progress = await preloadCatalogImages(['/content/cards/a.webp', '/content/cards/b.webp'], {
      signal: ac.signal,
    });
    expect(progress.done).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
