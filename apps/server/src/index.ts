import rootPkg from '../../../package.json' with { type: 'json' };
import { CONFIG as config } from '@card-wars/protocol';
import { Room } from './room';
import { ProfileSync } from './profile-sync';

export { Room, ProfileSync };

function withSecurityHeaders(res: Response, extra?: Record<string, string>): Response {
  const headers = new Headers(res.headers);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'no-referrer');
  if (extra) {
    for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  }
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

function isStaticAssetPath(pathname: string): boolean {
  return (
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/content/') ||
    pathname.startsWith('/content-thumbs/') ||
    pathname.startsWith('/icons/')
  );
}

// Worker entrypoint: /health, /version, /ws (Room DO), /ws-sandbox (local-only),
// /api/sync/:slotId (sharded ProfileSync DO), /api/pair* (pairing ProfileSync DO),
// and static client ASSETS with SPA fallback protection.
export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/health') {
        return new Response('ok', {
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
          },
        });
      }

      if (url.pathname === '/version') {
        return Response.json(
          { status: 'ok', service: 'card-wars', version: rootPkg.version },
          {
            headers: {
              'x-content-type-options': 'nosniff',
              'referrer-policy': 'no-referrer',
            },
          },
        );
      }

      if (url.pathname.startsWith('/api/sync/') || url.pathname === '/api/pair' || url.pathname.startsWith('/api/pair/')) {
        if (!isAllowedWsOrigin(request, url)) {
          return new Response(JSON.stringify({ ok: false, error: 'Forbidden origin' }), {
            status: 403,
            headers: {
              'content-type': 'application/json; charset=utf-8',
              'cache-control': 'no-store',
              'x-content-type-options': 'nosniff',
              'referrer-policy': 'no-referrer',
            },
          });
        }
        if (url.pathname.startsWith('/api/sync/')) {
          const slotId = url.pathname.slice('/api/sync/'.length);
          if (!/^[a-f0-9]{32,64}$/i.test(slotId)) {
            return new Response(JSON.stringify({ ok: false, error: 'Bad slotId' }), {
              status: 400,
              headers: {
                'content-type': 'application/json; charset=utf-8',
                'cache-control': 'no-store',
                'x-content-type-options': 'nosniff',
                'referrer-policy': 'no-referrer',
              },
            });
          }
          const syncStub = env.PROFILE_SYNC.getByName(`slot:${slotId.toLowerCase()}`);
          const forwardUrl = new URL(`https://profile-sync/sync?slotId=${encodeURIComponent(slotId.toLowerCase())}`);
          const res = await syncStub.fetch(new Request(forwardUrl, request));
          return res.status === 101 ? res : withSecurityHeaders(res);
        }
        const pairingStub = env.PROFILE_SYNC.getByName('pairing');
        if (url.pathname === '/api/pair' && request.method === 'POST') {
          const forwardUrl = new URL('https://profile-sync/pair');
          return withSecurityHeaders(await pairingStub.fetch(new Request(forwardUrl, request)));
        }
        if (url.pathname.startsWith('/api/pair/') && request.method === 'GET') {
          const code = url.pathname.slice('/api/pair/'.length);
          const forwardUrl = new URL(`https://profile-sync/pair?code=${encodeURIComponent(code)}`);
          return withSecurityHeaders(await pairingStub.fetch(new Request(forwardUrl, { method: 'GET' })));
        }
        return new Response(JSON.stringify({ ok: false, error: 'Method not allowed' }), {
          status: 405,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
          },
        });
      }

      if (url.pathname === '/ws-sandbox') {
        // Strictly local-only endpoint (never exposed on production Workers).
        if (!isLocalHostname(url.hostname)) {
          return new Response('Not found', { status: 404 });
        }
        if (request.headers.get('Upgrade') !== 'websocket') {
          return new Response('Expected WebSocket', { status: 426 });
        }
        if (!isAllowedWsOrigin(request, url)) {
          return new Response('Forbidden origin', { status: 403 });
        }
        const rawSession = url.searchParams.get('session') ?? 'default';
        const session = rawSession.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'default';
        const room = env.ROOM.getByName(`sandbox-${session}`);
        return await room.fetch(request);
      }

      if (url.pathname === '/ws') {
        if (request.headers.get('Upgrade') !== 'websocket') {
          return new Response('Expected WebSocket', { status: 426 });
        }
        if (!isAllowedWsOrigin(request, url)) {
          return new Response('Forbidden origin', { status: 403 });
        }
        const code = sanitizeCode(url.searchParams.get('code'));
        if (!code) {
          return new Response('Bad code', { status: 400 });
        }
        const room = env.ROOM.getByName(code);
        return await room.fetch(request);
      }

      if (env.ASSETS) {
        const res = await env.ASSETS.fetch(request);
        const contentType = res.headers.get('content-type') || '';

        // Prevent SPA HTML fallback from poisoning Service Worker / offline asset caches.
        if (isStaticAssetPath(url.pathname) && contentType.includes('text/html')) {
          return new Response('Asset not found', {
            status: 404,
            headers: {
              'content-type': 'text/plain; charset=utf-8',
              'cache-control': 'no-cache, no-store, must-revalidate',
              'x-content-type-options': 'nosniff',
              'referrer-policy': 'no-referrer',
            },
          });
        }

        // sw.js must never be stored in HTTP cache between deploys.
        if (url.pathname === '/sw.js' && res.status === 200) {
          return withSecurityHeaders(res, { 'cache-control': 'no-cache, no-store, must-revalidate' });
        }

        // HTML documents revalidate with server while remaining cacheable by the Service Worker shell.
        const isHtml = contentType.includes('text/html');
        if ((isHtml || url.pathname === '/' || url.pathname === '/index.html') && res.status === 200) {
          return withSecurityHeaders(res, { 'cache-control': 'no-cache, must-revalidate' });
        }

        if (url.pathname === '/content-thumbs/offline-manifest.json' && res.status === 200) {
          return withSecurityHeaders(res, { 'cache-control': 'no-cache, must-revalidate' });
        }

        if (
          (url.pathname.startsWith('/content/') ||
            url.pathname.startsWith('/content-thumbs/thumb/') ||
            url.pathname.startsWith('/content-thumbs/lqip/')) &&
          res.status === 200
        ) {
          return withSecurityHeaders(res, { 'cache-control': 'public, max-age=31536000, immutable' });
        }

        return withSecurityHeaders(res);
      }

      return new Response('Not found', { status: 404 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ event: 'worker_fetch_error', path: url.pathname, error: message }));
      return Response.json(
        { error: 'Internal server error' },
        {
          status: 500,
          headers: {
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
          },
        },
      );
    }
  },
} satisfies ExportedHandler<Env>;

/** Room code: exactly `lobbyCodeDigits` digits. */
function sanitizeCode(raw: string | null): string | null {
  if (!raw) return null;
  const pattern = new RegExp(`^\\d{${config.lobbyCodeDigits}}$`);
  return pattern.test(raw) ? raw : null;
}

function isLocalHostname(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost';
}

function isAllowedWsOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return true; // Non-browser clients (e.g. Node smoke scripts) omit Origin.
  try {
    const originUrl = new URL(origin);
    if (originUrl.origin === url.origin) return true;
    return isLocalHostname(url.hostname) && isLocalHostname(originUrl.hostname);
  } catch {
    return false;
  }
}
