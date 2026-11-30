import { Canvas, CanvasRenderingContext2D, createCanvas } from 'canvas';
import { BonusStarId } from '../domain/season-config';
import { mapConcurrent } from './concurrency';
import {
  FONT_FAMILY,
  ResolvedAvatar,
  bonusAccent,
  drawAvatarCircle,
  drawBonusIcon,
  drawCrown,
  drawFirework,
  drawVectorCoin,
  drawVectorStar,
  fitText,
  formatWinnerNames,
  roundRectPath,
  stripEmojis,
} from './podium-primitives';

export type { ResolvedAvatar };

export const PODIUM_WIDTH = 1200;
export const PODIUM_HEIGHT = 800;
export const DEFAULT_AVATAR_BUDGET_MS = 2500;
export const MAX_BONUS_CARDS = 6;
const MAX_BONUS_AVATARS = 3;
const MAX_DRAGON_AVATARS = 4;

export const PODIUM_MEDALS: Record<1 | 2 | 3, string> = { 1: '🥇', 2: '🥈', 3: '🥉' };

export type PodiumMode = 'mario_party' | 'ile_defis';

export interface PodiumEntry {
  discord_id: string;
  etoiles?: number;
  pieces?: number;
  position?: number;
}

export interface PodiumBonusAward {
  id?: BonusStarId;
  name: string;
  desc: string;
  winners: string[];
}

export interface PodiumRenderOptions {
  mode?: PodiumMode;
  maxTours?: number;
  title?: string;
  dragonWinners?: string[];
  /** Maximum time spent waiting for Discord user/avatar fetches before rendering with initials fallback. */
  avatarTimeoutMs?: number;
}

export interface RankedPodiumEntry<T extends PodiumEntry = PodiumEntry> {
  entry: T;
  rank: 1 | 2 | 3;
  tied: boolean;
}

export type AvatarResolver = (discordId: string) => Promise<ResolvedAvatar>;
export type CanvasEncoder = (canvas: Canvas) => Promise<Buffer>;

interface RankPalette {
  fillTop: string;
  fillBottom: string;
  rim: string;
  ring: string;
  badgeBg: string;
  badgeText: string;
  stepHeight: number;
  avatarRadius: number;
}

const RANK_PALETTES: Record<1 | 2 | 3, RankPalette> = {
  1: {
    fillTop: '#EAB308',
    fillBottom: '#92400E',
    rim: '#FEF08A',
    ring: '#FFD700',
    badgeBg: '#FEF08A',
    badgeText: '#451A03',
    stepHeight: 175,
    avatarRadius: 54,
  },
  2: {
    fillTop: '#CBD5E1',
    fillBottom: '#475569',
    rim: '#F8FAFC',
    ring: '#E2E8F0',
    badgeBg: '#F1F5F9',
    badgeText: '#0F172A',
    stepHeight: 135,
    avatarRadius: 48,
  },
  3: {
    fillTop: '#D97706',
    fillBottom: '#78350F',
    rim: '#FDE68A',
    ring: '#F59E0B',
    badgeBg: '#FED7AA',
    badgeText: '#431407',
    stepHeight: 102,
    avatarRadius: 46,
  },
};

function entryPosition(entry: PodiumEntry): number {
  return entry.position ?? 1;
}

function compareEntries(a: PodiumEntry, b: PodiumEntry, mode: PodiumMode): number {
  if (mode === 'ile_defis') return entryPosition(b) - entryPosition(a);
  return (b.etoiles ?? 0) - (a.etoiles ?? 0) || (b.pieces ?? 0) - (a.pieces ?? 0);
}

function sameScore(a: PodiumEntry, b: PodiumEntry, mode: PodiumMode): boolean {
  return compareEntries(a, b, mode) === 0;
}

/**
 * Stable competition ranking (1, 1, 3 or 1, 2, 2 or 1, 1, 1) for up to 3 podium entries.
 * Sorts defensively in descending score order while preserving relative order among ties.
 */
