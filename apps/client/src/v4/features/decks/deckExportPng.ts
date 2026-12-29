import { catalog, heroes, type CardData } from '@card-wars/content';
import type { SavedDeck } from '../../../decks';
import { resolveLandImageUrl } from '../../../decks/landImages';
import { toThumbUrl } from '../../shared/media';
import { compareCatalogCards } from '../deck-editor/deckEditorFiltersLogic';
import { computeDeckSummary } from './deckSummary';

function loadImage(url: string | null | undefined): Promise<HTMLImageElement | null> {
  if (!url || typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function sanitizeFilename(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '')
    .replace(/\s+/g, '-')
    .slice(0, 48);
  return cleaned || 'deck';
}

/**
 * Renders a shareable PNG decklist sheet (hero, 4 lands, summary line, visual
 * cost curve, and grouped card grid with copy badges) using the browser canvas.
 */
export async function exportDeckAsPng(deck: SavedDeck): Promise<void> {
  const counts = new Map<string, number>();
  for (const cid of deck.cards) {
    counts.set(cid, (counts.get(cid) ?? 0) + 1);
  }

  const entries: Array<{ card: CardData; qty: number }> = [];
  for (const [cardId, qty] of counts.entries()) {
    const card = catalog.getCard(cardId);
    if (card) entries.push({ card, qty });
  }
  entries.sort((a, b) => compareCatalogCards(a.card, b.card, 'default'));

  const summary = computeDeckSummary(deck.cards);
  const hero = catalog.getHero(deck.heroId) ?? heroes[0];

  const [heroImg, landImgs, cardImgs] = await Promise.all([
    loadImage(hero?.image ? toThumbUrl(hero.image) : null),
    Promise.all(
      deck.lands.map((lt, idx) => {
        const raw = resolveLandImageUrl(lt, deck.landIds?.[idx]);
        return loadImage(raw ? toThumbUrl(raw) : null);
      }),
    ),
    Promise.all(entries.map(({ card }) => loadImage(card.image ? toThumbUrl(card.image) : null))),
  ]);

  const width = 1200;
  const pad = 36;
  const headerH = 172;
  const cols = 8;
  const gap = 12;
  const innerW = width - pad * 2;
  const tileW = Math.floor((innerW - gap * (cols - 1)) / cols);
  const tileH = Math.round(tileW * (89 / 63));
  const rows = Math.max(1, Math.ceil(entries.length / cols));
  const gridH = rows * tileH + (rows - 1) * gap;
  const footerH = 38;
  const height = pad + headerH + 22 + gridH + footerH + pad;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D недоступен');
  }

  // Background
  ctx.fillStyle = '#1E1C1A';
  ctx.fillRect(0, 0, width, height);

  // Header panel
  drawRoundedRect(ctx, pad, pad, innerW, headerH, 16);
  ctx.fillStyle = '#2B2825';
  ctx.fill();
  ctx.strokeStyle = 'rgba(245, 240, 230, 0.16)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Hero portrait
  const heroX = pad + 22;
  const heroY = pad + 22;
  const heroW = 96;
  const heroH = 128;
  ctx.save();
  drawRoundedRect(ctx, heroX, heroY, heroW, heroH, 10);
  ctx.clip();
  if (heroImg) {
    ctx.drawImage(heroImg, heroX, heroY, heroW, heroH);
  } else {
    ctx.fillStyle = '#3B3632';
    ctx.fillRect(heroX, heroY, heroW, heroH);
  }
  ctx.restore();

  // Deck title & hero name
  const textX = heroX + heroW + 24;
  ctx.fillStyle = '#F5F0E6';
  ctx.font = 'bold 30px sans-serif';
  ctx.fillText((deck.name.trim() || 'Новая колода').slice(0, 34), textX, pad + 56);

  ctx.fillStyle = '#CFC8BC';
  ctx.font = '600 18px sans-serif';
  ctx.fillText(hero?.name ?? deck.heroId, textX, pad + 84);

  // 4 Land tiles
  const landW = 56;
  const landH = 36;
  landImgs.forEach((img, i) => {
    const lx = textX + i * (landW + 8);
    const ly = pad + 96;
    ctx.save();
    drawRoundedRect(ctx, lx, ly, landW, landH, 6);
    ctx.clip();
    if (img) {
      ctx.drawImage(img, lx, ly, landW, landH);
    } else {
      ctx.fillStyle = '#4B453F';
      ctx.fillRect(lx, ly, landW, landH);
    }
    ctx.restore();
    ctx.strokeStyle = 'rgba(245, 240, 230, 0.25)';
    ctx.lineWidth = 1.5;
    drawRoundedRect(ctx, lx, ly, landW, landH, 6);
    ctx.stroke();
  });

  // Summary line
  ctx.fillStyle = '#A69F93';
  ctx.font = '600 14px sans-serif';
  ctx.fillText(summary.line, textX, pad + 154);

  // Right-aligned visual cost curve
  const bars: Array<{ label: string; value: number }> = [
    { label: '0', value: summary.curve.c0 },
    { label: '1', value: summary.curve.c1 },
    { label: '2', value: summary.curve.c2 },
    { label: '3+', value: summary.curve.c3p },
  ];
  const maxBar = Math.max(1, ...bars.map((b) => b.value));
  const chartW = 196;
  const chartX = pad + innerW - chartW - 24;
  const barW = 36;
  const barGap = 14;
  const maxBarH = 82;
  const baseLineY = pad + 132;

  bars.forEach((b, idx) => {
    const bx = chartX + idx * (barW + barGap);
    const bh = Math.max(4, Math.round((b.value / maxBar) * maxBarH));
    drawRoundedRect(ctx, bx, baseLineY - bh, barW, bh, 5);
    ctx.fillStyle = b.value > 0 ? '#B5421A' : '#3B3632';
    ctx.fill();

    ctx.fillStyle = '#F5F0E6';
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(String(b.value), bx + barW / 2, baseLineY - bh - 6);

    ctx.fillStyle = '#A69F93';
    ctx.font = 'bold 12px sans-serif';
    ctx.fillText(b.label, bx + barW / 2, baseLineY + 18);
  });
  ctx.textAlign = 'left';

  // Grouped card grid
  const gridTop = pad + headerH + 22;
  entries.forEach(({ card, qty }, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (tileW + gap);
    const y = gridTop + row * (tileH + gap);
    const img = cardImgs[i];

    ctx.save();
    drawRoundedRect(ctx, x, y, tileW, tileH, 8);
    ctx.clip();
    if (img) {
      ctx.drawImage(img, x, y, tileW, tileH);
    } else {
      ctx.fillStyle = '#2B2825';
      ctx.fillRect(x, y, tileW, tileH);
      ctx.fillStyle = '#F5F0E6';
      ctx.font = 'bold 12px sans-serif';
      ctx.fillText(card.name.slice(0, 14), x + 8, y + tileH / 2);
    }
    ctx.restore();

    drawRoundedRect(ctx, x, y, tileW, tileH, 8);
    ctx.strokeStyle = 'rgba(245, 240, 230, 0.22)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Copy count pill
    const badgeText = `×${qty}`;
    const bw = 38;
    const bh = 24;
    const bx = x + tileW - bw - 6;
    const by = y + tileH - bh - 6;
    drawRoundedRect(ctx, bx, by, bw, bh, 6);
    ctx.fillStyle = 'rgba(20, 18, 16, 0.88)';
    ctx.fill();
    ctx.strokeStyle = '#B5421A';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#FFFDF9';
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(badgeText, bx + bw / 2, by + 17);
    ctx.textAlign = 'left';
  });

  // Footer
  ctx.fillStyle = '#A69F93';
  ctx.font = '600 13px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`Card Wars v4 · ${deck.cards.length} карт`, width / 2, height - pad + 4);

  const fileName = `${sanitizeFilename(deck.name)}.png`;
  const triggerDownload = (href: string, revoke?: boolean) => {
    const a = document.createElement('a');
    a.href = href;
    a.download = fileName;
    a.click();
    if (revoke) {
      setTimeout(() => URL.revokeObjectURL(href), 2000);
    }
  };

  if (typeof canvas.toBlob === 'function') {
    await new Promise<void>((resolve) => {
      canvas.toBlob((blob) => {
        if (blob) {
          triggerDownload(URL.createObjectURL(blob), true);
        } else {
          triggerDownload(canvas.toDataURL('image/png'));
        }
        resolve();
      }, 'image/png');
    });
  } else {
    triggerDownload(canvas.toDataURL('image/png'));
  }
}
