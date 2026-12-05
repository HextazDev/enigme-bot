import { Client } from 'discord.js';
import { Enigme, Joueur, Plateau } from '../../db/models';
import {
  BONUS_STAR_IDS,
  BONUS_STAR_LABELS,
  EVENT_SPACE_EFFECTS,
  SEASON_PRESETS,
  SEASON_PRESET_LIST,
  SeasonConfig,
  SeasonConfigInput,
  isBuiltinPreset,
  resolveAllItems,
  resolveSeasonConfig,
} from '../../domain/season-config';
import {
  GamePlanningInput,
  hintHours,
  isBetDay,
  isBlackMarketDay,
  resolvePlanning,
} from '../../domain/schedule';
import { JsonObject } from '../../domain/types';
import {
  EnigmaConfigOverride,
  EnigmaStatus,
  isEnigmaStatus,
} from '../../enigmas/format-interface';
import { listEnigmaFormats } from '../../enigmas/registry';
import { getActiveMode } from '../../gamemodes/registry';
import { applyPlanningUpdate, getScheduledJobCount } from '../../game/cron';
import { endSeason } from '../../game/endgame';
import { getLockedUser } from '../../game/transaction';
import * as adminService from '../../services/admin';
import * as enigmaService from '../../services/enigma';
import * as mediaService from '../../services/media';
import { listSeasonArchives } from '../../services/history';
import * as quizService from '../../services/quiz';
import * as saturdayService from '../../services/saturday';
import { parisClock } from '../../utils/time';
import { WebRole } from '../auth';
import { HttpApiError, stripLeadingEmoji } from '../http';
import config = require('../../config');

export interface AdminActor {
  discordId: string;
  role: WebRole;
}

interface StaffActor {
  discordId: string;
  role: 'mj' | 'concepteur';
}

function assertMj(actor: AdminActor): void {
  if (actor.role !== 'mj') {
    throw new HttpApiError(403, 'FORBIDDEN', 'Accès réservé au Maître du Jeu.');
  }
}

function assertStaff(actor: AdminActor): asserts actor is StaffActor {
  if (actor.role !== 'mj' && actor.role !== 'concepteur') {
    throw new HttpApiError(403, 'FORBIDDEN', 'Accès réservé au Maître du Jeu ou aux Concepteurs.');
  }
}

