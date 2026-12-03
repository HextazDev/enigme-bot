import { createCanvas, loadImage } from 'canvas';

/** Side of one grid cell and spacing (px). The rendered PNG is 2 cells + 3 gaps wide and high. */
export const REVEAL_GRID_CELL = 480;
export const REVEAL_GRID_GAP = 16;
const GRID_SLOTS = 4;

const BACKGROUND = '#0A0D14';
const MASK = '#1A2130';
const MASK_TEXT = '#8A94A8';
const EMPTY = '#11161F';
const UNAVAILABLE_TEXT = '#5C667A';

type LoadedImage = Awaited<ReturnType<typeof loadImage>>;

async function decode(data: Buffer | null): Promise<LoadedImage | null> {
  if (!data) return null;
  try {
    return await loadImage(data);
  } catch (error) {
    console.warn('[WARN] Image illisible ignorée dans la grille de révélation :', error);
    return null;
  }
}

/**
 * Render the "4 images" 2x2 reveal grid as a PNG.
 * - slots `< revealedCount` show their image (cover-fit, cropped to the cell);
 * - other image slots are a flat mask labelled with the hint that reveals them —
 *   never a blurred copy, so a masked cell holds zero pixel of the hidden image;
 * - slots past the image count (2 or 3 images) stay empty; unreadable images show a placeholder.
 * Rendered on the fly at each publication and never cached under a guessable name.
 */
export async function renderRevealGrid(images: readonly (Buffer | null)[], revealedCount: number): Promise<Buffer> {
  if (images.length < 1 || images.length > GRID_SLOTS) {
    throw new RangeError(`La grille accepte entre 1 et ${GRID_SLOTS} images.`);
  }
  if (!Number.isInteger(revealedCount) || revealedCount < 0) {
    throw new RangeError('Le nombre d’images révélées doit être un entier positif.');
  }
  const side = REVEAL_GRID_CELL * 2 + REVEAL_GRID_GAP * 3;
  const canvas = createCanvas(side, side);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, side, side);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Only decode what is shown: hidden images are never even loaded.
  const shown = await Promise.all(images.map((data, idx) => (idx < revealedCount ? decode(data) : Promise.resolve(null))));

  for (let slot = 0; slot < GRID_SLOTS; slot++) {
    const x = REVEAL_GRID_GAP + (slot % 2) * (REVEAL_GRID_CELL + REVEAL_GRID_GAP);
    const y = REVEAL_GRID_GAP + Math.floor(slot / 2) * (REVEAL_GRID_CELL + REVEAL_GRID_GAP);
    const cx = x + REVEAL_GRID_CELL / 2;
    const cy = y + REVEAL_GRID_CELL / 2;

    if (slot >= images.length) {
      ctx.fillStyle = EMPTY;
      ctx.fillRect(x, y, REVEAL_GRID_CELL, REVEAL_GRID_CELL);
      continue;
    }
    if (slot >= revealedCount) {
      ctx.fillStyle = MASK;
      ctx.fillRect(x, y, REVEAL_GRID_CELL, REVEAL_GRID_CELL);
      ctx.fillStyle = MASK_TEXT;
      ctx.font = 'bold 120px sans-serif';
      ctx.fillText('?', cx, cy - 30);
      ctx.font = 'bold 36px sans-serif';
      ctx.fillText(`Indice ${slot}`, cx, cy + 80);
      continue;
    }
    const image = shown[slot] ?? null;
    if (!image) {
      ctx.fillStyle = EMPTY;
      ctx.fillRect(x, y, REVEAL_GRID_CELL, REVEAL_GRID_CELL);
      ctx.fillStyle = UNAVAILABLE_TEXT;
      ctx.font = 'bold 32px sans-serif';
      ctx.fillText('Image indisponible', cx, cy);
      continue;
    }
    const scale = Math.max(REVEAL_GRID_CELL / image.width, REVEAL_GRID_CELL / image.height);
    const sw = REVEAL_GRID_CELL / scale;
    const sh = REVEAL_GRID_CELL / scale;
    const sx = (image.width - sw) / 2;
    const sy = (image.height - sh) / 2;
    ctx.drawImage(image, sx, sy, sw, sh, x, y, REVEAL_GRID_CELL, REVEAL_GRID_CELL);
  }
  return canvas.toBuffer('image/png');
}
