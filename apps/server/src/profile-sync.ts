import { DurableObject } from 'cloudflare:workers';

const MAX_CIPHERTEXT_BYTES = 512_000;
const MAX_PAIR_SECRET_BYTES = 512;
const PAIR_TTL_MS = 300_000; // 5 minutes
const BLOB_TTL_MS = 180 * 24 * 60 * 60 * 1000; // 180 days
const MAX_PAIR_CODES = 500;
const MAX_SOCKETS_PER_SLOT = 10;
const PAIR_MISS_WINDOW_MS = 60_000;
const PAIR_MISS_LIMIT = 20;
const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function jsonNoStore(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function generatePairingCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += PAIR_ALPHABET[bytes[i]! % PAIR_ALPHABET.length]!;
  }
  return out;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Lightweight SQLite-backed Durable Object for zero-registration profile sync & pairing.
 * - Sync blobs are sharded per slotId (`slot:<slotId>`) and protected by an optional
 *   SHA-256 hashed write token (`X-Sync-Write-Token`).
 * - Pairing lives in a dedicated `'pairing'` instance using 8-char unambiguous Base32 codes
 *   with 5-minute TTL, table cap, failed-lookup rate limit, and scheduled alarm cleanup.
 */
export class ProfileSync extends DurableObject<Env> {
  private initialized = false;
  private pairMissTimestamps: number[] = [];

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    if (typeof this.ctx.setWebSocketAutoResponse === 'function' && typeof WebSocketRequestResponsePair !== 'undefined') {
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    }
  }

  private ensureSchema(): void {
    if (this.initialized) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS sync_blobs (
        slot_id TEXT PRIMARY KEY,
        ciphertext TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        write_token_hash TEXT
      );
      CREATE TABLE IF NOT EXISTS pair_codes (
        code TEXT PRIMARY KEY,
        secret TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);
    try {
      this.ctx.storage.sql.exec('ALTER TABLE sync_blobs ADD COLUMN write_token_hash TEXT');
    } catch {
      // Column already exists on fresh or migrated databases.
    }
    this.initialized = true;
  }

  private purgeExpired(now: number): void {
    this.ctx.storage.sql.exec('DELETE FROM pair_codes WHERE expires_at <= ?', now);
    this.ctx.storage.sql.exec('DELETE FROM sync_blobs WHERE updated_at <= ?', now - BLOB_TTL_MS);
  }

  private allowPairLookup(now: number): boolean {
    const cutoff = now - PAIR_MISS_WINDOW_MS;
    this.pairMissTimestamps = this.pairMissTimestamps.filter((ts) => ts > cutoff);
    return this.pairMissTimestamps.length < PAIR_MISS_LIMIT;
  }

  private recordPairMiss(now: number): void {
    const cutoff = now - PAIR_MISS_WINDOW_MS;
    this.pairMissTimestamps = this.pairMissTimestamps.filter((ts) => ts > cutoff);
    this.pairMissTimestamps.push(now);
  }

  private async scheduleCleanup(atMs: number): Promise<void> {
    if (typeof this.ctx.storage.setAlarm !== 'function') return;
    try {
      const current = typeof this.ctx.storage.getAlarm === 'function' ? await this.ctx.storage.getAlarm() : null;
      if (current === null || atMs < current) {
        await this.ctx.storage.setAlarm(atMs);
      }
    } catch {
      // ignore alarm scheduling errors in unit test mocks
    }
  }

  async alarm(): Promise<void> {
    this.ensureSchema();
    const now = Date.now();
    this.purgeExpired(now);
    const nextRows = this.ctx.storage.sql
      .exec('SELECT MIN(expires_at) AS next_exp FROM pair_codes')
      .toArray();
    const nextExp = (nextRows[0] as { next_exp?: number | null } | undefined)?.next_exp;
    if (typeof nextExp === 'number' && nextExp > now) {
      await this.scheduleCleanup(nextExp);
    }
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
        const existingSockets = typeof this.ctx.getWebSockets === 'function' ? this.ctx.getWebSockets(slotId) : [];
        if (existingSockets.length >= MAX_SOCKETS_PER_SLOT) {
          const toClose = existingSockets.slice(0, existingSockets.length - MAX_SOCKETS_PER_SLOT + 1);
          for (const stale of toClose) {
            try {
              stale.close(1000, 'replaced');
            } catch {
              // ignore already closed socket
            }
          }
        }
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

        const rawWriteToken = request.headers.get('x-sync-write-token')?.trim() ?? '';
        const providedHash = rawWriteToken ? await sha256Hex(rawWriteToken) : null;
        const existingRows = this.ctx.storage.sql
          .exec('SELECT write_token_hash FROM sync_blobs WHERE slot_id = ?', slotId)
          .toArray();
        const existingHash = (existingRows[0] as { write_token_hash?: string | null } | undefined)?.write_token_hash ?? null;
        if (existingHash && existingHash !== providedHash) {
          return jsonNoStore({ ok: false, error: 'Неверный ключ записи профиля' }, 403);
        }
        const nextHash = existingHash ?? providedHash;

        this.ctx.storage.sql.exec(
          `INSERT INTO sync_blobs (slot_id, ciphertext, updated_at, write_token_hash)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(slot_id) DO UPDATE SET
             ciphertext = excluded.ciphertext,
             updated_at = excluded.updated_at,
             write_token_hash = COALESCE(sync_blobs.write_token_hash, excluded.write_token_hash)`,
          slotId,
          parsed.ciphertext,
          now,
          nextHash,
        );
        await this.scheduleCleanup(now + BLOB_TTL_MS);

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

        const countRows = this.ctx.storage.sql
          .exec('SELECT COUNT(*) AS cnt FROM pair_codes')
          .toArray();
        const activeCount = Number((countRows[0] as { cnt?: number } | undefined)?.cnt ?? 0);
        if (activeCount >= MAX_PAIR_CODES) {
          return jsonNoStore({ ok: false, error: 'Слишком много активных кодов, попробуйте позже' }, 429);
        }

        let code = '';
        for (let attempt = 0; attempt < 10; attempt++) {
          const candidate = generatePairingCode();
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
        await this.scheduleCleanup(expiresAt);
        return jsonNoStore({ ok: true, code, expiresAt });
      }

      if (request.method === 'GET') {
        if (!this.allowPairLookup(now)) {
          return jsonNoStore({ ok: false, error: 'Слишком много попыток, подождите минуту' }, 429);
        }
        const code = (url.searchParams.get('code') ?? '').trim().toUpperCase();
        if (!/^[A-Z0-9]{6,8}$/.test(code)) {
          this.recordPairMiss(now);
          return jsonNoStore({ ok: false, error: 'Введите корректный код сопряжения' }, 400);
        }
        const rows = this.ctx.storage.sql
          .exec('SELECT secret, expires_at FROM pair_codes WHERE code = ?', code)
          .toArray();
        const row = rows[0] as { secret?: string; expires_at?: number } | undefined;
        if (!row?.secret || (row.expires_at ?? 0) <= now) {
          this.recordPairMiss(now);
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