export async function handleAdminSupervision(actor: AdminActor, client: Client | null | undefined, now: Date) {
  assertMj(actor);
  const [plateau, players, bank, latestArchives] = await Promise.all([
    Plateau.findByPk(1),
    Joueur.findAll(),
    enigmaService.getEnigmaBankSummary(config.seuilStockAlerte, now),
    listSeasonArchives({ limit: 1 }),
  ]);

  const seasonConfig = resolveSeasonConfig(plateau);
  const planning = resolvePlanning(plateau);
  const mode = plateau ? getActiveMode(plateau) : null;
  const activePlayers = players.filter(p => !p.est_fantome);
  const ghosts = players.filter(p => p.est_fantome);
  const nearGhost = activePlayers.filter(p => p.jours_inactifs >= Math.max(1, seasonConfig.season.ghostAfterDays - 1));

  const activeEnigme = plateau?.active_enigme_id
    ? await Enigme.findByPk(plateau.active_enigme_id, { attributes: ['id', 'titre', 'type', 'statut'] })
    : null;

  const { weekday, hour } = parisClock(now);
  const [h1, h2, h3] = hintHours(planning);
  const steps: Array<{ time: string; label: string; detail: string; state: 'done' | 'now' | 'next' | 'later' }> = [];

  if (planning.enigma.days.includes(weekday)) {
    const stepDefs = [
      { h: planning.enigma.reminderHour, label: 'Rappel de fin de tour', detail: 'Messages privés aux abonnés' },
      { h: planning.enigma.publishHour, label: "Publication de l'énigme", detail: activeEnigme ? `${activeEnigme.titre} · tour ${plateau?.tour ?? 0}` : `Tour ${(plateau?.tour ?? 0) + 1}` },
      { h: h1, label: 'Indice 1', detail: plateau?.indice1_publie ? 'Publié dans le salon énigme' : 'Programmé' },
      { h: h2, label: 'Indice 2', detail: plateau?.indice2_publie ? 'Publié dans le salon énigme' : 'Programmé' },
      { h: h3, label: 'Indice 3', detail: plateau?.indice3_publie ? 'Publié dans le salon énigme' : 'Programmé' },
      { h: planning.enigma.closeHour, label: 'Clôture', detail: 'Réponse, gagnants, réouverture du plateau' },
    ];
    let markedNext = false;
    for (const s of stepDefs) {
      let state: 'done' | 'now' | 'next' | 'later' = 'later';
      if (hour > s.h) state = 'done';
      else if (hour === s.h) { state = 'now'; markedNext = true; }
      else if (!markedNext) { state = 'next'; markedNext = true; }
      steps.push({ time: `${String(s.h).padStart(2, '0')}:00`, label: s.label, detail: s.detail, state });
    }
  } else if (isBetDay(now, planning)) {
    const stepDefs = [
      { h: planning.bets.reminderHour, label: 'Rappel avant fermeture', detail: 'Messages privés aux joueurs' },
      { h: planning.bets.openHour, label: "Ouverture de l'événement du samedi", detail: 'Plateau fermé, événement ouvert' },
      { h: planning.bets.closeHour, label: 'Clôture et récompenses', detail: 'Annonce des résultats sur Discord' },
    ];
    let markedNext = false;
    for (const s of stepDefs) {
      let state: 'done' | 'now' | 'next' | 'later' = 'later';
      if (hour > s.h) state = 'done';
      else if (hour === s.h) { state = 'now'; markedNext = true; }
      else if (!markedNext) { state = 'next'; markedNext = true; }
      steps.push({ time: `${String(s.h).padStart(2, '0')}:00`, label: s.label, detail: s.detail, state });
    }
  } else if (isBlackMarketDay(now, planning)) {
    const bmH = planning.blackMarket.openHour;
    steps.push({
      time: `${String(bmH).padStart(2, '0')}:00`,
      label: 'Ouverture du Marché Noir',
      detail: 'Objets rares disponibles en boutique',
      state: hour >= bmH ? 'done' : 'next',
    });
  }

  return {
    serverTime: now.toISOString(),
    bot: {
      ready: client?.isReady ? client.isReady() : false,
      uptimeMs: client?.uptime ?? Math.round(process.uptime() * 1000),
      lockOwner: getLockedUser(),
      scheduledJobs: getScheduledJobCount(),
    },
    season: {
      active: Boolean(plateau && plateau.enigme_status !== 'season_ended'),
      seasonNumber: (latestArchives[0]?.season_number ?? 0) + (plateau && plateau.enigme_status !== 'season_ended' ? 1 : 0),
      tour: plateau?.tour ?? 0,
      maxTours: seasonConfig.season.maxTours,
      preset: seasonConfig.preset,
      modeId: mode?.id ?? 'mario_party',
      modeName: mode?.name ?? 'Mario Party',
      mapId: plateau?.game_map ?? 'night_sky',
      enigmeStatus: plateau?.enigme_status ?? 'season_ended',
    },
    players: {
      total: players.length,
      active: activePlayers.length,
      ghosts: ghosts.length,
      nearGhost: nearGhost.length,
      list: players.map(p => ({
        discordId: p.discord_id,
        username: client?.users?.cache?.get(p.discord_id)?.username ?? `Joueur ${p.discord_id.slice(-4)}`,
        estFantome: p.est_fantome,
        etoiles: p.etoiles,
        pieces: p.pieces,
      })),
    },
    enigma: {
      status: plateau?.enigme_status ?? 'season_ended',
      title: activeEnigme?.titre ?? (plateau?.enigme_status === 'active' ? 'Énigme du jour' : null),
      type: activeEnigme?.type ?? 'texte',
      winnersCount: plateau?.enigme_status === 'active' ? plateau.enigme_gagnants.length : 0,
    },
    stock: bank,
    planning,
    steps,
  };
}

