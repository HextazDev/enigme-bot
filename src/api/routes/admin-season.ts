import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'discord.js';
import { Plateau } from '../../db/models';
import { SEASON_PRESETS, SEASON_PRESET_LIST, resolveSeasonConfig } from '../../domain/season-config';
import { launchSeason } from '../../game/season-launch';
import { getAllModes, getMode } from '../../gamemodes/registry';
import { AdminActor } from './admin';
import { HttpApiError } from '../http';

function assertMj(actor: AdminActor): void {
  if (actor.role !== 'mj') {
    throw new HttpApiError(403, 'FORBIDDEN', 'Accès réservé au Maître du Jeu.');
  }
}

const IMAGE_CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

/**
 * Max turns of the running season, or `null` when its stored config is unreadable: the model's read hook throws
 * on a corrupted `season_config` (CFG-01), so it is read separately and the lock screen still renders.
 */
async function activeSeasonMaxTours(): Promise<number | null> {
  try {
    return resolveSeasonConfig(await Plateau.findByPk(1, { attributes: ['id', 'season_config'] })).season.maxTours;
  } catch (error) {
    console.warn('[WARN] season_config illisible pour l\'écran « Nouvelle saison » :', error);
    return null;
  }
}

/** Back-office « Nouvelle saison » options: registry modes/maps/variants, real presets and active-season lock. */
export async function handleAdminSeasonOptions(actor: AdminActor) {
  assertMj(actor);
  const plateau = await Plateau.findByPk(1, { attributes: ['id', 'tour', 'enigme_status'] });
  // An ended board must not block the next launch screen, whatever its stored config.
  const season = plateau && plateau.enigme_status !== 'season_ended'
    ? { active: true, tour: plateau.tour, maxTours: await activeSeasonMaxTours() }
    : { active: false, tour: 0, maxTours: 0 };

  return {
    season,
    modes: getAllModes().map(mode => ({
      id: mode.id,
      name: mode.name,
      emoji: mode.emoji,
      description: mode.description,
      hasStars: mode.hasStars,
      variants: Object.values(mode.variants).map(v => ({ id: v.id, name: v.name })),
      maps: Object.values(mode.maps).map(map => ({
        id: map.id,
        name: map.name,
        cases: mode.getBoardCases(map.id).length,
      })),
    })),
    presets: SEASON_PRESET_LIST.map(meta => ({
      id: meta.id,
      name: meta.name,
      emoji: meta.emoji,
      description: meta.description,
      config: SEASON_PRESETS[meta.id],
    })),
  };
}

/** Base map images are immutable files bundled with the registry: cache them once per registered map (bounded). */
const mapImageCache = new Map<string, Promise<Buffer>>();

function readMapImage(key: string, file: string): Promise<Buffer> {
  let cached = mapImageCache.get(key);
  if (!cached) {
    cached = readFile(file);
    mapImageCache.set(key, cached);
    // A failed read must not stay cached forever.
    cached.catch(() => mapImageCache.delete(key));
  }
  return cached;
}

/** Serve the base image of a registered map (lookup by registry ids only: no client-controlled path). */
export async function handleAdminSeasonMapImage(actor: AdminActor, modeId: string, mapId: string) {
  assertMj(actor);
  const mode = getMode(modeId);
  const map = mode && Object.hasOwn(mode.maps, mapId) ? mode.maps[mapId] : undefined;
  if (!map) throw new HttpApiError(404, 'NOT_FOUND', 'Map introuvable.');
  const contentType = IMAGE_CONTENT_TYPES[path.extname(map.imageFile).toLowerCase()];
  if (!contentType) throw new HttpApiError(404, 'NOT_FOUND', 'Aperçu de map indisponible.');
  return { contentType, data: await readMapImage(`${modeId}/${mapId}`, map.imageFile) };
}

const START_KEYS = new Set(['modeId', 'variantId', 'mapId', 'presetId']);

/** Launch a new season from the back-office through the same sequence as Discord `/admin start` (never forced). */
export async function handleAdminSeasonStart(
  actor: AdminActor,
  body: Record<string, unknown>,
  client: Client | null | undefined,
  now: Date,
) {
  assertMj(actor);
  const unknownKeys = Object.keys(body).filter(key => !START_KEYS.has(key));
  const { modeId, variantId, mapId, presetId } = body;
  if (
    unknownKeys.length
    || typeof modeId !== 'string' || typeof variantId !== 'string'
    || typeof mapId !== 'string' || typeof presetId !== 'string'
  ) {
    throw new HttpApiError(400, 'PARAMS', "Paramètres d'initialisation invalides !");
  }
  if (!client) throw new HttpApiError(503, 'BOT_UNAVAILABLE', 'Client Discord indisponible.');
  const launched = await launchSeason(client, { modeId, variantId, mapId, presetId, actorId: actor.discordId }, { awaitAnnounce: false, now });
  return {
    modeId: launched.mode.id,
    variantId: launched.variantId,
    mapId: launched.mapId,
    preset: launched.seasonConfig.preset,
    maxTours: launched.seasonConfig.season.maxTours,
    star: launched.mode.hasStars ? launched.star : null,
  };
}
