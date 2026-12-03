import { BuiltinSeasonPresetId, SeasonConfig, isBuiltinPreset } from '../domain/season-config';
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
  presetId: string;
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
  presetId: BuiltinSeasonPresetId;
}

function buildAnnouncement(launched: LaunchedSeason): string {
  const { mode, variantId, mapId, seasonConfig, star } = launched;
  const ping = config.roleEnigmeId ? `<@&${config.roleEnigmeId}> ` : '';
  const starLine = mode.hasStars ? `\n🌟 L'étoile a atterri sur la case **${star}** !\n` : '';
  return `🏁 ${ping}**UNE NOUVELLE SAISON COMMENCE !** 🏁\n\nLe plateau a été réinitialisé par un administrateur avec les configurations suivantes :\n`
    + `• **Mode de jeu :** ${mode.emoji} **${mode.name}**\n• **Variante :** 📜 **${variantId}**\n• **Map / Plateau :** 🗺️ **${mapId}**\n`
    + `• **Preset :** ⚙️ **${seasonConfig.preset}** (${seasonConfig.season.maxTours} tours)\n${starLine}\n`
    + 'Tous les scores sont remis à zéro. Utilisez la commande `/jouer` pour rejoindre la partie et faire partie de l\'aventure ! Bonne chance à tous ! 🎲✨';
}

/**
 * Single season-launch sequence shared by the Discord `/admin start` wizard and the back-office:
 * atomic reset under the global lock (`startSeason`, refuses an active season), then — only after commit —
 * pending timers purge, board cache invalidation, public announcement and Saturday events catch-up.
 */
export async function launchSeason(
  client: ChannelHost,
  params: LaunchSeasonParams,
  options: LaunchSeasonOptions = {},
): Promise<LaunchedSeason> {
  const { modeId, variantId, mapId, presetId, actorId } = params;
  const mode = getMode(modeId);
  if (!mode || !Object.hasOwn(mode.variants, variantId) || !Object.hasOwn(mode.maps, mapId) || !isBuiltinPreset(presetId)) {
    throw new GameRuleError('PARAMS', "Paramètres d'initialisation invalides !");
  }
  const force = params.force === true;
  const now = options.now ?? gameNow();
  const { star, seasonConfig } = await adminService.startSeason(modeId, variantId, mapId, undefined, presetId, now, { force });
  clearAllPendingTimers();
  invalidateBoardCache();
  console.log(`[ADMIN] Nouvelle saison initialisée (${modeId}/${variantId}/${mapId}/preset=${presetId}${force ? ', force=true' : ''}) par ${actorId}.`);

  const launched: LaunchedSeason = {
    star,
    seasonConfig,
    mode: { id: mode.id, name: mode.name, emoji: mode.emoji, hasStars: mode.hasStars },
    variantId,
    mapId,
    presetId,
  };
  const publish = async () => {
    await announce(client, buildAnnouncement(launched));
    await catchUpSaturdayBets(client, now);
  };
  if (options.awaitAnnounce === false) runBackgroundEffect(publish);
  else await publish();
  return launched;
}