/**
 * Catalogs of the rules editor (items, Case Événement effects), shared by « Configuration de saison » and the
 * « Nouvelle saison » wizard. `price`, `enabled` and `sundayOnly` are resolved against `cfg`: the editor falls back
 * to them for an item its config does not override.
 */
export function rulesEditorCatalog(cfg?: SeasonConfig) {
  return {
    items: resolveAllItems(cfg).map(item => ({
      key: item.key,
      id: item.id,
      name: stripLeadingEmoji(item.name),
      description: item.description,
      price: item.price,
      enabled: item.enabled,
      sundayOnly: item.sundayOnly,
      dropOnly: Boolean(item.dropOnly),
      isPack: Boolean(item.isPack),
    })),
    eventSpaceEffects: EVENT_SPACE_EFFECTS.map(effect => ({ ...effect })),
  };
}

export async function handleAdminGetConfig(actor: AdminActor) {
  assertMj(actor);
  const plateau = await Plateau.findByPk(1);
  const seasonConfig = resolveSeasonConfig(plateau);
  const planning = resolvePlanning(plateau);

  return {
    seasonActive: Boolean(plateau && plateau.enigme_status !== 'season_ended'),
    tour: plateau?.tour ?? 0,
    gameMode: plateau?.game_mode ?? 'mario_party',
    enigmeStatus: plateau?.enigme_status ?? 'season_ended',
    saturdayOpen: saturdayService.isSaturdayEventOpen(plateau),
    seasonConfig,
    planning,
    presets: SEASON_PRESET_LIST.map(meta => ({
      id: meta.id,
      name: meta.name,
      description: meta.description,
      config: SEASON_PRESETS[meta.id],
    })),
    bonusStarCategories: BONUS_STAR_IDS.map(id => ({
      id,
      label: stripLeadingEmoji(BONUS_STAR_LABELS[id]),
    })),
    ...rulesEditorCatalog(seasonConfig),
  };
}

export async function handleAdminPutConfig(
  actor: AdminActor,
  body: Record<string, unknown>,
  client: Client | null | undefined,
) {
  assertMj(actor);
  const input: adminService.CombinedConfigUpdateInput = {};

  if (body.seasonConfig !== undefined) {
    const rawCfg = body.seasonConfig;
    input.seasonConfig = typeof rawCfg === 'string' && isBuiltinPreset(rawCfg)
      ? rawCfg
      : (rawCfg as SeasonConfigInput);
  }
  if (body.resetPlanning === true) {
    input.resetPlanning = true;
  } else if (body.planning !== undefined) {
    input.planning = body.planning as GamePlanningInput;
  }

  const wantsPlanning = input.resetPlanning === true || input.planning !== undefined;
  let updated: { seasonConfig: ReturnType<typeof resolveSeasonConfig>; planning: ReturnType<typeof resolvePlanning> };

  if (wantsPlanning && client) {
    let result: { seasonConfig: ReturnType<typeof resolveSeasonConfig>; planning: ReturnType<typeof resolvePlanning> } | null = null;
    await applyPlanningUpdate(client, async () => {
      result = await adminService.updateConfigAndPlanning(input);
      return result.planning;
    }, { wait: false });
    updated = result!;
  } else {
    updated = await adminService.updateConfigAndPlanning(input);
  }

  return {
    seasonConfig: updated.seasonConfig,
    planning: updated.planning,
  };
}

