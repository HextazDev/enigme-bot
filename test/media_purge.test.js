const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Isolated media storage for this suite (read lazily by src/services/media.ts).
const MEDIA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'enigme-media-purge-'));
process.env.DATA_DIR = MEDIA_DATA_DIR;

const test = require('node:test');
const assert = require('node:assert/strict');
const { Enigme, EnigmaMedia, Plateau, sequelize } = require('../src/db/models');
const media = require('../src/services/media');
const { getLockedUser, withGameLock } = require('../src/game/transaction');

const ROOT = path.join(MEDIA_DATA_DIR, 'uploads', 'images');
const DAY = 86_400_000;
const MIN = 60_000;
// Wed 2026-10-07 17:00 Paris
const NOW = new Date('2026-10-07T15:00:00Z');
const ids = Array.from({ length: 9 }, (_, i) => `${String(i + 1).repeat(8)}-${String(i + 1).repeat(4)}-4${String(i + 1).repeat(3)}-8${String(i + 1).repeat(3)}-${String(i + 1).repeat(12)}`);
const [ID_1, ID_2, ID_3, ID_4, ID_5, ID_6, ID_7, ID_8, ID_9] = ids;
const SECRET_BYTES = 'TOP-SECRET-IMAGE-BYTES';

test.after(() => fs.rmSync(MEDIA_DATA_DIR, { recursive: true, force: true }));

async function reset() {
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 5, enigme_status: 'finished' });
  fs.rmSync(path.join(MEDIA_DATA_DIR, 'uploads'), { recursive: true, force: true });
}

function writeFile(name, ageMs) {
  fs.mkdirSync(ROOT, { recursive: true });
  const file = path.join(ROOT, name);
  fs.writeFileSync(file, SECRET_BYTES);
  const at = new Date(NOW.getTime() - ageMs);
  fs.utimesSync(file, at, at);
  return file;
}

/** A registered media: row created `ageMs` before NOW, file on disk with the same age. */
async function registered(id, ageMs, { mime = 'image/png', file = true } = {}) {
  await EnigmaMedia.create({ id, kind: 'image', mime, size: SECRET_BYTES.length, uploaded_by: 'test-mj', created_at: new Date(NOW.getTime() - ageMs) });
  return file ? writeFile(`${id}.${media.mediaExtension(mime)}`, ageMs) : path.join(ROOT, `${id}.${media.mediaExtension(mime)}`);
}

function texte(statut, mediaPayload, extra = {}) {
  return Enigme.create({
    titre: `Énigme ${statut}`,
    type: 'texte',
    payload: { enonce: 'Qui suis-je ?', indices: [null, null, null], autoValidate: false, media: mediaPayload },
    reponse_principale: 'Phare',
    synonymes_acceptes: [],
    statut,
    ...extra,
  });
}

function captureLogs(t) {
  const lines = [];
  for (const level of ['log', 'warn', 'error']) {
    t.mock.method(console, level, (...args) => {
      lines.push({ level, text: args.map(a => (a instanceof Error ? `${a.message}\n${a.stack}` : String(a))).join(' ') });
    });
  }
  return lines;
}

test('MEDIA-08: an orphan file (no enigma_media row) older than the grace period is deleted, a recent one is kept', async t => {
  await reset();
  captureLogs(t);
  const old = writeFile(`${ID_1}.png`, 11 * MIN);
  const recent = writeFile(`${ID_2}.jpg`, 2 * MIN); // rename done, INSERT not yet committed
  const result = await media.purgeOrphanMedia({ now: NOW });
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(recent), true);
  assert.equal(result.orphanFilesDeleted, 1);
  assert.equal(result.rowsDeleted, 0);
});

test('MEDIA-08: stale .<uuid>.tmp files are deleted, in-flight ones are kept', async t => {
  await reset();
  captureLogs(t);
  const stale = writeFile(`.${ID_1}.tmp`, 30 * MIN);
  const inflight = writeFile(`.${ID_2}.tmp`, 1 * MIN);
  const result = await media.purgeOrphanMedia({ now: NOW });
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fs.existsSync(inflight), true);
  assert.equal(result.tempFilesDeleted, 1);
});

