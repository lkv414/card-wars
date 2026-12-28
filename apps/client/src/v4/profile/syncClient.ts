import { mergeProfiles } from './merge';
import type { ProfileDocument } from './types';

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
  const code = rawCode.replace(/\D/g, '').slice(0, 6);
  if (code.length !== 6) {
    throw new Error('Введите 6-значный код сопряжения');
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
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ciphertext }),
  });
  if (!putRes.ok) {
    throw new Error(`Ошибка сохранения профиля (${putRes.status})`);
  }
  const putData = (await putRes.json()) as { ok?: boolean; updatedAt?: number };
  return { doc: merged, updatedAt: putData.updatedAt ?? Date.now() };
}
