import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'discord.js';
import { Plateau } from '../../db/models';
import { GamePlanning, resolvePlanning, seasonLaunchPreview, theoreticalSeasonEnd } from '../../domain/schedule';
import {
  BuiltinSeasonPresetId,
  SEASON_PRESETS,
  SEASON_PRESET_LIST,
  SeasonConfigInput,
  isBuiltinPreset,
  resolveSeasonConfig,
} from '../../domain/season-config';
import { launchSeason } from '../../game/season-launch';
import {
  cancelScheduledSeasonAndAnnounce,
  scheduleSeasonAndAnnounce,
  updateScheduledSeasonAndAnnounce,
} from '../../game/season-schedule';
import { getAllModes, getMode } from '../../gamemodes/registry';
import { countAvailableBankEnigmas } from '../../services/enigma';
import { modeSupportsSaturdayEvents } from '../../services/saturday';
import {
  ScheduledSeasonView,
  SeasonScheduleInput,
  acknowledgeScheduleFailure,
  getScheduledSeason,
  parseScheduleStartsAt,
} from '../../services/season-schedule';
import { parisDateKey } from '../../utils/time';
import { AdminActor, rulesEditorCatalog } from './admin';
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
async function activeSeasonConfig(): Promise<{ maxTours: number; blackMarket: boolean } | null> {
  try {
    const plateau = await Plateau.findByPk(1, { attributes: ['id', 'game_mode', 'season_config'] });
    const seasonConfig = resolveSeasonConfig(plateau);
    return {
      maxTours: seasonConfig.season.maxTours,
      // Same rule as openBlackMarket: the black market day advances a turn only where it can open.
      blackMarket: Boolean(plateau && modeSupportsSaturdayEvents(plateau) && seasonConfig.events.sundayBlackMarket),
    };
  } catch (error) {
    console.warn('[WARN] season_config illisible pour l\'écran « Nouvelle saison » :', error);
    return null;
  }
}

/** Global planning, or `null` when its stored JSON is unreadable (repairable from Config): previews are then skipped. */
async function readPlanning(): Promise<GamePlanning | null> {
  try {
    return resolvePlanning(await Plateau.findByPk(1, { attributes: ['id', 'planning'] }));
  } catch (error) {
    console.warn('[WARN] Planning illisible pour l\'écran « Nouvelle saison » :', error);
    return null;
  }
}

interface SeasonContext {
  active: boolean;
  tour: number;
  maxTours: number | null;
  planning: GamePlanning | null;
  /** Theoretical end of the running season (warning only), `null` when inactive or not computable. */
  currentSeasonEnd: Date | null;
  /**
   * Turns the running season still has to play (`maxTours - tour`), each one possibly consuming a bank enigma before
   * a scheduled season starts. Upper bound (a black market turn consumes none): `0` when inactive or unreadable.
   */
  remainingTours: number;
}

async function readSeasonContext(now: Date): Promise<SeasonContext> {
  const [plateau, planning] = await Promise.all([
    Plateau.findByPk(1, { attributes: ['id', 'tour', 'enigme_status'] }),
    readPlanning(),
  ]);
  // An ended board must not block the next launch screen, whatever its stored config.
  if (!plateau || plateau.enigme_status === 'season_ended') {
    return { active: false, tour: 0, maxTours: 0, planning, currentSeasonEnd: null, remainingTours: 0 };
  }
  const running = await activeSeasonConfig();
  const currentSeasonEnd = running && planning
    ? theoreticalSeasonEnd(now, plateau.tour, running.maxTours, planning, running.blackMarket)
    : null;
  return {
    active: true,
    tour: plateau.tour,
    maxTours: running?.maxTours ?? null,
    planning,
    currentSeasonEnd,
    remainingTours: running ? Math.max(0, running.maxTours - plateau.tour) : 0,
  };
}

/** Back-office view of a schedule (#85): Discord ids of the authors are not needed by the UI. */
function serializeSchedule(view: ScheduledSeasonView, planning: GamePlanning | null) {
  const preview = view.statut === 'programmee' && planning ? seasonLaunchPreview(view.startsAt, planning) : null;
  return {
    id: view.id,
    status: view.statut,
    startsAt: view.startsAt.toISOString(),
    modeId: view.modeId,
    variantId: view.variantId,
    mapId: view.mapId,
    seasonConfig: view.seasonConfig,
    announcedAt: view.announcedAt?.toISOString() ?? null,
    reminderSentAt: view.reminderSentAt?.toISOString() ?? null,
    launchedAt: view.launchedAt?.toISOString() ?? null,
    failureReason: view.failureReason,
    acknowledgedAt: view.acknowledgedAt?.toISOString() ?? null,
    createdAt: view.createdAt.toISOString(),
    /** Optimistic-concurrency token to send back on `PUT`. */
    updatedAt: view.updatedAt.toISOString(),
    preview: preview ? { firstEnigmaAt: preview.firstEnigmaAt.toISOString(), firstEnigmaSameDay: preview.firstEnigmaSameDay } : null,
  };
}