test('MEDIA-08: a file whose extension does not match its registered MIME type is an orphan', async t => {
  await reset();
  captureLogs(t);
  const kept = await registered(ID_1, 1 * DAY, { mime: 'image/png' });
  const stray = writeFile(`${ID_1}.jpg`, 1 * DAY);
  await media.purgeOrphanMedia({ now: NOW });
  assert.equal(fs.existsSync(kept), true);
  assert.equal(fs.existsSync(stray), false);
});

test('MEDIA-08: unexpected entries (foreign names, sub-folders, symlinks) are never touched', async t => {
  await reset();
  const logs = captureLogs(t);
  const foreign = writeFile('notes.txt', 30 * DAY);
  const upper = writeFile(`${'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'.toUpperCase()}.png`, 30 * DAY);
  const dir = path.join(ROOT, `${ID_2}.png`);
  fs.mkdirSync(dir);
  const outside = path.join(MEDIA_DATA_DIR, 'outside.png');
  fs.writeFileSync(outside, SECRET_BYTES);
  const link = path.join(ROOT, `${ID_3}.png`);
  fs.symlinkSync(outside, link);
  const result = await media.purgeOrphanMedia({ now: NOW });
  for (const file of [foreign, upper, dir, outside]) assert.equal(fs.existsSync(file), true, file);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.equal(result.ignoredEntries, 4);
  assert.ok(logs.some(l => l.level === 'warn' && l.text.startsWith('[WARN]') && l.text.includes('4')));
});

test('MEDIA-08: a missing uploads directory is a silent no-op', async t => {
  await reset();
  const logs = captureLogs(t);
  const result = await media.purgeOrphanMedia({ now: NOW });
  assert.deepEqual(result, { rowsDeleted: 0, orphanFilesDeleted: 0, tempFilesDeleted: 0, ignoredEntries: 0 });
  assert.equal(logs.filter(l => l.level !== 'log').length, 0);
});

test('MEDIA-08: unreferenced rows older than the retention are deleted with their file, recent drafts are kept', async t => {
  await reset();
  captureLogs(t);
  const expired = await registered(ID_1, 8 * DAY, { mime: 'image/jpeg' });
  const fresh = await registered(ID_2, 6 * DAY);
  const result = await media.purgeOrphanMedia({ now: NOW });
  assert.equal(result.rowsDeleted, 1);
  assert.equal(await EnigmaMedia.findByPk(ID_1), null);
  assert.equal(fs.existsSync(expired), false);
  assert.ok(await EnigmaMedia.findByPk(ID_2));
  assert.equal(fs.existsSync(fresh), true);
});

test('MEDIA-08: the retention is configurable per call', async t => {
  await reset();
  captureLogs(t);
  await registered(ID_1, 3 * DAY);
  assert.equal((await media.purgeOrphanMedia({ now: NOW })).rowsDeleted, 0);
  assert.equal((await media.purgeOrphanMedia({ now: NOW, retentionDays: 2 })).rowsDeleted, 1);
});

test('MEDIA-08: media referenced by an enigma are never purged, whatever its status (terminee included)', async t => {
  await reset();
  captureLogs(t);
  const files = [];
  for (const id of ids) files.push(await registered(id, 400 * DAY));
  await texte('brouillon', { layout: 'image', imageId: ID_1 });
  await texte('en_stock', { layout: 'silhouette', silhouetteId: ID_2, originalId: ID_3, revealOriginalAtClose: true });
  await texte('planifiee', { layout: 'quatre', imageIds: [ID_4, ID_5], progressive: true }, { date_programmee: '2026-10-08' });
  await texte('active', { layout: 'image', imageId: ID_6 });
  await texte('terminee', { layout: 'image', imageId: ID_7 });
  const result = await media.purgeOrphanMedia({ now: NOW });
  assert.equal(result.rowsDeleted, 2);
  for (const id of [ID_1, ID_2, ID_3, ID_4, ID_5, ID_6, ID_7]) assert.ok(await EnigmaMedia.findByPk(id), id);
  for (const id of [ID_8, ID_9]) assert.equal(await EnigmaMedia.findByPk(id), null, id);
  for (const [idx, file] of files.entries()) assert.equal(fs.existsSync(file), idx < 7, file);
});

