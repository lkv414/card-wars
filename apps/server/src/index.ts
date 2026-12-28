import rootPkg from '../../../package.json' with { type: 'json' };
import { Room } from './room';
import { ProfileSync } from './profile-sync';
import { config } from './config';

export { Room, ProfileSync };

// Stage-2 Worker: /health, /ws (WebSocket upgrade routed to the Room DO by code),
// everything else is served by the client static assets binding.
export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/health') {
        return new Response('ok', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }

      if (url.pathname === '/version') {
        return Response.json({ status: 'ok', service: 'card-wars', version: rootPkg.version });
      }

      if (url.pathname.startsWith('/api/sync/') || url.pathname === '/api/pair' || url.pathname.startsWith('/api/pair/')) {
        if (!isAllowedWsOrigin(request, url)) {
          return new Response(JSON.stringify({ ok: false, error: 'Forbidden origin' }), {
            status: 403,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          });
        }
        const syncStub = env.PROFILE_SYNC.getByName('global');
        if (url.pathname.startsWith('/api/sync/')) {
          const slotId = url.pathname.slice('/api/sync/'.length);
          if (!/^[a-f0-9]{32,64}$/i.test(slotId)) {
            return new Response(JSON.stringify({ ok: false, error: 'Bad slotId' }), {
              status: 400,
              headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
            });
          }
          const forwardUrl = new URL(`https://profile-sync/sync?slotId=${encodeURIComponent(slotId)}`);
          return await syncStub.fetch(new Request(forwardUrl, request));
        }
        if (url.pathname === '/api/pair' && request.method === 'POST') {
          const forwardUrl = new URL('https://profile-sync/pair');
          return await syncStub.fetch(new Request(forwardUrl, request));
        }
        if (url.pathname.startsWith('/api/pair/') && request.method === 'GET') {
          const code = url.pathname.slice('/api/pair/'.length);
          const forwardUrl = new URL(`https://profile-sync/pair?code=${encodeURIComponent(code)}`);
          return await syncStub.fetch(new Request(forwardUrl, { method: 'GET' }));
        }
        return new Response(JSON.stringify({ ok: false, error: 'Method not allowed' }), {
          status: 405,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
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

        // If an asset was requested but not found (env.ASSETS fell back to index.html),
        // do NOT return text/html or 200 JS (which would poison Service Worker asset caches).
        if (url.pathname.startsWith('/assets/')) {
          const contentType = res.headers.get('content-type') || '';
          if (contentType.includes('text/html')) {
            return new Response('Asset not found', {
              status: 404,
              headers: {
                'content-type': 'text/plain; charset=utf-8',
                'cache-control': 'no-cache, no-store, must-revalidate',
              },
            });
          }
        }

        // Ensure HTML documents and sw.js are never aggressively cached between deploys
        const isHtml = (res.headers.get('content-type') || '').includes('text/html');
        if ((isHtml || url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/sw.js') && res.status === 200) {
          const headers = new Headers(res.headers);
          headers.set('cache-control', 'no-cache, no-store, must-revalidate');
          return new Response(res.body, {
            status: res.status,
            statusText: res.statusText,
            headers,
          });
        }

        if (url.pathname.startsWith('/content/') && res.status === 200) {
          const headers = new Headers(res.headers);
          headers.set('cache-control', 'public, max-age=31536000, immutable');
          return new Response(res.body, {
            status: res.status,
            statusText: res.statusText,
            headers,
          });
        }
        return res;
      }

      return new Response('Not found', { status: 404 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ event: 'worker_fetch_error', path: url.pathname, error: message }));
      return Response.json({ error: 'Internal server error' }, { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;

/** Room code: exactly `lobbyCodeDigits` digits (docs/CONFIG.md). */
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
