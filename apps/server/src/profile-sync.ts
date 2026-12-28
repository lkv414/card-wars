import { DurableObject } from 'cloudflare:workers';

const MAX_CIPHERTEXT_BYTES = 512_000;
const MAX_PAIR_SECRET_BYTES = 512;
const PAIR_TTL_MS = 300_000; // 5 minutes

function jsonNoStore(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function generateSixDigitCode(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(arr[0]! % 1_000_000).padStart(6, '0');
}

/**
 * Lightweight SQLite-backed Durable Object for zero-registration profile sync & pairing.
 * Stores only E2E-encrypted opaque profile ciphertext (keyed by SHA-256 slotId) and
 * single-use 6-digit pairing codes with a 5-minute TTL.
 */
export class ProfileSync extends DurableObject<Env> {
  private initialized = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  private ensureSchema(): void {
    if (this.initialized) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS sync_blobs (
        slot_id TEXT PRIMARY KEY,
        ciphertext TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pair_codes (
        code TEXT PRIMARY KEY,
        secret TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);
    this.initialized = true;
  }

  private purgeExpired(now: number): void {
    this.ctx.storage.sql.exec('DELETE FROM pair_codes WHERE expires_at <= ?', now);
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    const url = new URL(request.url);
    const now = Date.now();

    if (url.pathname === '/sync') {
      const slotId = url.searchParams.get('slotId') ?? '';
      if (!/^[a-f0-9]{32,64}$/i.test(slotId)) {
        return jsonNoStore({ ok: false, error: 'Некорректный идентификатор слота' }, 400);
      }

      if (request.method === 'GET' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
        const pair = new WebSocketPair();
        const client = pair[0];
        const server = pair[1];
        this.ctx.acceptWebSocket(server, [slotId]);
        const rows = this.ctx.storage.sql
          .exec('SELECT ciphertext, updated_at FROM sync_blobs WHERE slot_id = ?', slotId)
          .toArray();
        const row = rows[0] as { ciphertext?: string; updated_at?: number } | undefined;
        if (row?.ciphertext) {
          try {
            server.send(
              JSON.stringify({
                t: 'sync_state',
                ciphertext: row.ciphertext,
                updatedAt: row.updated_at ?? 0,
              }),
            );
          } catch {
            // ignore closed socket during handshake
          }
        }
        return new Response(null, { status: 101, webSocket: client });
      }

      if (request.method === 'GET') {
        const rows = this.ctx.storage.sql
          .exec('SELECT ciphertext, updated_at FROM sync_blobs WHERE slot_id = ?', slotId)
          .toArray();
        const row = rows[0] as { ciphertext?: string; updated_at?: number } | undefined;
        return jsonNoStore({
          ok: true,
          ciphertext: row?.ciphertext ?? null,
          updatedAt: row?.updated_at ?? 0,
        });
      }

      if (request.method === 'PUT') {
        const rawBody = await request.text();
        if (rawBody.length > MAX_CIPHERTEXT_BYTES + 256) {
          return jsonNoStore({ ok: false, error: 'Снимок профиля слишком большой' }, 413);
        }
        let parsed: { ciphertext?: unknown };
        try {
          parsed = JSON.parse(rawBody) as { ciphertext?: unknown };
        } catch {
          return jsonNoStore({ ok: false, error: 'Некорректный JSON' }, 400);
        }
        if (typeof parsed.ciphertext !== 'string' || parsed.ciphertext.length === 0) {
          return jsonNoStore({ ok: false, error: 'Отсутствует ciphertext' }, 400);
        }
        if (parsed.ciphertext.length > MAX_CIPHERTEXT_BYTES) {
          return jsonNoStore({ ok: false, error: 'Снимок профиля слишком большой' }, 413);
        }
        this.ctx.storage.sql.exec(
          `INSERT INTO sync_blobs (slot_id, ciphertext, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(slot_id) DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`,
          slotId,
          parsed.ciphertext,
          now,
        );
        const senderId = request.headers.get('x-sync-client') ?? '';
        const sockets = typeof this.ctx.getWebSockets === 'function' ? this.ctx.getWebSockets(slotId) : [];
        if (sockets.length > 0) {
          const payload = JSON.stringify({
            t: 'sync_updated',
            ciphertext: parsed.ciphertext,
            updatedAt: now,
            senderId,
          });
          for (const ws of sockets) {
            try {
              ws.send(payload);
            } catch {
              // ignore stale socket send errors
            }
          }
        }
        return jsonNoStore({ ok: true, updatedAt: now });
      }

      return jsonNoStore({ ok: false, error: 'Method not allowed' }, 405);
    }

    if (url.pathname === '/pair') {
      this.purgeExpired(now);

      if (request.method === 'POST') {
        const rawBody = await request.text();
        if (rawBody.length > MAX_PAIR_SECRET_BYTES + 128) {
          return jsonNoStore({ ok: false, error: 'Секрет слишком большой' }, 413);
        }
        let parsed: { secret?: unknown };
        try {
          parsed = JSON.parse(rawBody) as { secret?: unknown };
        } catch {
          return jsonNoStore({ ok: false, error: 'Некорректный JSON' }, 400);
        }
        if (typeof parsed.secret !== 'string' || parsed.secret.length < 16 || parsed.secret.length > MAX_PAIR_SECRET_BYTES) {
          return jsonNoStore({ ok: false, error: 'Некорректный ключ сопряжения' }, 400);
        }

        let code = '';
        for (let attempt = 0; attempt < 10; attempt++) {
          const candidate = generateSixDigitCode();
          const exists = this.ctx.storage.sql
            .exec('SELECT code FROM pair_codes WHERE code = ?', candidate)
            .toArray();
          if (exists.length === 0) {
            code = candidate;
            break;
          }
        }
        if (!code) {
          return jsonNoStore({ ok: false, error: 'Не удалось выделить код, попробуйте снова' }, 503);
        }

        const expiresAt = now + PAIR_TTL_MS;
        this.ctx.storage.sql.exec(
          'INSERT INTO pair_codes (code, secret, expires_at) VALUES (?, ?, ?)',
          code,
          parsed.secret,
          expiresAt,
        );
        return jsonNoStore({ ok: true, code, expiresAt });
      }

      if (request.method === 'GET') {
        const code = url.searchParams.get('code') ?? '';
        if (!/^\d{6}$/.test(code)) {
          return jsonNoStore({ ok: false, error: 'Введите 6-значный код' }, 400);
        }
        const rows = this.ctx.storage.sql
          .exec('SELECT secret, expires_at FROM pair_codes WHERE code = ?', code)
          .toArray();
        const row = rows[0] as { secret?: string; expires_at?: number } | undefined;
        if (!row?.secret || (row.expires_at ?? 0) <= now) {
          return jsonNoStore({ ok: false, error: 'Код не найден или истёк' }, 404);
        }
        // Single-use consumption
        this.ctx.storage.sql.exec('DELETE FROM pair_codes WHERE code = ?', code);
        return jsonNoStore({ ok: true, secret: row.secret });
      }

      return jsonNoStore({ ok: false, error: 'Method not allowed' }, 405);
    }

    return jsonNoStore({ ok: false, error: 'Not found' }, 404);
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (message === 'ping') {
      try {
        ws.send('pong');
      } catch {
        // ignore closed socket
      }
    }
  }

  webSocketClose(ws: WebSocket): void {
    try {
      ws.close();
    } catch {
      // ignore already closed socket
    }
  }

  webSocketError(ws: WebSocket): void {
    try {
      ws.close();
    } catch {
      // ignore already closed socket
    }
  }
}
