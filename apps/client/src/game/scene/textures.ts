import * as THREE from 'three';
import { catalog as contentCatalog, cards as catalog } from '@card-wars/content';
import type { CardData, LandType } from '@card-wars/content';
import type { HandCardEffectKind } from '@card-wars/protocol';
import { HAND_EFFECT_PALETTE } from '../handEffects';
import { resolveLandImageUrl } from '../../decks/landImages';

// Лицо карты — полный скан из content/cards/images (docs/UI-3D.md «Состав сцена»):
// синхронно отдаём canvas-заглушку из данных карты, скан догружается асинхронно
// и перерисовывается поверх. Все текстуры кэшируются; одна текстура на cardId
// обслуживает все копии в игре.

const cardCache = new Map<string, THREE.CanvasTexture>();
const tokenCache = new Map<string, THREE.CanvasTexture>();
const spriteCache = new Map<string, THREE.CanvasTexture>();
const heroCache = new Map<string, THREE.CanvasTexture>();

// Статус загрузки скана на cardId; завершение — сигнал подписчикам (invalidate).
const scanStatus = new Map<string, 'loading' | 'done'>();
const scanListeners = new Set<() => void>();
const extraDisposers = new Set<() => void>();
let cacheGeneration = 0;

/** Подписка на завершение загрузок сканов — сцена перерисовывает кадр (frameloop="demand"). */
export function subscribeImageLoads(cb: () => void): () => void {
  scanListeners.add(cb);
  return () => {
    scanListeners.delete(cb);
  };
}

/** Регистрация внешнего очистителя кэша текстур (например, liveStatsCache и shieldBadgeCache). */
export function registerTextureDisposer(disposer: () => void): void {
  extraDisposers.add(disposer);
}

/** Выгрузка всех закэшированных текстур из VRAM (docs/UI-3D.md, threejs-textures). */
export function disposeAllTextures(): void {
  cacheGeneration += 1;
  for (const tex of cardCache.values()) tex.dispose();
  cardCache.clear();
  for (const tex of tokenCache.values()) tex.dispose();
  tokenCache.clear();
  for (const tex of spriteCache.values()) tex.dispose();
  spriteCache.clear();
  for (const tex of heroCache.values()) tex.dispose();
  heroCache.clear();
  for (const dispose of extraDisposers) dispose();
  scanStatus.clear();
}

function notifyScanLoaded(): void {
  for (const listener of scanListeners) listener();
}