export function computePodiumRanks<T extends PodiumEntry>(
  entries: readonly T[],
  mode: PodiumMode = 'mario_party',
): RankedPodiumEntry<T>[] {
  const top = [...entries].sort((a, b) => compareEntries(a, b, mode)).slice(0, 3);
  const items: { entry: T; rank: 1 | 2 | 3 }[] = [];
  let prevEntry: T | undefined;
  let prevRank: 1 | 2 | 3 = 1;
  for (const [i, entry] of top.entries()) {
    const rank: 1 | 2 | 3 = prevEntry && sameScore(prevEntry, entry, mode) ? prevRank : ((i + 1) as 1 | 2 | 3);
    items.push({ entry, rank });
    prevEntry = entry;
    prevRank = rank;
  }
  return items.map(item => ({
    entry: item.entry,
    rank: item.rank,
    tied: items.filter(other => other.rank === item.rank).length > 1,
  }));
}

async function resolveAvatarsWithBudget(
  ids: readonly string[],
  resolveAvatar: AvatarResolver,
  budgetMs: number,
): Promise<Map<string, ResolvedAvatar>> {
  const assets = new Map<string, ResolvedAvatar>();
  if (ids.length === 0) return assets;
  let timedOut = false;
  const loadAll = mapConcurrent(ids, 4, async id => {
    if (timedOut) return;
    try {
      const resolved = await resolveAvatar(id);
      assets.set(id, resolved);
    } catch (error) {
      console.warn(`[WARN] Résolution avatar podium ignorée pour ${id} :`, error);
    }
  });
  // Suppress late rejection if the timeout wins the race.
  loadAll.catch(() => {});

  if (budgetMs <= 0) {
    await loadAll;
    return assets;
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      loadAll,
      new Promise<void>(resolve => {
        timer = setTimeout(() => {
          timedOut = true;
          console.warn(`[WARN] Budget avatars podium dépassé (${budgetMs}ms), rendu avec les avatars déjà chargés.`);
          resolve();
        }, budgetMs);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  return assets;
}

function drawBackground(ctx: CanvasRenderingContext2D): void {
  const bg = ctx.createLinearGradient(0, 0, 0, PODIUM_HEIGHT);
  bg.addColorStop(0, '#090D24');
  bg.addColorStop(0.52, '#181E4B');
  bg.addColorStop(1, '#0B0F26');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, PODIUM_WIDTH, PODIUM_HEIGHT);

  const glow = ctx.createRadialGradient(600, 340, 30, 600, 340, 480);
  glow.addColorStop(0, 'rgba(250, 204, 21, 0.22)');
  glow.addColorStop(0.5, 'rgba(99, 102, 241, 0.12)');
  glow.addColorStop(1, 'rgba(9, 13, 36, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, PODIUM_WIDTH, PODIUM_HEIGHT);

  let seed = 4219;
  const nextRand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 65; i++) {
    const sx = 24 + nextRand() * (PODIUM_WIDTH - 48);
    const sy = 20 + nextRand() * 520;
    const sr = 0.8 + nextRand() * 2.1;
    ctx.save();
    ctx.globalAlpha = 0.25 + nextRand() * 0.6;
    ctx.fillStyle = i % 5 === 0 ? '#FEF08A' : '#E0E7FF';
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  drawFirework(ctx, 125, 130, 58, '#FACC15');
  drawFirework(ctx, 185, 225, 32, '#38BDF8');
  drawFirework(ctx, 1075, 130, 58, '#F472B6');
  drawFirework(ctx, 1015, 225, 32, '#34D399');

  const confettiColors = ['#FACC15', '#38BDF8', '#F472B6', '#34D399', '#FB923C', '#C084FC'];
  for (let i = 0; i < 36; i++) {
    const side = i % 2 === 0 ? 0 : 1;
    const cx = side === 0 ? 28 + nextRand() * 145 : PODIUM_WIDTH - 173 + nextRand() * 145;
    const cy = 60 + nextRand() * 480;
    const angle = nextRand() * Math.PI;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = confettiColors[i % confettiColors.length] ?? '#FACC15';
    ctx.fillRect(-5, -2.5, 10, 5);
    ctx.restore();
  }

  ctx.save();
  roundRectPath(ctx, 16, 16, PODIUM_WIDTH - 32, PODIUM_HEIGHT - 32, 18);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(250, 204, 21, 0.28)';
  ctx.stroke();
  ctx.restore();
}

function drawHeader(ctx: CanvasRenderingContext2D, title: string): void {
  ctx.save();
  ctx.font = `bold 34px ${FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(250, 204, 21, 0.35)';
  ctx.shadowBlur = 14;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(fitText(ctx, stripEmojis(title), 1040), PODIUM_WIDTH / 2, 56);
  ctx.restore();

  const midY = 90;
  ctx.save();
  const gradL = ctx.createLinearGradient(250, midY, 575, midY);
  gradL.addColorStop(0, 'rgba(250, 204, 21, 0)');
  gradL.addColorStop(1, 'rgba(250, 204, 21, 0.8)');
  ctx.strokeStyle = gradL;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(250, midY);
  ctx.lineTo(575, midY);
  ctx.stroke();

  const gradR = ctx.createLinearGradient(625, midY, 950, midY);
  gradR.addColorStop(0, 'rgba(250, 204, 21, 0.8)');
  gradR.addColorStop(1, 'rgba(250, 204, 21, 0)');
  ctx.strokeStyle = gradR;
  ctx.beginPath();
  ctx.moveTo(625, midY);
  ctx.lineTo(950, midY);
  ctx.stroke();
  ctx.restore();

  drawVectorStar(ctx, 600, midY, 5, 11, 5, '#FACC15', '#92400E', 1.2);
}

function drawPodiumStep(
  ctx: CanvasRenderingContext2D,
  ranked: RankedPodiumEntry,
  asset: ResolvedAvatar,
  cx: number,
  stepWidth: number,
  baseY: number,
  mode: PodiumMode,
  isDragonWinner: boolean,
): void {
  const palette = RANK_PALETTES[ranked.rank];
  const stepTop = baseY - palette.stepHeight;
  const x = cx - stepWidth / 2;

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 20;
  ctx.shadowOffsetY = 6;
  roundRectPath(ctx, x, stepTop, stepWidth, palette.stepHeight, 14);
  const bodyGrad = ctx.createLinearGradient(cx, stepTop, cx, baseY);
  bodyGrad.addColorStop(0, palette.fillTop);
  bodyGrad.addColorStop(1, palette.fillBottom);
  ctx.fillStyle = bodyGrad;
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, x, stepTop, stepWidth, palette.stepHeight, 14);
  ctx.clip();
  ctx.fillStyle = palette.rim;
  ctx.globalAlpha = 0.45;
  ctx.fillRect(x, stepTop, stepWidth, 8);
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, x, stepTop, stepWidth, palette.stepHeight, 14);
  ctx.lineWidth = 2;
  ctx.strokeStyle = palette.rim;
  ctx.stroke();
  ctx.restore();

  const badgeY = stepTop + (ranked.rank === 3 ? 32 : 42);
  if (ranked.tied) {
    const pillW = 148;
    const pillH = 30;
    roundRectPath(ctx, cx - pillW / 2, badgeY - pillH / 2, pillW, pillH, 15);
    ctx.fillStyle = palette.badgeBg;
    ctx.fill();
    ctx.fillStyle = palette.badgeText;
    ctx.font = `bold 15px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`#${ranked.rank} EX-ÆQUO`, cx, badgeY + 1);
  } else {
    const medalR = ranked.rank === 3 ? 17 : 21;
    ctx.beginPath();
    ctx.arc(cx, badgeY, medalR, 0, Math.PI * 2);
    ctx.fillStyle = palette.badgeBg;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = palette.fillBottom;
    ctx.stroke();
    ctx.fillStyle = palette.badgeText;
    ctx.font = `bold ${ranked.rank === 3 ? 18 : 22}px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(ranked.rank), cx, badgeY + 1);
  }

  const scoreY = baseY - (ranked.rank === 3 ? 28 : 42);
  const pillW = stepWidth - 36;
  const pillH = 38;
  roundRectPath(ctx, cx - pillW / 2, scoreY - pillH / 2, pillW, pillH, 19);
  ctx.fillStyle = 'rgba(9, 13, 36, 0.72)';
  ctx.fill();

  if (mode === 'ile_defis') {
    const pos = entryPosition(ranked.entry);
    const label = isDragonWinner ? `Case ${pos}  •  DRAGON` : `Case ${pos}`;
    ctx.fillStyle = isDragonWinner ? '#FDE047' : '#F8FAFC';
    ctx.font = `bold 17px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(fitText(ctx, label, pillW - 20), cx, scoreY + 1);
  } else {
    const starsText = String(ranked.entry.etoiles ?? 0);
    const coinsText = String(ranked.entry.pieces ?? 0);
    ctx.font = `bold 20px ${FONT_FAMILY}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    const starW = ctx.measureText(starsText).width;
    const coinW = ctx.measureText(coinsText).width;
    const totalW = 24 + 6 + starW + 26 + 22 + 6 + coinW;
    let curX = cx - totalW / 2;

    drawVectorStar(ctx, curX + 11, scoreY, 5, 11, 5, '#FACC15', '#78350F', 1.4);
    curX += 24 + 6;
    ctx.fillStyle = '#FEF08A';
    ctx.fillText(starsText, curX, scoreY + 1);
    curX += starW + 26;

    drawVectorCoin(ctx, curX + 10, scoreY, 9.5);
    curX += 22 + 6;
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText(coinsText, curX, scoreY + 1);
  }

  const nameY = stepTop - 22;
  ctx.save();
  ctx.font = `bold ${ranked.rank === 1 ? 23 : 20}px ${FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.75)';
  ctx.shadowBlur = 8;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(fitText(ctx, stripEmojis(asset.username) || 'Joueur', stepWidth + 24), cx, nameY);
  ctx.restore();

  const avatarY = stepTop - 46 - palette.avatarRadius;
  drawAvatarCircle(ctx, asset, cx, avatarY, palette.avatarRadius, palette.ring, ranked.rank === 1 ? 5 : 4);

  if (ranked.rank === 1) {
    drawCrown(ctx, cx, avatarY - palette.avatarRadius - 6, 68, 38);
  }
}

function drawBonusSection(
  ctx: CanvasRenderingContext2D,
  bonusStars: readonly PodiumBonusAward[],
  assets: ReadonlyMap<string, ResolvedAvatar>,
): void {
  const displayed = bonusStars.slice(0, MAX_BONUS_CARDS);
  ctx.save();
  ctx.fillStyle = '#CBD5E1';
  ctx.font = `bold 16px ${FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const heading = bonusStars.length > MAX_BONUS_CARDS
    ? `ÉTOILES BONUS (+${bonusStars.length - MAX_BONUS_CARDS})`
    : 'ÉTOILES BONUS';
  ctx.fillText(heading, PODIUM_WIDTH / 2, 578);
  ctx.restore();

  const areaX = 44;
  const areaY = 598;
  const areaW = PODIUM_WIDTH - 88;
  const areaH = 166;
  const count = displayed.length;
  const cols = count <= 3 ? count : Math.ceil(count / 2);
  const rows = count <= 3 ? 1 : 2;
  const gapX = count === 1 ? 0 : 20;
  const gapY = 12;
  const cardW = count === 1 ? 580 : (areaW - gapX * (cols - 1)) / cols;
  const cardH = (areaH - gapY * (rows - 1)) / rows;
  const compact = rows > 1;

  for (const [i, star] of displayed.entries()) {
    const row = Math.floor(i / cols);
    const col = i % cols;
    const itemsInRow = row === rows - 1 ? count - row * cols : cols;
    const rowWidth = itemsInRow * cardW + (itemsInRow - 1) * gapX;
    const rowStartX = areaX + (areaW - rowWidth) / 2;
    const x = rowStartX + col * (cardW + gapX);
    const y = areaY + row * (cardH + gapY);
    const accent = bonusAccent(star.id);

    ctx.save();
    roundRectPath(ctx, x, y, cardW, cardH, 14);
    ctx.fillStyle = 'rgba(15, 23, 52, 0.84)';
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.stroke();

    roundRectPath(ctx, x, y, cardW, cardH, 14);
    ctx.clip();
    ctx.fillStyle = accent;
    ctx.fillRect(x, y, 6, cardH);
    ctx.restore();

    const iconR = compact ? 18 : 26;
    const iconX = x + 18 + iconR;
    const iconY = y + (compact ? cardH / 2 : 46);
    drawBonusIcon(ctx, iconX, iconY, iconR, star.id);

    const textX = iconX + iconR + 14;
    const textMaxW = Math.max(0, x + cardW - textX - 16);
    const cleanTitle = stripEmojis(star.name) || 'Étoile Bonus';

    ctx.fillStyle = '#F8FAFC';
    ctx.font = `bold ${compact ? 15 : 19}px ${FONT_FAMILY}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(fitText(ctx, cleanTitle, textMaxW), textX, compact ? y + 24 : y + 36);

    if (!compact) {
      ctx.fillStyle = '#94A3B8';
      ctx.font = `13px ${FONT_FAMILY}`;
      ctx.fillText(fitText(ctx, stripEmojis(star.desc), textMaxW), textX, y + 60);
    }

    const winnersY = compact ? y + 54 : y + 114;
    const avatarR = compact ? 13 : 20;
    if (star.winners.length === 0) {
      ctx.fillStyle = '#94A3B8';
      ctx.font = `italic ${compact ? 13 : 16}px ${FONT_FAMILY}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(fitText(ctx, 'Aucun lauréat', textMaxW), textX, winnersY);
    } else {
      const shown = star.winners.slice(0, MAX_BONUS_AVATARS);
      let avX = textX + avatarR;
      for (const winnerId of shown) {
        const asset = assets.get(winnerId) ?? { username: 'Joueur', avatar: null };
        drawAvatarCircle(ctx, asset, avX, winnersY, avatarR, accent, 2.5);
        avX += avatarR * 1.45;
      }
      const shownNames = shown.map(id => stripEmojis(assets.get(id)?.username ?? 'Joueur') || 'Joueur');
      const nameStartX = textX + avatarR + (shown.length - 1) * (avatarR * 1.45) + avatarR + 10;
      const nameMaxW = Math.max(0, x + cardW - nameStartX - 14);
      if (nameMaxW >= 16) {
        ctx.fillStyle = '#FEF08A';
        ctx.font = `bold ${compact ? 14 : 17}px ${FONT_FAMILY}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(formatWinnerNames(ctx, shownNames, nameMaxW, star.winners.length), nameStartX, winnersY);
      }
    }
  }
}