/** Back-office « Nouvelle saison » options: registry modes/maps/variants, real presets, active-season lock and schedule. */
export async function handleAdminSeasonOptions(actor: AdminActor, now: Date) {
  assertMj(actor);
  const [context, schedule, enigmaStock] = await Promise.all([
    readSeasonContext(now),
    getScheduledSeason(),
    countAvailableBankEnigmas(undefined, parisDateKey(now)),
  ]);

  return {
    season: { active: context.active, tour: context.tour, maxTours: context.maxTours },
    schedule: schedule ? serializeSchedule(schedule, context.planning) : null,
    enigmaStock,
    planningPreview: { currentSeasonEnd: context.currentSeasonEnd?.toISOString() ?? null },
    /** Game clock of the request (`gameNow()`, simulable with `/dev horloge`): the back-office countdown runs from it. */
    serverTime: now.toISOString(),
    /** Rules-editor catalogs resolved against the base items: the wizard customises a preset, not the running season. */
    catalog: rulesEditorCatalog(),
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

function paramsError(): never {
  throw new HttpApiError(400, 'PARAMS', "Paramètres d'initialisation invalides !");
}

function assertKnownKeys(body: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  if (Object.keys(body).some(key => !allowed.has(key))) paramsError();
}

function requireString(value: unknown): string {
  if (typeof value !== 'string') paramsError();
  return value;
}

/**
 * `seasonConfig` field: a builtin preset id or a plain object. The object is NOT validated here: the cast only matches
 * the service signature, and `resolvePresetOrConfig` → `validateSeasonConfig` (strict whitelist and bounds) refuses
 * anything else with `PARAMS` before the lock is taken.
 */
function parseSeasonConfigField(raw: unknown): SeasonConfigInput | BuiltinSeasonPresetId {
  if (typeof raw === 'string') {
    if (!isBuiltinPreset(raw)) paramsError();
    return raw;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) paramsError();
  return raw as SeasonConfigInput;
}

function requireClient(client: Client | null | undefined): Client {
  if (!client) throw new HttpApiError(503, 'BOT_UNAVAILABLE', 'Client Discord indisponible.');
  return client;
}

const START_KEYS = new Set(['modeId', 'variantId', 'mapId', 'presetId', 'seasonConfig']);

/**
 * Launch a new season from the back-office through the same sequence as Discord `/admin start` (never forced).
 * Rules: a builtin `presetId` (legacy) **or** a `seasonConfig` (preset id or customised SeasonConfigInput, #85).
 */
export async function handleAdminSeasonStart(
  actor: AdminActor,
  body: Record<string, unknown>,
  client: Client | null | undefined,
  now: Date,
) {
  assertMj(actor);
  assertKnownKeys(body, START_KEYS);
  const modeId = requireString(body.modeId);
  const variantId = requireString(body.variantId);
  const mapId = requireString(body.mapId);
  const hasPreset = body.presetId !== undefined;
  const hasConfig = body.seasonConfig !== undefined;
  if (hasPreset === hasConfig) paramsError();
  const rules = hasPreset ? { presetId: requireString(body.presetId) } : { seasonConfig: parseSeasonConfigField(body.seasonConfig) };
  const launched = await launchSeason(requireClient(client), { modeId, variantId, mapId, ...rules, actorId: actor.discordId }, { awaitAnnounce: false, now });
  return {
    modeId: launched.mode.id,
    variantId: launched.variantId,
    mapId: launched.mapId,
    preset: launched.seasonConfig.preset,
    maxTours: launched.seasonConfig.season.maxTours,
    star: launched.mode.hasStars ? launched.star : null,
  };
}

// ---------------------------------------------------------------------------
// Season schedule (#85): MJ only, announcements published in the background after commit.
// ---------------------------------------------------------------------------

const SCHEDULE_KEYS = new Set(['modeId', 'variantId', 'mapId', 'seasonConfig', 'startsAt']);
const SCHEDULE_UPDATE_KEYS = new Set([...SCHEDULE_KEYS, 'updatedAt']);

function parseScheduleInput(body: Record<string, unknown>, allowed: ReadonlySet<string>): SeasonScheduleInput {
  assertKnownKeys(body, allowed);
  if (body.seasonConfig === undefined) paramsError();
  return {
    modeId: requireString(body.modeId),
    variantId: requireString(body.variantId),
    mapId: requireString(body.mapId),
    seasonConfig: parseSeasonConfigField(body.seasonConfig),
    startsAt: parseScheduleStartsAt(body.startsAt),
  };
}

/*
 * Schedule mutations never require the Discord client: a missing client (gateway down) only skips the announcement,
 * whose claim is released (`announcedAt: null` in the response), so the MJ can still create, move or cancel.
 */

export async function handleAdminScheduleCreate(actor: AdminActor, body: Record<string, unknown>, client: Client | null | undefined, now: Date) {
  assertMj(actor);
  const input = parseScheduleInput(body, SCHEDULE_KEYS);
  const { schedule } = await scheduleSeasonAndAnnounce(client, input, actor.discordId, { now, awaitAnnounce: false });
  return { schedule: serializeSchedule(schedule, await readPlanning()) };
}

export async function handleAdminScheduleUpdate(actor: AdminActor, id: number, body: Record<string, unknown>, client: Client | null | undefined, now: Date) {
  assertMj(actor);
  const input = parseScheduleInput(body, SCHEDULE_UPDATE_KEYS);
  // A missing or malformed token is refused by the service (PARAMS), never bypassed.
  const updatedAt = typeof body.updatedAt === 'string' ? body.updatedAt : '';
  const { schedule } = await updateScheduledSeasonAndAnnounce(client, id, input, updatedAt, actor.discordId, { now, awaitAnnounce: false });
  return { schedule: serializeSchedule(schedule, await readPlanning()) };
}

export async function handleAdminScheduleCancel(actor: AdminActor, id: number, client: Client | null | undefined, now: Date) {
  assertMj(actor);
  const { schedule } = await cancelScheduledSeasonAndAnnounce(client, id, actor.discordId, { now, awaitAnnounce: false });
  return { schedule: serializeSchedule(schedule, null) };
}

export async function handleAdminScheduleAcknowledge(actor: AdminActor, id: number, body: Record<string, unknown>, now: Date) {
  assertMj(actor);
  assertKnownKeys(body, new Set());
  return { schedule: serializeSchedule(await acknowledgeScheduleFailure(id, actor.discordId, now), null) };
}

const PREVIEW_KEYS = new Set(['startsAt', 'maxTours']);

/**
 * Read-only recap of a launch date (#85): first enigma, overlap with the running season, enigma stock. Warnings only:
 * the date bounds are enforced when scheduling, not here.
 */
export async function handleAdminSchedulePreview(actor: AdminActor, query: URLSearchParams, now: Date) {
  assertMj(actor);
  if ([...query.keys()].some(key => !PREVIEW_KEYS.has(key))) paramsError();
  const startsAt = parseScheduleStartsAt(query.get('startsAt') ?? undefined);
  const rawMaxTours = query.get('maxTours');
  let maxTours: number | null = null;
  if (rawMaxTours !== null) {
    maxTours = /^\d{1,4}$/.test(rawMaxTours) ? Number(rawMaxTours) : 0;
    if (maxTours < 1) paramsError();
  }
  const [context, enigmaStock] = await Promise.all([readSeasonContext(now), countAvailableBankEnigmas(undefined, parisDateKey(now))]);
  if (!context.planning) throw new HttpApiError(409, 'PLANNING', 'Planning illisible : réinitialise-le depuis Config avant de programmer.');
  const preview = seasonLaunchPreview(startsAt, context.planning);
  return {
    startsAt: startsAt.toISOString(),
    firstEnigmaAt: preview.firstEnigmaAt.toISOString(),
    firstEnigmaSameDay: preview.firstEnigmaSameDay,
    currentSeasonEnd: context.currentSeasonEnd?.toISOString() ?? null,
    // An active season whose end cannot be computed is reported as overlapping (conservative warning).
    overlapsCurrentSeason: context.active && (context.currentSeasonEnd === null || context.currentSeasonEnd > startsAt),
    enigmaStock,
    // Bank enigmas left once the running season has played its remaining turns (conservative, never negative).
    enigmaStockForSeason: Math.max(0, enigmaStock - context.remainingTours),
    stockShort: maxTours === null ? null : enigmaStock - context.remainingTours < maxTours,
  };
}