export async function handleAdminGetSaturday(actor: AdminActor) {
  assertMj(actor);
  const [overview, plateau, quizBank] = await Promise.all([
    saturdayService.getSaturdayOverview(),
    Plateau.findByPk(1),
    quizService.getQuizBankSummary(),
  ]);
  const seasonConfig = resolveSeasonConfig(plateau);
  return {
    enabled: overview.enabled,
    modeSupportsSaturday: overview.modeSupportsSaturday,
    canOpen: overview.canOpen,
    isOpen: overview.isOpen,
    active: overview.active,
    planning: overview.planning,
    rotation: seasonConfig.saturday.rotation,
    eventConfigs: seasonConfig.saturday.eventConfigs,
    quizBank,
    nextPlan: {
      source: overview.nextPlan.source,
      eventId: overview.nextPlan.event.id,
      eventName: overview.nextPlan.event.name,
      config: overview.nextPlan.config,
      rotationIndex: overview.nextPlan.rotationIndex,
      lastCompletedDate: overview.nextPlan.lastCompletedDate,
    },
    registeredEvents: overview.registeredEvents.map(e => ({
      id: e.id,
      name: e.name,
      uiMode: e.uiMode,
      description: e.description,
    })),
  };
}

export async function handleAdminPutSaturday(actor: AdminActor, body: Record<string, unknown>) {
  assertMj(actor);
  const input: saturdayService.UpdateSaturdaySettingsInput = {};
  if (Array.isArray(body.rotation)) {
    input.rotation = body.rotation.map(v => String(v));
  }
  if (body.eventConfigs && typeof body.eventConfigs === 'object' && !Array.isArray(body.eventConfigs)) {
    input.eventConfigs = body.eventConfigs as Record<string, JsonObject>;
  }
  if (body.clearOverride === true || body.override === null) {
    input.clearOverride = true;
  } else if (body.override && typeof body.override === 'object' && !Array.isArray(body.override)) {
    const ov = body.override as Record<string, unknown>;
    const eventId = typeof ov.eventId === 'string' ? ov.eventId : '';
    const cfg = ov.config && typeof ov.config === 'object' && !Array.isArray(ov.config)
      ? (ov.config as JsonObject)
      : undefined;
    input.override = { eventId, config: cfg };
  }
  await saturdayService.updateSaturdaySettings(input);
  return handleAdminGetSaturday(actor);
}

export async function handleAdminListEnigmas(
  actor: AdminActor,
  searchParams: URLSearchParams,
  now: Date,
) {
  assertStaff(actor);
  const rawStatut = searchParams.get('statut');
  const rawType = searchParams.get('type');
  const filter: enigmaService.ListBankEnigmasFilter = {};
  if (rawStatut) {
    if (!isEnigmaStatus(rawStatut)) {
      throw new HttpApiError(400, 'INVALID_STATUS', `Statut inconnu : ${rawStatut}`);
    }
    filter.statut = rawStatut;
  }
  if (rawType) filter.type = rawType;

  // Concepteur strictly sees ONLY their own enigmas (never other authors' secret answers)
  if (actor.role === 'concepteur') {
    filter.auteurId = actor.discordId;
  }

  const [enigmas, summary] = await Promise.all([
    enigmaService.listBankEnigmas(filter),
    enigmaService.getEnigmaBankSummary(config.seuilStockAlerte, now),
  ]);

  return {
    serverTime: now.toISOString(),
    role: actor.role,
    formats: listEnigmaFormats().map(f => ({ id: f.id, label: f.label, uiMode: f.uiMode })),
    summary: {
      enStock: summary.enStock,
      planifiees: summary.planifiees,
      expiredPlanifiees: summary.expiredPlanifiees,
      brouillons: summary.brouillons,
      actives: summary.actives,
      terminees: summary.terminees,
      available: summary.available,
      threshold: summary.threshold,
      isLow: summary.isLow,
    },
    enigmas,
  };
}

export async function handleAdminGetEnigma(actor: AdminActor, id: number) {
  assertStaff(actor);
  const record = await enigmaService.getBankEnigma(id);
  if (!record) throw new HttpApiError(404, 'NOT_FOUND', `Énigme #${id} introuvable.`);
  if (actor.role === 'concepteur' && record.auteur_id !== actor.discordId) {
    throw new HttpApiError(403, 'FORBIDDEN', 'Tu ne peux consulter que tes propres propositions.');
  }
  return record;
}