test('MEDIA-08: an enigma whose stored payload no longer validates keeps every UUID it mentions (fail closed)', async t => {
  await reset();
  const logs = captureLogs(t);
  await registered(ID_1, 30 * DAY);
  await registered(ID_2, 30 * DAY);
  await registered(ID_3, 30 * DAY);
  const row = await texte('terminee', { layout: 'image', imageId: ID_1 });
  // Corrupt the stored payload behind the model's back: unknown key + nested id.
  await sequelize.query('UPDATE enigmes SET payload = ? WHERE id = ?', {
    replacements: [JSON.stringify({ enonce: 'x', media: { layout: 'legacy', images: [{ ref: ID_2 }] }, imageId: ID_1 }), row.id],
  });
  // Unknown format type, raw text payload.
  const other = await texte('brouillon', { layout: 'image', imageId: ID_1 });
  await sequelize.query("UPDATE enigmes SET type = 'format_retire', payload = ? WHERE id = ?", {
    replacements: [JSON.stringify({ blob: `image:${ID_3}` }), other.id],
  });
  const result = await media.purgeOrphanMedia({ now: NOW });
  assert.equal(result.rowsDeleted, 0);
  for (const id of [ID_1, ID_2, ID_3]) assert.ok(await EnigmaMedia.findByPk(id), id);
  assert.ok(logs.some(l => l.level === 'warn' && l.text.startsWith('[WARN]')));
});

test('MEDIA-08: an expired row whose file is already gone is still purged without error', async t => {
  await reset();
  captureLogs(t);
  await registered(ID_1, 10 * DAY, { file: false });
  const result = await media.purgeOrphanMedia({ now: NOW });
  assert.equal(result.rowsDeleted, 1);
  assert.equal(await EnigmaMedia.findByPk(ID_1), null);
});

test('MEDIA-08: the purge runs under the game lock and is re-entrant inside an existing operation', async t => {
  await reset();
  captureLogs(t);
  await registered(ID_1, 10 * DAY);
  const seen = [];
  const original = EnigmaMedia.destroy;
  t.mock.method(EnigmaMedia, 'destroy', async function (...args) {
    seen.push(getLockedUser());
    return original.apply(this, args);
  });
  await media.purgeOrphanMedia({ now: NOW });
  assert.equal(seen.length, 1);
  assert.ok(seen[0]);
  await registered(ID_2, 10 * DAY);
  const nested = await withGameLock('cron:test', () => media.purgeOrphanMedia({ now: NOW }), true);
  assert.equal(nested.rowsDeleted, 1);
  assert.equal(getLockedUser(), null);
});

test('MEDIA-08: logs use [CRON]/[WARN], never contain file contents nor absolute paths', async t => {
  await reset();
  const logs = captureLogs(t);
  await registered(ID_1, 10 * DAY);
  writeFile(`${ID_2}.png`, 1 * DAY);
  writeFile(`.${ID_3}.tmp`, 1 * DAY);
  writeFile('stray.bin', 1 * DAY);
  await media.purgeOrphanMedia({ now: NOW });
  assert.ok(logs.some(l => l.level === 'log' && l.text.startsWith('[CRON]')));
  for (const { level, text } of logs) {
    assert.ok(text.startsWith(level === 'log' ? '[CRON]' : '[WARN]'), text);
    assert.equal(text.includes(SECRET_BYTES), false, text);
    assert.equal(text.includes(MEDIA_DATA_DIR), false, text);
  }
});