function drawDragonSection(
  ctx: CanvasRenderingContext2D,
  dragonWinners: readonly string[],
  assets: ReadonlyMap<string, ResolvedAvatar>,
): void {
  ctx.save();
  ctx.fillStyle = '#FCA5A5';
  ctx.font = `bold 16px ${FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(dragonWinners.length > 1 ? 'VAINQUEURS DU DRAGON' : 'VAINQUEUR DU DRAGON', PODIUM_WIDTH / 2, 578);
  ctx.restore();

  const cardW = 660;
  const cardH = 140;
  const x = (PODIUM_WIDTH - cardW) / 2;
  const y = 606;

  ctx.save();
  roundRectPath(ctx, x, y, cardW, cardH, 16);
  ctx.fillStyle = 'rgba(69, 10, 10, 0.72)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#F59E0B';
  ctx.stroke();
  ctx.restore();

  drawCrown(ctx, x + 64, y + 86, 52, 32);

  const shown = dragonWinners.slice(0, MAX_DRAGON_AVATARS);
  const avR = 26;
  let avX = x + 136;
  for (const id of shown) {
    const asset = assets.get(id) ?? { username: 'Joueur', avatar: null };
    drawAvatarCircle(ctx, asset, avX, y + cardH / 2, avR, '#FACC15', 3);
    avX += avR * 1.65;
  }
  const shownNames = shown.map(id => stripEmojis(assets.get(id)?.username ?? 'Joueur') || 'Joueur');
  const textX = x + 136 + (shown.length - 1) * (avR * 1.65) + avR + 18;
  const textMaxW = Math.max(0, x + cardW - textX - 24);
  if (textMaxW >= 16) {
    ctx.fillStyle = '#FEF08A';
    ctx.font = `bold 24px ${FONT_FAMILY}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(formatWinnerNames(ctx, shownNames, textMaxW, dragonWinners.length), textX, y + cardH / 2);
  }
}