export async function handleAdminCreateEnigma(actor: AdminActor, body: Record<string, unknown>) {
  assertStaff(actor);
  const statutRaw = typeof body.statut === 'string' ? body.statut : undefined;
  const dateRaw = body.date_programmee !== undefined && body.date_programmee !== null && body.date_programmee !== ''
    ? String(body.date_programmee)
    : null;

  if (actor.role === 'concepteur') {
    if (statutRaw && statutRaw !== 'brouillon' && statutRaw !== 'en_stock') {
      throw new HttpApiError(403, 'FORBIDDEN', 'Un concepteur ne peut créer qu’en statut brouillon ou en_stock.');
    }
    if (dateRaw !== null) {
      throw new HttpApiError(403, 'FORBIDDEN', 'Seul le Maître du Jeu peut programmer une date de publication.');
    }
  }

  const created = await enigmaService.addEnigmaToBank({
    titre: typeof body.titre === 'string' ? body.titre : '',
    type: typeof body.type === 'string' ? body.type : 'texte',
    payload: (body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
      ? body.payload
      : {}) as JsonObject,
    reponse_principale: typeof body.reponse_principale === 'string' ? body.reponse_principale : '',
    synonymes_acceptes: Array.isArray(body.synonymes_acceptes) ? body.synonymes_acceptes.map(String) : [],
    config_override: (body.config_override ?? null) as EnigmaConfigOverride | null,
    date_programmee: actor.role === 'concepteur' ? null : dateRaw,
    statut: (statutRaw ?? (actor.role === 'concepteur' ? 'brouillon' : (dateRaw ? 'planifiee' : 'en_stock'))) as EnigmaStatus,
    auteur_id: actor.role === 'concepteur' ? actor.discordId : (typeof body.auteur_id === 'string' ? body.auteur_id : actor.discordId),
    mediaActor: { role: actor.role, discordId: actor.discordId },
  });

  return {
    id: created.id,
    titre: created.titre,
    type: created.type,
    payload: created.payload,
    reponse_principale: created.reponse_principale,
    synonymes_acceptes: created.synonymes_acceptes,
    config_override: created.config_override,
    date_programmee: created.date_programmee,
    statut: created.statut,
    auteur_id: created.auteur_id,
  };
}

export async function handleAdminUpdateEnigma(actor: AdminActor, id: number, body: Record<string, unknown>) {
  assertStaff(actor);
  return enigmaService.updateBankEnigma(id, {
    ...(body.titre !== undefined ? { titre: String(body.titre) } : {}),
    ...(body.type !== undefined ? { type: String(body.type) } : {}),
    ...(body.payload !== undefined ? { payload: body.payload as JsonObject } : {}),
    ...(body.reponse_principale !== undefined ? { reponse_principale: String(body.reponse_principale) } : {}),
    ...(body.synonymes_acceptes !== undefined
      ? { synonymes_acceptes: Array.isArray(body.synonymes_acceptes) ? body.synonymes_acceptes.map(String) : [] }
      : {}),
    ...(body.config_override !== undefined ? { config_override: body.config_override as EnigmaConfigOverride | null } : {}),
    ...(body.date_programmee !== undefined
      ? { date_programmee: body.date_programmee === null || body.date_programmee === '' ? null : String(body.date_programmee) }
      : {}),
    ...(body.statut !== undefined ? { statut: body.statut as EnigmaStatus } : {}),
  }, actor);
}

/** Upload an enigma image or blind test clip (MJ or Concepteur). Returns only the opaque id, never a path. */
export async function handleAdminUploadMedia(actor: AdminActor, data: Buffer) {
  assertStaff(actor);
  const stored = await mediaService.storeUploadedMedia(data, actor.discordId);
  return { id: stored.id, mime: stored.mime, size: stored.size, durationMs: stored.durationMs };
}

/**
 * Back-office preview of an uploaded image: the MJ sees every file, a Concepteur their own uploads
 * and the media attached to their own proposals. Unknown, foreign or invalid ids all answer 404 (no existence oracle).
 */