/** Догрузка полного скана поверх заглушки; картинка уже раздаётся по /content/... */
function requestScan(cardId: string, card: CardData | undefined, canvas: HTMLCanvasElement, texture: THREE.CanvasTexture): void {
  const url = card?.image;
  if (!url || scanStatus.has(cardId)) return;
  scanStatus.set(cardId, 'loading');
  const gen = cacheGeneration;
  const img = new Image();
  img.onload = () => {
    if (gen !== cacheGeneration) return;
    scanStatus.set(cardId, 'done');
    const W = canvas.width;
    const H = canvas.height;
    const ctx = canvas.getContext('2d')!;
    ctx.save();
    roundRect(ctx, 6, 6, W - 12, H - 12, 30);
    ctx.clip();
    // cover: скан 63:89 ≈ канвас, обрезаем минимально
    const scale = Math.max(W / img.width, H / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
    ctx.restore();
    texture.needsUpdate = true;
    notifyScanLoaded();
  };
  img.onerror = () => {
    if (gen !== cacheGeneration) return;
    // остаётся заглушка — она уже нарисована
    scanStatus.delete(cardId);
    notifyScanLoaded();
  };
  img.src = url;
}

export const LAND_COLORS: Record<LandType, { bg: string; deep: string; label: string }> = {
  corn: { bg: '#d9a441', deep: '#8a5f1e', label: 'Кукуруза' },
  blue: { bg: '#4f86d4', deep: '#2a4f86', label: 'Море' },
  good: { bg: '#e58fb1', deep: '#a3536f', label: 'Добро' },
  ice: { bg: '#9fd8e8', deep: '#4f97ad', label: 'Лёд' },
  sand: { bg: '#d8c08a', deep: '#96803f', label: 'Пески' },
  swamp: { bg: '#6f8f5a', deep: '#3f5a32', label: 'Болото' },
  rainbow: { bg: '#b48ae0', deep: '#6f4fa0', label: 'Радуга' },
  lava: { bg: '#e05a36', deep: '#8a2410', label: 'Лава' },
};

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number, maxLines: number, lineH: number): void {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const probe = line ? `${line} ${word}` : word;
    if (ctx.measureText(probe).width > maxW && line) {
      lines.push(line);
      line = word;
      if (lines.length >= maxLines) break;
    } else {
      line = probe;
    }
  }
  if (lines.length < maxLines && line) lines.push(line);
  if (lines.length === maxLines) {
    let last = lines[maxLines - 1]!;
    while (ctx.measureText(`${last}…`).width > maxW && last.length > 1) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last}…`;
  }
  lines.forEach((l, i) => ctx.fillText(l, x, y + i * lineH));
}

/** Card front: 512×722 canvas (63×89 proportion); после загрузки — полный скан карты. */
export function cardTexture(cardId: string): THREE.CanvasTexture {
  const cached = cardCache.get(cardId);
  if (cached) return cached;
  const card: CardData | undefined = catalog.find((c) => c.id === cardId);
  const W = 512;
  const H = 722;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const theme = LAND_COLORS[card?.landType ?? 'rainbow'];

  ctx.clearRect(0, 0, W, H);
  roundRect(ctx, 6, 6, W - 12, H - 12, 30);
  ctx.save();
  ctx.clip();

  // background
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, theme.bg);
  grad.addColorStop(1, theme.deep);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // cost
  ctx.fillStyle = '#1c2430';
  ctx.beginPath();
  ctx.arc(64, 66, 42, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 52px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(card?.cost ?? 0), 64, 70);

  // name
  ctx.font = 'bold 34px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#12161d';
  const name = card?.name ?? cardId;
  ctx.fillText(name.length > 18 ? `${name.slice(0, 17)}…` : name, W / 2 + 20, 66, W - 150);

  // art area
  ctx.fillStyle = 'rgba(255,255,255,0.22)';
  roundRect(ctx, 40, 120, W - 80, 320, 22);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font = 'bold 150px sans-serif';
  ctx.fillText(name.slice(0, 1).toUpperCase(), W / 2, 280);
  ctx.font = '28px sans-serif';
  ctx.fillStyle = 'rgba(18,22,29,0.75)';
  const typeLabel = card?.type === 'creature' ? 'Существо' : card?.type === 'building' ? 'Строение' : card?.type === 'spell' ? 'Заклинание' : 'Парная';
  ctx.fillText(typeLabel, W / 2, 408);

  // description
  ctx.fillStyle = '#f4f6f8';
  ctx.font = '26px sans-serif';
  ctx.textAlign = 'left';
  wrapText(ctx, card?.description ?? '', 42, 490, W - 84, 5, 34);

  // attack / defense
  if (card?.type === 'creature') {
    const stat = (x: number, value: number, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, H - 64, 46, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 52px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(value), x, H - 60);
    };
    stat(74, card.attack ?? 0, '#b3402f');
    stat(W - 74, card.defense ?? 0, '#2f6fb3');
  }
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  cardCache.set(cardId, texture);
  requestScan(cardId, card, canvas, texture);
  return texture;
}

/** Портрет героя — скан из content/heroes/images (docs/UI-3D.md «Состав сцена»). */
export function heroTexture(heroId: string): THREE.CanvasTexture {
  const cached = heroCache.get(heroId);
  if (cached) return cached;
  const hero = contentCatalog.getHero(heroId);
  const W = 256;
  const H = 320;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#33415a');
  grad.addColorStop(1, '#1c2430');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  heroCache.set(heroId, texture);
  const url = hero?.image;
  if (url) {
    const gen = cacheGeneration;
    const img = new Image();
    img.onload = () => {
      if (gen !== cacheGeneration) return;
      const scale = Math.max(W / img.width, H / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      ctx.save();
      roundRect(ctx, 0, 0, W, H, 16);
      ctx.clip();
      ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
      ctx.restore();
      texture.needsUpdate = true;
      notifyScanLoaded();
    };
    img.src = url;
  }
  return texture;
}

/** Card back (рубашка) for face-down cards and deck piles. */
export function cardBackTexture(): THREE.CanvasTexture {
  const key = '__back__';
  const cached = cardCache.get(key);
  if (cached) return cached;
  const W = 512;
  const H = 722;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  roundRect(ctx, 6, 6, W - 12, H - 12, 30);
  ctx.save();
  ctx.clip();
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, '#27384f');
  grad.addColorStop(1, '#141d2b');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(140,180,230,0.35)';
  ctx.lineWidth = 6;
  for (let i = -H; i < W + H; i += 46) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + H, H);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(220,235,255,0.9)';
  ctx.font = 'bold 120px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('CW', W / 2, H / 2);
  ctx.restore();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  cardCache.set(key, texture);

  // Load real card back artwork from content/other/card-back-6cefc0e.webp
  if (typeof Image !== 'undefined') {
    const gen = cacheGeneration;
    const img = new Image();
    img.onload = () => {
      if (gen !== cacheGeneration) return;
      ctx.clearRect(0, 0, W, H);
      ctx.save();
      roundRect(ctx, 6, 6, W - 12, H - 12, 30);
      ctx.clip();
      ctx.drawImage(img, 0, 0, W, H);
      ctx.restore();
      texture.needsUpdate = true;
      notifyScanLoaded();
    };
    img.src = '/content/other/card-back-6cefc0e.webp';
  }

  return texture;
}

/** Damage token faces: «1» and «3» (docs/UI-3D.md «Жетоны»). */
export function tokenTexture(face: 1 | 3): THREE.CanvasTexture {
  const key = `token-${face}`;
  const cached = tokenCache.get(key);
  if (cached) return cached;
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);
  ctx.beginPath();
  ctx.arc(S / 2, S / 2, S / 2 - 4, 0, Math.PI * 2);
  ctx.fillStyle = face === 1 ? '#c94b3a' : '#8f2f56';
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#f3d9d2';
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 64px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(face), S / 2, S / 2 + 4);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  tokenCache.set(key, texture);
  return texture;
}

/** Burn token disc texture (creature / hero burn stacks). */
export function burnTokenTexture(count: number = 1): THREE.CanvasTexture {
  const key = `burn-${count}`;
  const cached = tokenCache.get(key);
  if (cached) return cached;
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);
  const grad = ctx.createRadialGradient(S / 2, S / 2 - 8, 8, S / 2, S / 2, S / 2 - 4);
  grad.addColorStop(0, '#fde047');
  grad.addColorStop(0.55, '#f97316');
  grad.addColorStop(1, '#b91c1c');
  ctx.beginPath();
  ctx.arc(S / 2, S / 2, S / 2 - 4, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#ffedd5';
  ctx.stroke();

  // Stylized flame silhouette
  ctx.fillStyle = '#fff7ed';
  ctx.beginPath();
  ctx.moveTo(S / 2, 22);
  ctx.bezierCurveTo(S / 2 + 24, 46, S / 2 + 26, 78, S / 2, 98);
  ctx.bezierCurveTo(S / 2 - 26, 78, S / 2 - 24, 46, S / 2, 22);
  ctx.fill();

  if (count > 1) {
    ctx.fillStyle = '#7c2d12';
    ctx.font = '900 42px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(count), S / 2, S / 2 + 12);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  tokenCache.set(key, texture);
  return texture;
}

/** Attack / Defense bonus modifier token disc texture. */
export function modifierTokenTexture(kind: 'attack_token' | 'defense_token', amount: number): THREE.CanvasTexture {
  const key = `mod-${kind}-${amount}`;
  const cached = tokenCache.get(key);
  if (cached) return cached;
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const isAtk = kind === 'attack_token';
  ctx.clearRect(0, 0, S, S);
  ctx.beginPath();
  ctx.arc(S / 2, S / 2, S / 2 - 4, 0, Math.PI * 2);
  ctx.fillStyle = isAtk ? '#991b1b' : '#115e59';
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = isAtk ? '#fbbf24' : '#5eead4';
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 34px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(isAtk ? '⚔' : '♥', S / 2, 40);
  ctx.font = '900 40px system-ui, sans-serif';
  ctx.fillStyle = isAtk ? '#fde68a' : '#ccfbf1';
  ctx.fillText(amount >= 0 ? `+${amount}` : String(amount), S / 2, 82);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  tokenCache.set(key, texture);
  return texture;
}

/** Floating caption sprite for interactive discard prompts (e.g. Possum). */
export function discardTooltipTexture(text: string): THREE.CanvasTexture {
  const key = `discard-tip-${text}`;
  const cached = spriteCache.get(key);
  if (cached) return cached;
  const W = 512;
  const H = 136;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  roundRect(ctx, 6, 6, W - 12, H - 12, 20);
  ctx.fillStyle = 'rgba(20, 27, 42, 0.94)';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#facc15';
  ctx.stroke();

  ctx.fillStyle = '#fef08a';
  ctx.font = 'bold 26px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  wrapText(ctx, text, W / 2, 46, W - 44, 2, 36);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  spriteCache.set(key, texture);
  return texture;
}

export function frostTexture(): THREE.CanvasTexture {
  const key = 'frost';
  const cached = tokenCache.get(key);
  if (cached) return cached;
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);
  ctx.beginPath();
  ctx.arc(S / 2, S / 2, S / 2 - 4, 0, Math.PI * 2);
  ctx.fillStyle = '#bfe6f5';
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#5aa7d1';
  ctx.stroke();
  ctx.strokeStyle = '#7fc4e0';
  ctx.lineWidth = 3;
  for (let a = 0; a < 6; a++) {
    const angle = (a / 6) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(S / 2, S / 2);
    ctx.lineTo(S / 2 + Math.cos(angle) * (S / 2 - 10), S / 2 + Math.sin(angle) * (S / 2 - 10));
    ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  tokenCache.set(key, texture);
  return texture;
}

/** Floating text sprite (damage numbers, +N). */
export function textSprite(text: string, color: string): THREE.CanvasTexture {
  const key = `text-${color}-${text}`;
  const cached = spriteCache.get(key);
  if (cached) return cached;
  const W = 256;
  const H = 128;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  ctx.font = 'bold 84px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 12;
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  ctx.strokeText(text, W / 2, H / 2);
  ctx.fillStyle = color;
  ctx.fillText(text, W / 2, H / 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  spriteCache.set(key, texture);
  return texture;
}

/** Comic pop starburst sprite ("POW!", "BAM!", "WHAM!") in Adventure Time style. */
export function comicBurstSprite(word: string, bgColor = '#ffe033', textColor = '#e62429'): THREE.CanvasTexture {
  const key = `burst-${word}-${bgColor}-${textColor}`;
  const cached = spriteCache.get(key);
  if (cached) return cached;
  const W = 256;
  const H = 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);

  // 14-point comic starburst
  const points = 14;
  const cx = W / 2;
  const cy = H / 2;
  const rOuter = 112;
  const rInner = 64;
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const angle = (i * Math.PI) / points;
    const r = i % 2 === 0 ? rOuter : rInner;
    const jitter = ((i * 37) % 15) - 7;
    const x = cx + (r + jitter) * Math.cos(angle);
    const y = cy + (r + jitter) * Math.sin(angle);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();

  ctx.fillStyle = bgColor;
  ctx.fill();
  ctx.lineWidth = 10;
  ctx.strokeStyle = '#1a1005';
  ctx.stroke();

  // Bold comic exclamation text
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.08);
  ctx.font = '900 60px "Impact", "Arial Black", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 14;
  ctx.strokeStyle = '#1a1005';
  ctx.strokeText(word, 0, 0);
  ctx.fillStyle = textColor;
  ctx.fillText(word, 0, 0);
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  spriteCache.set(key, texture);
  return texture;
}

function requestLandScan(
  type: LandType,
  frozen: boolean,
  canvas: HTMLCanvasElement,
  texture: THREE.CanvasTexture,
  artId?: string,
): void {
  const url = resolveLandImageUrl(type, artId, 1);
  if (!url) return;
  const key = `land-scan-${url ?? type}-${frozen ? 1 : 0}`;
  if (scanStatus.has(key)) return;
  scanStatus.set(key, 'loading');
  const gen = cacheGeneration;

  const img = new Image();
  img.onload = () => {
    if (gen !== cacheGeneration) return;
    scanStatus.set(key, 'done');
    const W = canvas.width;
    const H = canvas.height;
    const ctx = canvas.getContext('2d')!;

    ctx.save();
    ctx.clearRect(0, 0, W, H);
    roundRect(ctx, 4, 4, W - 8, H - 8, 18);
    ctx.clip();

    // Cover 133x192 canvas with high-res land scan
    const scale = Math.max(W / img.width, H / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);

    // Subtle center divider dividing creature half (top) and building half (bottom)
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, H / 2);
    ctx.lineTo(W, H / 2);
    ctx.stroke();

    // Front combat line indicator
    ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.fillRect(0, 0, W, 6);

    if (frozen) {
      ctx.fillStyle = 'rgba(160, 220, 245, 0.48)';
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
      ctx.lineWidth = 4;
      for (let i = 0; i < 5; i++) {
        ctx.beginPath();
        ctx.moveTo((i * W) / 5, 0);
        ctx.lineTo((i * W) / 5 + 30, H);
        ctx.stroke();
      }
    }
    ctx.restore();

    texture.needsUpdate = true;
    notifyScanLoaded();
  };
  img.onerror = () => {
    if (gen !== cacheGeneration) return;
    scanStatus.delete(key);
    notifyScanLoaded();
  };
  img.src = url;
}

export function landTexture(
  type: LandType,
  frozen: boolean,
  flipped: boolean,
  artId?: string,
): THREE.CanvasTexture {
  const url = resolveLandImageUrl(type, artId, 1);
  const key = `land-${type}-${url ?? 'default'}-${frozen ? 1 : 0}-${flipped ? 1 : 0}`;
  const cached = tokenCache.get(key);
  if (cached) return cached;
  const W = 266;
  const H = 384; // пропорция тайла 133×192 (docs/UI-3D.md «Размеры»)
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const theme = LAND_COLORS[type];
  roundRect(ctx, 4, 4, W - 8, H - 8, 18);
  ctx.save();
  ctx.clip();
  if (flipped) {
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#3a4250');
    grad.addColorStop(1, '#232933');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.font = 'bold 40px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('?', W / 2, H / 2);
  } else {
    if (type === 'rainbow') {
      const grad = ctx.createLinearGradient(0, 0, W, H);
      grad.addColorStop(0.0, '#e879f9');
      grad.addColorStop(0.18, '#818cf8');
      grad.addColorStop(0.36, '#38bdf8');
      grad.addColorStop(0.54, '#4ade80');
      grad.addColorStop(0.72, '#facc15');
      grad.addColorStop(0.88, '#fb923c');
      grad.addColorStop(1.0, '#f43f5e');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
    } else {
      const grad = ctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, theme.bg);
      grad.addColorStop(1, theme.deep);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
    }
    // Деление пополам: верх (по канвасу) — половина существа у линии боя,
    // низ — половина строения ближе к владельцу; лёгкая разница оттенков.
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.fillRect(0, 0, W, H / 2);
    ctx.strokeStyle = 'rgba(0,0,0,0.28)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(0, H / 2);
    ctx.lineTo(W, H / 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.fillRect(0, 0, W, 6);
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.font = 'bold 30px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(theme.label, W / 2, H - 26);
  }
  if (frozen) {
    ctx.fillStyle = 'rgba(160, 220, 245, 0.45)';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = 4;
    for (let i = 0; i < 5; i++) {
      ctx.beginPath();
      ctx.moveTo((i * W) / 5, 0);
      ctx.lineTo((i * W) / 5 + 30, H);
      ctx.stroke();
    }
  }
  ctx.restore();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  tokenCache.set(key, texture);

  if (!flipped && url) {
    requestLandScan(type, frozen, canvas, texture, artId);
  }

  return texture;
}

/** Rounded border glow texture for hand cards with active play modifiers (disposed in disposeAllTextures). */
export function handEffectFrameTexture(kind: HandCardEffectKind, elevated: boolean): THREE.CanvasTexture {
  const key = `hand-frame-${kind}-${elevated ? 'hi' : 'rest'}`;
  const cached = tokenCache.get(key);
  if (cached) return cached;
  const W = 256;
  const H = 360;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const palette = HAND_EFFECT_PALETTE[kind];

  ctx.clearRect(0, 0, W, H);
  ctx.save();
  roundRect(ctx, 10, 10, W - 20, H - 20, 26);
  ctx.lineWidth = elevated ? 16 : 12;
  ctx.strokeStyle = palette.glow;
  ctx.shadowColor = palette.border;
  ctx.shadowBlur = elevated ? 18 : 12;
  ctx.stroke();

  roundRect(ctx, 14, 14, W - 28, H - 28, 22);
  ctx.shadowBlur = 0;
  ctx.lineWidth = 6;
  ctx.strokeStyle = palette.border;
  ctx.stroke();
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  tokenCache.set(key, texture);
  return texture;
}

/** Compact corner pill texture for modified cost or frozen-bypass badge on 3D hand cards. */
export function handEffectBadgeTexture(text: string, kind: HandCardEffectKind): THREE.CanvasTexture {
  const key = `hand-badge-${kind}-${text}`;
  const cached = tokenCache.get(key);
  if (cached) return cached;
  const wide = text.length > 3;
  const W = wide ? 176 : 120;
  const H = 72;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const palette = HAND_EFFECT_PALETTE[kind];

  ctx.clearRect(0, 0, W, H);
  roundRect(ctx, 4, 4, W - 8, H - 8, 20);
  ctx.fillStyle = palette.badgeBg;
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = palette.badgeStroke;
  ctx.stroke();

  ctx.fillStyle = palette.badgeText;
  ctx.font = `900 ${wide ? 32 : 36}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, W / 2, H / 2 + 2);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  tokenCache.set(key, texture);
  return texture;
}

/** Floating status pill above a hovered zone while dragging Rumble / Frozen-bypass hand cards. */
export function zoneActionBadgeTexture(text: string, kind: HandCardEffectKind): THREE.CanvasTexture {
  const key = `zone-action-badge-${kind}-${text}`;
  const cached = tokenCache.get(key);
  if (cached) return cached;
  const W = 280;
  const H = 76;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const palette = HAND_EFFECT_PALETTE[kind];

  ctx.clearRect(0, 0, W, H);
  roundRect(ctx, 4, 4, W - 8, H - 8, 18);
  ctx.fillStyle = palette.badgeBg;
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = palette.badgeStroke;
  ctx.stroke();

  ctx.fillStyle = palette.badgeText;
  ctx.font = '900 32px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, W / 2, H / 2 + 2);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  tokenCache.set(key, texture);
  return texture;
}