/**
 * Render the 1200x800 end-of-season podium infographic.
 * Pure of Discord client internals: avatar fetching and JPEG encoding are injected by canvas.ts.
 */
export async function renderPodiumCanvas(
  entries: readonly PodiumEntry[],
  bonusStars: readonly PodiumBonusAward[],
  resolveAvatar: AvatarResolver,
  encode: CanvasEncoder,
  options: PodiumRenderOptions = {},
): Promise<Buffer> {
  const mode: PodiumMode = options.mode ?? 'mario_party';
  const ranked = computePodiumRanks(entries, mode);
  const displayedBonus = bonusStars.slice(0, MAX_BONUS_CARDS);
  const dragonWinners = options.dragonWinners ?? [];
  const dragonSet = new Set(dragonWinners);

  // Only prefetch IDs whose avatar/name can actually appear on the infographic (AUD-PERF-01).
  const idsToLoad = [...new Set([
    ...ranked.map(r => r.entry.discord_id),
    ...displayedBonus.flatMap(b => b.winners.slice(0, MAX_BONUS_AVATARS)),
    ...dragonWinners.slice(0, MAX_DRAGON_AVATARS),
  ])];
  const assets = await resolveAvatarsWithBudget(
    idsToLoad,
    resolveAvatar,
    options.avatarTimeoutMs ?? DEFAULT_AVATAR_BUDGET_MS,
  );

  const canvas = createCanvas(PODIUM_WIDTH, PODIUM_HEIGHT);
  const ctx = canvas.getContext('2d');
  drawBackground(ctx);

  const defaultTitle = mode === 'ile_defis'
    ? "L'ÎLE AUX DÉFIS  •  PODIUM FINAL"
    : options.maxTours
      ? `PODIUM FINAL  •  SAISON ${options.maxTours} TOURS`
      : 'PODIUM FINAL';
  drawHeader(ctx, options.title ?? defaultTitle);

  const hasBonus = displayedBonus.length > 0;
  const hasDragonBanner = !hasBonus && mode === 'ile_defis' && dragonWinners.length > 0;
  const baseY = hasBonus || hasDragonBanner ? 546 : 675;

  if (ranked.length === 0) {
    roundRectPath(ctx, 300, 310, 600, 140, 16);
    ctx.fillStyle = 'rgba(15, 23, 52, 0.8)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.4)';
    ctx.stroke();
    ctx.fillStyle = '#E2E8F0';
    ctx.font = `bold 24px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Aucun joueur classé pour cette saison', PODIUM_WIDTH / 2, 380);
  } else {
    const [first, second, third] = ranked;
    const slots: { item: RankedPodiumEntry; cx: number; width: number }[] = [];
    if (first && second && third) {
      slots.push(
        { item: second, cx: 285, width: 265 },
        { item: third, cx: 915, width: 265 },
        { item: first, cx: 600, width: 275 },
      );
    } else if (first && second) {
      slots.push(
        { item: first, cx: 430, width: 265 },
        { item: second, cx: 770, width: 265 },
      );
    } else if (first) {
      slots.push({ item: first, cx: 600, width: 280 });
    }

    for (const slot of slots) {
      const asset = assets.get(slot.item.entry.discord_id) ?? { username: 'Joueur', avatar: null };
      drawPodiumStep(ctx, slot.item, asset, slot.cx, slot.width, baseY, mode, dragonSet.has(slot.item.entry.discord_id));
    }
  }

  if (hasBonus) {
    drawBonusSection(ctx, bonusStars, assets);
  } else if (hasDragonBanner) {
    drawDragonSection(ctx, dragonWinners, assets);
  }

  return encode(canvas);
}
