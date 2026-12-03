const test = require('node:test');
const assert = require('node:assert/strict');
const { createCanvas, loadImage } = require('canvas');
const { renderRevealGrid, REVEAL_GRID_CELL, REVEAL_GRID_GAP } = require('../src/utils/reveal-grid');

function solidPng(color, width = 64, height = 48) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return canvas.toBuffer('image/png');
}

/** Count pixels in a cell that are close to the given RGB colour. */
function countColor(imageData, rgb, tolerance = 30) {
  let count = 0;
  for (let i = 0; i < imageData.data.length; i += 4) {
    if (
      Math.abs(imageData.data[i] - rgb[0]) <= tolerance
      && Math.abs(imageData.data[i + 1] - rgb[1]) <= tolerance
      && Math.abs(imageData.data[i + 2] - rgb[2]) <= tolerance
    ) count += 1;
  }
  return count;
}

async function cellData(png, index) {
  const img = await loadImage(png);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const col = index % 2;
  const row = Math.floor(index / 2);
  const x = REVEAL_GRID_GAP + col * (REVEAL_GRID_CELL + REVEAL_GRID_GAP);
  const y = REVEAL_GRID_GAP + row * (REVEAL_GRID_CELL + REVEAL_GRID_GAP);
  return ctx.getImageData(x, y, REVEAL_GRID_CELL, REVEAL_GRID_CELL);
}

const RED = [255, 0, 0];
const GREEN = [0, 255, 0];
const BLUE = [0, 0, 255];
const YELLOW = [255, 255, 0];

test('renderRevealGrid: renders a 2x2 PNG grid', async () => {
  const png = await renderRevealGrid([solidPng('#ff0000'), solidPng('#00ff00')], 1);
  assert.equal(png.subarray(1, 4).toString('ascii'), 'PNG');
  const img = await loadImage(png);
  const side = REVEAL_GRID_CELL * 2 + REVEAL_GRID_GAP * 3;
  assert.equal(img.width, side);
  assert.equal(img.height, side);
});

test('renderRevealGrid: masked cells contain zero pixel of the hidden images (no blur)', async () => {
  const images = [solidPng('#ff0000'), solidPng('#00ff00'), solidPng('#0000ff'), solidPng('#ffff00')];
  const png = await renderRevealGrid(images, 1);
  const first = await cellData(png, 0);
  assert.ok(countColor(first, RED) > REVEAL_GRID_CELL * REVEAL_GRID_CELL * 0.9, 'revealed cell shows image 1');
  for (const [index, rgb] of [[1, GREEN], [2, BLUE], [3, YELLOW]]) {
    const cell = await cellData(png, index);
    assert.equal(countColor(cell, rgb), 0, `masked cell ${index + 1} must not leak its image`);
  }
});

test('renderRevealGrid: each extra reveal shows exactly one more image', async () => {
  const images = [solidPng('#ff0000'), solidPng('#00ff00'), solidPng('#0000ff'), solidPng('#ffff00')];
  const png = await renderRevealGrid(images, 3);
  assert.ok(countColor(await cellData(png, 1), GREEN) > 0);
  assert.ok(countColor(await cellData(png, 2), BLUE) > 0);
  assert.equal(countColor(await cellData(png, 3), YELLOW), 0);
  const full = await renderRevealGrid(images, 4);
  assert.ok(countColor(await cellData(full, 3), YELLOW) > 0);
});

test('renderRevealGrid: fewer than 4 images leave inert empty slots; missing images never crash', async () => {
  const png = await renderRevealGrid([solidPng('#ff0000'), null], 2);
  assert.ok(countColor(await cellData(png, 0), RED) > 0);
  assert.equal(countColor(await cellData(png, 1), RED), 0);
  const unreadable = await renderRevealGrid([Buffer.from('not an image'), solidPng('#00ff00')], 2);
  assert.ok(countColor(await cellData(unreadable, 1), GREEN) > 0);
});

test('renderRevealGrid: rejects invalid inputs', async () => {
  await assert.rejects(() => renderRevealGrid([], 1), RangeError);
  await assert.rejects(() => renderRevealGrid([null, null, null, null, null], 1), RangeError);
  await assert.rejects(() => renderRevealGrid([solidPng('#fff')], -1), RangeError);
});
