import { describe, expect, it, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

import { ProfileSync } from './profile-sync';

function createMockSqlCtx() {
  const blobs = new Map<string, { slot_id: string; ciphertext: string; updated_at: number }>();
  const pairs = new Map<string, { code: string; secret: string; expires_at: number }>();

  const sql = {
    exec(query: string, ...args: unknown[]) {
      const q = query.replace(/\s+/g, ' ').trim();
      if (q.startsWith('CREATE TABLE')) return { toArray: () => [] };
      if (q.startsWith('DELETE FROM pair_codes WHERE expires_at <= ?')) {
        const now = args[0] as number;
        for (const [k, v] of pairs.entries()) {
          if (v.expires_at <= now) pairs.delete(k);
        }
        return { toArray: () => [] };
      }
      if (q.startsWith('DELETE FROM pair_codes WHERE code = ?')) {
        pairs.delete(args[0] as string);
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT ciphertext, updated_at FROM sync_blobs')) {
        const row = blobs.get(args[0] as string);
        return { toArray: () => (row ? [row] : []) };
      }
      if (q.startsWith('INSERT INTO sync_blobs')) {
        const [slot_id, ciphertext, updated_at] = args as [string, string, number];
        blobs.set(slot_id, { slot_id, ciphertext, updated_at });
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT code FROM pair_codes')) {
        const row = pairs.get(args[0] as string);
        return { toArray: () => (row ? [{ code: row.code }] : []) };
      }
      if (q.startsWith('SELECT secret, expires_at FROM pair_codes')) {
        const row = pairs.get(args[0] as string);
        return { toArray: () => (row ? [row] : []) };
      }
      if (q.startsWith('INSERT INTO pair_codes')) {
        const [code, secret, expires_at] = args as [string, string, number];
        pairs.set(code, { code, secret, expires_at });
        return { toArray: () => [] };
      }
      throw new Error(`Unhandled SQL: ${q}`);
    },
  };

  return { storage: { sql } } as unknown as DurableObjectState;
}

describe('ProfileSync DO', () => {
  const slotId = 'a'.repeat(64);

  it('stores and retrieves encrypted profile blobs and rejects oversized payloads', async () => {
    const sync = new ProfileSync(createMockSqlCtx(), {} as Env);

    const emptyRes = await sync.fetch(new Request(`https://example.com/sync?slotId=${slotId}`));
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ ok: true, ciphertext: null, updatedAt: 0 });

    const putRes = await sync.fetch(
      new Request(`https://example.com/sync?slotId=${slotId}`, {
        method: 'PUT',
        body: JSON.stringify({ ciphertext: 'iv.cipher' }),
      }),
    );
    expect(putRes.status).toBe(200);

    const getRes = await sync.fetch(new Request(`https://example.com/sync?slotId=${slotId}`));
    const getBody = (await getRes.json()) as { ok: boolean; ciphertext: string; updatedAt: number };
    expect(getBody.ok).toBe(true);
    expect(getBody.ciphertext).toBe('iv.cipher');
    expect(getBody.updatedAt).toBeGreaterThan(0);

    const hugeRes = await sync.fetch(
      new Request(`https://example.com/sync?slotId=${slotId}`, {
        method: 'PUT',
        body: JSON.stringify({ ciphertext: 'x'.repeat(600_000) }),
      }),
    );
    expect(hugeRes.status).toBe(413);
  });

  it('creates single-use 6-digit pairing codes with TTL expiration', async () => {
    const sync = new ProfileSync(createMockSqlCtx(), {} as Env);

    const createRes = await sync.fetch(
      new Request('https://example.com/pair', {
        method: 'POST',
        body: JSON.stringify({ secret: 'my-256bit-base64url-sync-secret-key' }),
      }),
    );
    const created = (await createRes.json()) as { ok: boolean; code: string; expiresAt: number };
    expect(createRes.status).toBe(200);
    expect(created.code).toMatch(/^\d{6}$/);

    const claimRes = await sync.fetch(new Request(`https://example.com/pair?code=${created.code}`));
    const claimed = (await claimRes.json()) as { ok: boolean; secret: string };
    expect(claimRes.status).toBe(200);
    expect(claimed.secret).toBe('my-256bit-base64url-sync-secret-key');

    // Second claim must fail (single-use)
    const secondRes = await sync.fetch(new Request(`https://example.com/pair?code=${created.code}`));
    expect(secondRes.status).toBe(404);
  });

  it('broadcasts sync_updated to connected WebSockets on PUT /sync', async () => {
    const sent: string[] = [];
    const mockWs = { send: (msg: string) => sent.push(msg) } as unknown as WebSocket;
    const baseCtx = createMockSqlCtx();
    const ctxWithWs = {
      ...baseCtx,
      getWebSockets: (tag?: string) => (tag === slotId ? [mockWs] : []),
    } as unknown as DurableObjectState;

    const sync = new ProfileSync(ctxWithWs, {} as Env);
    const putRes = await sync.fetch(
      new Request(`https://example.com/sync?slotId=${slotId}`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          'x-sync-client': 'tab-pc-1',
        },
        body: JSON.stringify({ ciphertext: 'iv.updated-cipher' }),
      }),
    );

    expect(putRes.status).toBe(200);
    expect(sent).toHaveLength(1);
    const frame = JSON.parse(sent[0]!) as {
      t: string;
      ciphertext: string;
      updatedAt: number;
      senderId: string;
    };
    expect(frame.t).toBe('sync_updated');
    expect(frame.ciphertext).toBe('iv.updated-cipher');
    expect(frame.senderId).toBe('tab-pc-1');
    expect(frame.updatedAt).toBeGreaterThan(0);
  });
});