test('MEDIA-08: an unreadable file is skipped with a [WARN] and does not abort the rest of the purge', async t => {
  await reset();
  const logs = captureLogs(t);
  const a = writeFile(`${ID_1}.png`, 1 * DAY);
  const b = writeFile(`${ID_2}.png`, 1 * DAY);
  const realRm = fs.promises.rm;
  t.mock.method(fs.promises, 'rm', async (file, options) => {
    if (String(file).endsWith(`${ID_1}.png`)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return realRm(file, options);
  });
  const result = await media.purgeOrphanMedia({ now: NOW });
  assert.equal(fs.existsSync(a), true);
  assert.equal(fs.existsSync(b), false);
  assert.equal(result.orphanFilesDeleted, 1);
  assert.ok(logs.some(l => l.level === 'warn' && l.text.startsWith('[WARN]') && l.text.includes(ID_1)));
});

test('MEDIA-08: the purge measures ages in real time, not on the simulated dev clock (AUD-CLK-01)', async t => {
  await reset();
  captureLogs(t);
  const config = require('../src/config');
  const clock = require('../src/utils/clock');
  t.mock.property(config, 'devMode', true);
  t.after(() => clock.resetDevClock());
  const realNow = Date.now();
  await EnigmaMedia.create({ id: ID_1, kind: 'image', mime: 'image/png', size: 1, uploaded_by: 'test-mj', created_at: new Date(realNow - 1 * DAY) });
  const draftFile = writeFile(`${ID_1}.png`, 0);
  fs.utimesSync(draftFile, new Date(realNow - 1 * DAY), new Date(realNow - 1 * DAY));
  const inflight = path.join(ROOT, `${ID_2}.png`); // renamed, INSERT pending
  fs.writeFileSync(inflight, SECRET_BYTES);
  clock.setDevClock(new Date(realNow + 30 * DAY));
  const result = await media.purgeOrphanMedia();
  assert.equal(result.rowsDeleted, 0);
  assert.ok(await EnigmaMedia.findByPk(ID_1));
  assert.equal(fs.existsSync(draftFile), true);
  assert.equal(fs.existsSync(inflight), true);
  clock.setDevClock(new Date(realNow - 30 * DAY));
  const old = writeFile(`${ID_3}.png`, 0);
  fs.utimesSync(old, new Date(realNow - 1 * DAY), new Date(realNow - 1 * DAY));
  assert.equal((await media.purgeOrphanMedia()).orphanFilesDeleted, 1);
  assert.equal(fs.existsSync(old), false);
});

test('MEDIA-08: a stat error on one entry is a [WARN] and the purge goes on (AUD-CLN-01)', async t => {
  await reset();
  const logs = captureLogs(t);
  writeFile(`${ID_1}.png`, 1 * DAY);
  const b = writeFile(`${ID_2}.png`, 1 * DAY);
  const realLstat = fs.promises.lstat;
  t.mock.method(fs.promises, 'lstat', async (file, ...rest) => {
    if (String(file).endsWith(`${ID_1}.png`)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return realLstat(file, ...rest);
  });
  const result = await media.purgeOrphanMedia({ now: NOW });
  assert.equal(fs.existsSync(b), false);
  assert.equal(result.orphanFilesDeleted, 1);
  assert.ok(logs.some(l => l.level === 'warn' && l.text.startsWith('[WARN]') && l.text.includes(ID_1)));
});

test('MEDIA-08: an unreadable media folder is a [WARN], the row purge already done is kept (AUD-CLN-01)', async t => {
  await reset();
  const logs = captureLogs(t);
  await registered(ID_1, 10 * DAY);
  t.mock.method(fs.promises, 'readdir', async () => {
    throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  });
  const result = await media.purgeOrphanMedia({ now: NOW });
  assert.equal(result.rowsDeleted, 1);
  assert.ok(logs.some(l => l.level === 'warn' && l.text.startsWith('[WARN]')));
});

test('MEDIA-08: a media detached from its enigma is purged at the next run once uploaded more than 7 days ago (retention counts from upload)', async t => {
  await reset();
  captureLogs(t);
  await registered(ID_1, 8 * DAY);
  const enigme = await texte('brouillon', { layout: 'image', imageId: ID_1 });
  assert.equal((await media.purgeOrphanMedia({ now: NOW })).rowsDeleted, 0);
  await enigme.destroy();
  assert.equal((await media.purgeOrphanMedia({ now: NOW })).rowsDeleted, 1);
});

test('MEDIA-08: the [CRON] summary of purged rows never lists more than a bounded number of ids (AUD-CLN-02)', async t => {
  await reset();
  const logs = captureLogs(t);
  for (const id of ids) await registered(id, 10 * DAY);
  await media.purgeOrphanMedia({ now: NOW });
  const line = logs.find(l => l.level === 'log' && l.text.includes('non référencé'));
  assert.ok(line);
  assert.ok(line.text.includes('9 média(s)'));
  assert.equal(ids.filter(id => line.text.includes(id)).length, media.MEDIA_PURGE_LOGGED_IDS);
  assert.ok(line.text.includes('…'));
});
