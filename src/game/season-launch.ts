import { BuiltinSeasonPresetId, SeasonConfig, SeasonConfigInput, SeasonPresetId, isBuiltinPreset } from '../domain/season-config';
import { GameRuleError } from '../domain/types';
import { announce, ChannelHost } from '../discord/channels';
import { clearAllPendingTimers } from '../discord/pending-timers';
import { getMode } from '../gamemodes/registry';
import * as adminService from '../services/admin';
import { invalidateBoardCache } from '../utils/canvas';
import { gameNow } from '../utils/clock';
import { catchUpSaturdayBets } from './cron';
import { runBackgroundEffect } from './transaction';
import config = require('../config');

export interface LaunchSeasonParams {
  modeId: string;
  variantId: string;
  mapId: string;
  /** Builtin preset id (Discord wizard). Ignored when `seasonConfig` is given. */
  presetId?: string;
  /** Full or partial SeasonConfigInput, or a builtin preset id (back-office, #85). */
  seasonConfig?: SeasonConfigInput | BuiltinSeasonPresetId;
  actorId: string;
  /** Dev-only reset of an active season (Discord `/admin start` in DEV_MODE only, never exposed over HTTP). */
  force?: boolean;
}

export interface LaunchSeasonOptions {
  /**
   * `true` (Discord): await the announcement and Saturday catch-up before returning.
   * `false` (HTTP): schedule them in the background so the internal API answers promptly.
   */
  awaitAnnounce?: boolean;
  /** Game time of the launch (defaults to `gameNow()`), also used for the Saturday events catch-up. */
  now?: Date;
}

export interface LaunchedSeason {
  star: number;
  seasonConfig: SeasonConfig;
  mode: { id: string; name: string; emoji: string; hasStars: boolean };
  variantId: string;
  mapId: string;
  presetId: SeasonPresetId;
}

/** Who triggered the launch: shown in the public announcement only. */
export type LaunchOrigin = 'manual' | 'scheduled';

function buildAnnouncement(launched: LaunchedSeason, origin: LaunchOrigin): string {
  const { mode, variantId, mapId, seasonConfig, star } = launched;
  const ping = config.roleEnigmeId ? `<@&${config.roleEnigmeId}> ` : '';
  const starLine = mode.hasStars ? `\n🌟 L'étoile a atterri sur la case **${star}** !\n` : '';
  const rulesLine = seasonConfig.preset === 'custom'
    ? `• **Règles :** ⚙️ **Règles personnalisées** (${seasonConfig.season.maxTours} tours)`
    : `• **Preset :** ⚙️ **${seasonConfig.preset}** (${seasonConfig.season.maxTours} tours)`;
  const resetBy = origin === 'scheduled' ? "La saison a été lancée automatiquement à l'heure programmée" : 'Le plateau a été réinitialisé par un administrateur';
  return `🏁 ${ping}**UNE NOUVELLE SAISON COMMENCE !** 🏁\n\n${resetBy} avec les configurations suivantes :\n`
    + `• **Mode de jeu :** ${mode.emoji} **${mode.name}**\n• **Variante :** 📜 **${variantId}**\n• **Map / Plateau :** 🗺️ **${mapId}**\n`
    + `${rulesLine}\n${starLine}\n`
    + 'Tous les scores sont remis à zéro. Utilisez la commande `/jouer` pour rejoindre la partie et faire partie de l\'aventure ! Bonne chance à tous ! 🎲✨';
}

/** Launch summary from registry data only (mode metadata), for announcements and API responses. */
export function describeLaunchedSeason(modeId: string, variantId: string, mapId: string, star: number, seasonConfig: SeasonConfig): LaunchedSeason {
  const mode = getMode(modeId);
  if (!mode) throw new GameRuleError('PARAMS', "Paramètres d'initialisation invalides !");
  return {
    star,
    seasonConfig,
    mode: { id: mode.id, name: mode.name, emoji: mode.emoji, hasStars: mode.hasStars },
    variantId,
    mapId,
    presetId: seasonConfig.preset,
  };
}

/**
 * Post-commit half of every launch (manual or scheduled, #85): pending timers purge, board cache invalidation, then
 * the public announcement and the Saturday events catch-up (awaited, or in the background for HTTP callers).
 */
export async function publishLaunchedSeason(
  client: ChannelHost,
  launched: LaunchedSeason,
  now: Date,
  options: { awaitAnnounce?: boolean; origin?: LaunchOrigin } = {},
): Promise<void> {
  clearAllPendingTimers();
  invalidateBoardCache();
  const publish = async () => {
    await announce(client, buildAnnouncement(launched, options.origin ?? 'manual'));
    await catchUpSaturdayBets(client, now);
  };
  if (options.awaitAnnounce === false) runBackgroundEffect(publish);
  else await publish();
}

/** Back-office config first, otherwise the builtin preset of the Discord wizard. */
function resolveConfigInput(params: LaunchSeasonParams): SeasonConfigInput | BuiltinSeasonPresetId {
  if (params.seasonConfig !== undefined) return params.seasonConfig;
  if (params.presetId !== undefined && isBuiltinPreset(params.presetId)) return params.presetId;
  throw new GameRuleError('PARAMS', "Paramètres d'initialisation invalides !");
}

/**
 * Single manual season-launch sequence shared by the Discord `/admin start` wizard and the back-office:
 * atomic reset under the global lock (`startSeason`, refuses an active season or a pending schedule), then — only
 * after commit — `publishLaunchedSeason`. The scheduled launch (src/game/season-schedule.ts) commits its reset with
 * `startSeasonInTransaction` and publishes through the same `publishLaunchedSeason`.
 */
export async function launchSeason(
  client: ChannelHost,
  params: LaunchSeasonParams,
  options: LaunchSeasonOptions = {},
): Promise<LaunchedSeason> {
  const { modeId, variantId, mapId, actorId } = params;
  const configInput = resolveConfigInput(params);
  const force = params.force === true;
  const now = options.now ?? gameNow();
  // startSeason validates the target (resolveLaunchTarget) before taking the lock.
  const { star, seasonConfig } = await adminService.startSeason(modeId, variantId, mapId, undefined, configInput, now, { force });
  console.log(`[ADMIN] Nouvelle saison initialisée (${modeId}/${variantId}/${mapId}/preset=${seasonConfig.preset}${force ? ', force=true' : ''}) par ${actorId}.`);
  const launched = describeLaunchedSeason(modeId, variantId, mapId, star, seasonConfig);
  await publishLaunchedSeason(client, launched, now, { awaitAnnounce: options.awaitAnnounce });
  return launched;
}
