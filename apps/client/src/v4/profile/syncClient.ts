import { mergeProfiles } from './merge';
import type { ProfileDocument } from './types';

function makeTabClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Unique identifier for this browser tab so echoed updates can be ignored. */
export const TAB_CLIENT_ID = makeTabClientId();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function generateSyncKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/** Public slot identifier derived from syncKey via SHA-256 (server never sees raw syncKey). */
export async function deriveSlotId(syncKey: string): Promise<string> {
  const keyBytes = base64UrlToBytes(syncKey);
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(keyBytes));
  return toHex(new Uint8Array(digest));
}

/** Write token derived from syncKey so third parties cannot overwrite a known slotId. */
export async function deriveWriteToken(syncKey: string): Promise<string> {
  const data = new TextEncoder().encode(`${syncKey}:write`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return toHex(new Uint8Array(digest));
}

async function importAesKey(syncKey: string): Promise<CryptoKey> {
  const raw = base64UrlToBytes(syncKey);
  return crypto.subtle.importKey('raw', new Uint8Array(raw), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptProfileBlob(doc: ProfileDocument, syncKey: string): Promise<string> {
  const key = await importAesKey(syncKey);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const plaintext = new TextEncoder().encode(JSON.stringify(doc));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return `${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(cipher))}`;
}

export async function decryptProfileBlob(blob: string, syncKey: string): Promise<ProfileDocument> {
  const [ivPart, cipherPart] = blob.split('.');
  if (!ivPart || !cipherPart) {
    throw new Error('Повреждён зашифрованный снимок профиля');
  }
  const key = await importAesKey(syncKey);
  const iv = base64UrlToBytes(ivPart);
  const cipher = base64UrlToBytes(cipherPart);
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(iv) }, key, new Uint8Array(cipher));
  return JSON.parse(new TextDecoder().decode(plainBuf)) as ProfileDocument;
}

export async function createPairingCode(syncKey: string): Promise<{ code: string; expiresAt: number }> {
  const res = await fetch('/api/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret: syncKey }),
  });
  const data = (await res.json()) as { ok?: boolean; code?: string; expiresAt?: number; error?: string };
  if (!res.ok || !data.ok || !data.code || !data.expiresAt) {
    throw new Error(data.error ?? 'Не удалось создать код сопряжения');
  }
  return { code: data.code, expiresAt: data.expiresAt };
}

export async function claimPairingCode(rawCode: string): Promise<string> {
  const code = rawCode.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8);
  if (code.length < 6 || code.length > 8) {
    throw new Error('Введите код сопряжения (8 символов)');
  }
  const res = await fetch(`/api/pair/${code}`, { method: 'GET' });
  const data = (await res.json()) as { ok?: boolean; secret?: string; error?: string };
  if (!res.ok || !data.ok || !data.secret) {
    throw new Error(data.error ?? 'Код не найден или истёк');
  }
  return data.secret;
}

/**
 * E2E-encrypted round-trip sync:
 * GET remote ciphertext -> decrypt -> CRDT/LWW merge -> encrypt -> PUT back.
 */
export async function syncProfileWithServer(localDoc: ProfileDocument): Promise<{
  doc: ProfileDocument;
  updatedAt: number;
}> {
  const syncKey = localDoc.syncKey;
  if (!syncKey) {
    throw new Error('Синхронизация не подключена');
  }
  const slotId = await deriveSlotId(syncKey);
  const writeToken = await deriveWriteToken(syncKey);

  let merged = localDoc;
  const getRes = await fetch(`/api/sync/${slotId}`, { method: 'GET' });
  if (!getRes.ok) {
    throw new Error(`Ошибка загрузки профиля (${getRes.status})`);
  }
  const getData = (await getRes.json()) as { ok?: boolean; ciphertext?: string | null };
  if (getData.ciphertext) {
    const remoteDoc = await decryptProfileBlob(getData.ciphertext, syncKey);
    merged = mergeProfiles(localDoc, remoteDoc);
  }

  const ciphertext = await encryptProfileBlob(merged, syncKey);
  const putRes = await fetch(`/api/sync/${slotId}`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      'x-sync-client': TAB_CLIENT_ID,
      'x-sync-write-token': writeToken,
    },
    body: JSON.stringify({ ciphertext }),
  });
  if (!putRes.ok) {
    throw new Error(`Ошибка сохранения профиля (${putRes.status})`);
  }
  const putData = (await putRes.json()) as { ok?: boolean; updatedAt?: number };
  return { doc: merged, updatedAt: putData.updatedAt ?? Date.now() };
}

const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 15000];
const PING_INTERVAL_MS = 30000;

export interface ProfileSyncStreamCallbacks {
  onRemoteProfile: (doc: ProfileDocument, updatedAt: number) => void;
  onConnectionChange?: (connected: boolean) => void;
}

/**
 * Opens a resilient WebSocket subscription to the ProfileSync Durable Object
 * for real-time E2E-encrypted cross-device updates.
 */
export function createProfileSyncStream(
  syncKey: string,
  callbacks: ProfileSyncStreamCallbacks,
): { close: () => void } {
  let closed = false;
  let attempt = 0;
  let socket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;

  const stopPing = () => {
    if (pingTimer !== null) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  };

  const scheduleReconnect = () => {
    if (closed || reconnectTimer !== null) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const delay = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]!;
    attempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
  };

  const connect = async () => {
    if (closed || typeof WebSocket === 'undefined' || typeof location === 'undefined') return;
    let slotId: string;
    try {
      slotId = await deriveSlotId(syncKey);
    } catch {
      return;
    }
    if (closed) return;

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/api/sync/${slotId}`);
    socket = ws;

    ws.addEventListener('open', () => {
      if (closed) {
        ws.close();
        return;
      }
      attempt = 0;
      callbacks.onConnectionChange?.(true);
      stopPing();
      pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send('ping');
          } catch {
            // ignore send failure
          }
        }
      }, PING_INTERVAL_MS);
    });

    ws.addEventListener('message', (event) => {
      if (typeof event.data !== 'string' || event.data === 'pong') return;
      let frame: { t?: string; ciphertext?: string; updatedAt?: number; senderId?: string };
      try {
        frame = JSON.parse(event.data) as typeof frame;
      } catch {
        return;
      }
      if (frame.t !== 'sync_state' && frame.t !== 'sync_updated') return;
      if (!frame.ciphertext) return;
      if (frame.t === 'sync_updated' && frame.senderId === TAB_CLIENT_ID) return;
      void decryptProfileBlob(frame.ciphertext, syncKey)
        .then((remoteDoc) => {
          if (!closed) {
            callbacks.onRemoteProfile(remoteDoc, frame.updatedAt ?? Date.now());
          }
        })
        .catch(() => {
          // ignore undecryptable frames
        });
    });

    ws.addEventListener('close', () => {
      stopPing();
      if (socket === ws) socket = null;
      callbacks.onConnectionChange?.(false);
      scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      try {
        ws.close();
      } catch {
        // ignore close failure
      }
    });
  };

  void connect();

  return {
    close: () => {
      closed = true;
      stopPing();
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (socket) {
        try {
          socket.close();
        } catch {
          // ignore close failure
        }
        socket = null;
      }
    },
  };
}