export async function handleAdminGetMedia(actor: AdminActor, id: string) {
  assertStaff(actor);
  const loaded = await mediaService.readMedia(id);
  const visible = loaded !== null && (
    actor.role !== 'concepteur'
    || loaded.record.uploaded_by === actor.discordId
    || await enigmaService.isMediaAttachedToAuthoredEnigma(id, actor.discordId)
  );
  if (!loaded || !visible) {
    throw new HttpApiError(404, 'NOT_FOUND', 'Média introuvable.');
  }
  return { contentType: loaded.mime, data: loaded.data };
}

export async function handleAdminDeleteEnigma(actor: AdminActor, id: number) {
  assertStaff(actor);
  await enigmaService.deleteEnigmaFromBank(id, actor);
  return { deleted: true, id };
}

export async function handleAdminResetCooldown(actor: AdminActor, body: Record<string, unknown>) {
  assertMj(actor);
  const discordId = typeof body.discordId === 'string' ? body.discordId.trim() : '';
  if (!discordId) throw new HttpApiError(400, 'MISSING_PLAYER', 'discordId est obligatoire.');
  await adminService.resetCooldown(discordId);
  return { ok: true, discordId };
}

export async function handleAdminEndSeason(actor: AdminActor, client: Client | null | undefined, now: Date) {
  assertMj(actor);
  if (!client) throw new HttpApiError(503, 'BOT_UNAVAILABLE', 'Client Discord indisponible.');
  return endSeason(client, Math.random, { now, awaitAnnounce: false });
}

export async function handleAdminListQuizQuestions(
  actor: AdminActor,
  searchParams: URLSearchParams,
  now: Date,
) {
  assertStaff(actor);
  const rawStatut = searchParams.get('statut');
  const rawTheme = searchParams.get('theme');
  const filter: { statut?: 'en_stock' | 'archivee'; theme?: string; auteurId?: string } = {};
  if (rawStatut) {
    if (!quizService.isQuizQuestionStatus(rawStatut)) {
      throw new HttpApiError(400, 'INVALID_STATUS', `Statut QCM inconnu : ${rawStatut}`);
    }
    filter.statut = rawStatut;
  }
  if (rawTheme && rawTheme.trim()) {
    filter.theme = rawTheme.trim();
  }
  if (actor.role === 'concepteur') {
    filter.auteurId = actor.discordId;
  }

  const [questions, summary] = await Promise.all([
    quizService.listQuizQuestions(filter),
    quizService.getQuizBankSummary(),
  ]);

  return {
    serverTime: now.toISOString(),
    role: actor.role,
    summary,
    questions,
  };
}

export async function handleAdminCreateQuizQuestion(
  actor: AdminActor,
  body: Record<string, unknown>,
  now: Date,
) {
  assertStaff(actor);
  const correctIndex = body.correct_index !== undefined ? body.correct_index : body.correctIndex;
  return quizService.createQuizQuestion({
    theme: typeof body.theme === 'string' ? body.theme : '',
    question: typeof body.question === 'string' ? body.question : '',
    choices: body.choices,
    correct_index: correctIndex,
    statut: body.statut,
  }, actor, now);
}

export async function handleAdminImportQuizQuestions(
  actor: AdminActor,
  body: Record<string, unknown>,
  now: Date,
) {
  assertStaff(actor);
  return quizService.importQuizQuestions(body.questions, actor, now);
}

export async function handleAdminUpdateQuizQuestion(
  actor: AdminActor,
  id: number,
  body: Record<string, unknown>,
) {
  assertStaff(actor);
  const correctIndex = body.correct_index !== undefined ? body.correct_index : body.correctIndex;
  return quizService.updateQuizQuestion(id, {
    ...(body.theme !== undefined ? { theme: body.theme } : {}),
    ...(body.question !== undefined ? { question: body.question } : {}),
    ...(body.choices !== undefined ? { choices: body.choices } : {}),
    ...(correctIndex !== undefined ? { correct_index: correctIndex } : {}),
    ...(body.statut !== undefined ? { statut: body.statut } : {}),
  }, actor);
}

export async function handleAdminDeleteQuizQuestion(actor: AdminActor, id: number) {
  assertStaff(actor);
  await quizService.deleteQuizQuestion(id, actor);
  return { deleted: true, id };
}
