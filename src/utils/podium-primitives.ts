import { CanvasRenderingContext2D, Image } from 'canvas';
import { BonusStarId } from '../domain/season-config';

export interface ResolvedAvatar {
  username: string;
  avatar: Image | null;
}

export const FONT_FAMILY = '"DejaVu Sans", Arial, sans-serif';

export const BONUS_ACCENTS: Record<BonusStarId, string> = {
  chance: '#2ECC71',
  malchance: '#A855F7',
  voyageur: '#38BDF8',
  paresseux: '#FB923C',
  genie: '#22D3EE',
  acheteur: '#FACC15',
};

export function bonusAccent(id?: BonusStarId): string {
  return (id && BONUS_ACCENTS[id]) || '#FACC15';
}

/**
 * Remove Unicode emoji sequences (including flags, skin-tone modifiers, keycap marks and ZWJ/VS16)
 * so DejaVu Sans in Docker never renders missing-glyph tofu boxes.
 */
export function stripEmojis(text: string): string {
  return text
    .replace(/\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|\uFE0F|\u200D|\u20E3/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Truncate text by Unicode code points so UTF-16 surrogate pairs are never split in half. */
export function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  const chars = Array.from(text);
  let end = chars.length;
  while (end > 1 && ctx.measureText(chars.slice(0, end).join('') + ellipsis).width > maxWidth) end -= 1;
  return `${chars.slice(0, end).join('').trimEnd()}${ellipsis}`;
}

/** Format 1..N winner names concisely inside `maxWidth` (`A`, `A & B`, `A, B +N` or `A +N`). */
export function formatWinnerNames(
  ctx: CanvasRenderingContext2D,
  names: readonly string[],
  maxWidth: number,
  totalCount = names.length,
): string {
  if (maxWidth <= 0 || totalCount <= 0 || names.length === 0) return '';
  if (totalCount <= 2) return fitText(ctx, names.slice(0, totalCount).join(' & '), maxWidth);
  const twoPlus = `${names.slice(0, 2).join(', ')} +${totalCount - 2}`;
  if (ctx.measureText(twoPlus).width <= maxWidth) return twoPlus;
  const suffix = ` +${totalCount - 1}`;
  const firstBudget = Math.max(0, maxWidth - ctx.measureText(suffix).width);
  if (firstBudget <= 0) return fitText(ctx, `+${totalCount}`, maxWidth);
  const firstFit = fitText(ctx, names[0] ?? 'Joueur', firstBudget);
  return `${firstFit}${suffix}`;
}

export function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function drawVectorStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  spikes: number,
  outer: number,
  inner: number,
  fill: string,
  stroke?: string,
  lineWidth = 2,
): void {
  let rot = (Math.PI / 2) * 3;
  const step = Math.PI / spikes;
  ctx.beginPath();
  ctx.moveTo(cx, cy - outer);
  for (let i = 0; i < spikes; i++) {
    ctx.lineTo(cx + Math.cos(rot) * outer, cy + Math.sin(rot) * outer);
    rot += step;
    ctx.lineTo(cx + Math.cos(rot) * inner, cy + Math.sin(rot) * inner);
    rot += step;
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}

export function drawVectorCoin(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = '#FACC15';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#A16207';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 0.65, 0, Math.PI * 2);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#FEF08A';
  ctx.stroke();
  ctx.restore();
}

export function drawCrown(ctx: CanvasRenderingContext2D, cx: number, bottomY: number, width: number, height: number): void {
  const half = width / 2;
  const topY = bottomY - height;
  ctx.save();
  ctx.shadowColor = 'rgba(255, 215, 0, 0.55)';
  ctx.shadowBlur = 12;
  ctx.beginPath();
  ctx.moveTo(cx - half * 0.82, bottomY);
  ctx.lineTo(cx - half, topY + height * 0.28);
  ctx.lineTo(cx - half * 0.42, topY + height * 0.62);
  ctx.lineTo(cx, topY);
  ctx.lineTo(cx + half * 0.42, topY + height * 0.62);
  ctx.lineTo(cx + half, topY + height * 0.28);
  ctx.lineTo(cx + half * 0.82, bottomY);
  ctx.closePath();

  const grad = ctx.createLinearGradient(cx, topY, cx, bottomY);
  grad.addColorStop(0, '#FEF08A');
  grad.addColorStop(0.55, '#FACC15');
  grad.addColorStop(1, '#CA8A04');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#78350F';
  ctx.stroke();

  ctx.shadowBlur = 0;
  ctx.fillStyle = '#B45309';
  ctx.fillRect(cx - half * 0.78, bottomY - 7, width * 0.78, 5);
  const jewels: [number, number, string][] = [
    [cx - half * 0.48, bottomY - 12, '#38BDF8'],
    [cx, bottomY - 14, '#EF4444'],
    [cx + half * 0.48, bottomY - 12, '#22C55E'],
  ];
  for (const [jx, jy, color] of jewels) {
    ctx.beginPath();
    ctx.arc(jx, jy, 3.6, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#FEF9C3';
    ctx.stroke();
  }
  const tips: [number, number][] = [
    [cx - half, topY + height * 0.28],
    [cx, topY],
    [cx + half, topY + height * 0.28],
  ];
  for (const [tx, ty] of tips) {
    ctx.beginPath();
    ctx.arc(tx, ty, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#FEF9C3';
    ctx.fill();
    ctx.strokeStyle = '#92400E';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.restore();
}

export function drawAvatarCircle(
  ctx: CanvasRenderingContext2D,
  asset: ResolvedAvatar,
  cx: number,
  cy: number,
  radius: number,
  ringColor: string,
  ringWidth = 4,
): void {
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = '#1E293B';
  ctx.fill();
  ctx.restore();

  if (asset.avatar) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(asset.avatar, cx - radius, cy - radius, radius * 2, radius * 2);
    ctx.restore();
  } else {
    const initials = Array.from(stripEmojis(asset.username)).slice(0, 2).join('').toUpperCase() || '?';
    const bgGrad = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
    bgGrad.addColorStop(0, '#334155');
    bgGrad.addColorStop(1, '#1E293B');
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = bgGrad;
    ctx.fill();
    ctx.fillStyle = '#F8FAFC';
    ctx.font = `bold ${Math.max(12, Math.round(radius * 0.72))}px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(initials, cx, cy + 1);
  }

  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.lineWidth = ringWidth;
  ctx.strokeStyle = ringColor;
  ctx.stroke();
}

export function drawFirework(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number, color: string): void {
  ctx.save();
  const rays = 14;
  for (let i = 0; i < rays; i++) {
    const angle = (i / rays) * Math.PI * 2;
    const inner = radius * 0.28;
    const outer = i % 2 === 0 ? radius : radius * 0.68;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(angle) * inner, cy + Math.sin(angle) * inner);
    ctx.lineTo(cx + Math.cos(angle) * outer, cy + Math.sin(angle) * outer);
    ctx.strokeStyle = color;
    ctx.globalAlpha = i % 2 === 0 ? 0.55 : 0.35;
    ctx.lineWidth = i % 2 === 0 ? 2.5 : 1.5;
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx + Math.cos(angle) * (outer + 4), cy + Math.sin(angle) * (outer + 4), i % 2 === 0 ? 2.4 : 1.6, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.75;
    ctx.fill();
  }
  ctx.restore();
}

export function drawBonusIcon(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number, id?: BonusStarId): void {
  const color = bonusAccent(id);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = color;
  ctx.stroke();

  switch (id) {
    case 'chance': {
      const leafR = radius * 0.28;
      const offset = radius * 0.24;
      const leaves: readonly (readonly [number, number])[] = [
        [-offset, -offset],
        [offset, -offset],
        [-offset, offset],
        [offset, offset],
      ];
      ctx.fillStyle = color;
      for (const [dx, dy] of leaves) {
        ctx.beginPath();
        ctx.arc(cx + dx, cy + dy, leafR, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case 'malchance': {
      ctx.beginPath();
      ctx.moveTo(cx + radius * 0.12, cy - radius * 0.56);
      ctx.lineTo(cx - radius * 0.34, cy + radius * 0.04);
      ctx.lineTo(cx + radius * 0.02, cy + radius * 0.04);
      ctx.lineTo(cx - radius * 0.14, cy + radius * 0.58);
      ctx.lineTo(cx + radius * 0.36, cy - radius * 0.06);
      ctx.lineTo(cx, cy - radius * 0.06);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      break;
    }
    case 'voyageur': {
      ctx.strokeStyle = color;
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const shift of [-radius * 0.22, radius * 0.16]) {
        ctx.beginPath();
        ctx.moveTo(cx + shift - radius * 0.18, cy - radius * 0.34);
        ctx.lineTo(cx + shift + radius * 0.18, cy);
        ctx.lineTo(cx + shift - radius * 0.18, cy + radius * 0.34);
        ctx.stroke();
      }
      break;
    }
    case 'paresseux': {
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 0.5, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx, cy - radius * 0.3);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + radius * 0.26, cy + radius * 0.14);
      ctx.stroke();
      break;
    }
    case 'genie': {
      drawVectorStar(ctx, cx, cy, 4, radius * 0.58, radius * 0.22, color);
      break;
    }
    case 'acheteur': {
      ctx.beginPath();
      ctx.moveTo(cx, cy - radius * 0.52);
      ctx.lineTo(cx + radius * 0.48, cy);
      ctx.lineTo(cx, cy + radius * 0.52);
      ctx.lineTo(cx - radius * 0.48, cy);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      break;
    }
    default:
      drawVectorStar(ctx, cx, cy, 5, radius * 0.56, radius * 0.26, color);
      break;
  }
  ctx.restore();
}
