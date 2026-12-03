import { Client } from 'discord.js';
import { Enigme, Joueur, Plateau, sequelize } from '../db/models';
import { Random } from '../domain/types';
import { AnnounceOptions } from '../gamemodes/mode-interface';
import { getActiveMode } from '../gamemodes/registry';
import { clearAllPendingTimers } from '../discord/pending-timers';
import { archiveSeasonInTransaction } from '../services/history';
import { revokeMagicLinksInTransaction } from '../services/magic-link';
import { cancelOpenQuizSessionsInTransaction } from '../services/quiz';
import { cancelOpenDuelsInTransaction } from '../services/board-duel';
import { resolveSaturdayState } from '../saturday/event-interface';
import { isSaturdayEventOpen } from '../services/saturday';
import { invalidateBoardCache } from '../utils/canvas';
import { gameNow } from '../utils/clock';
import { afterGameAction, runBackgroundEffect, withGameLock } from './transaction';

export interface SeasonClosing {
  success: boolean;
  alreadyEnded: boolean;
  playerCount: number;
  seasonNumber?: number | null;
}

export interface EndSeasonOptions extends AnnounceOptions {
  /** Closing timestamp override (defaults to gameNow()). */
  now?: Date;
  /** When false, trigger Discord reveal ceremony in background after SQL commit (avoids HTTP timeout). Defaults to true. */
  awaitAnnounce?: boolean;
}

const pendingDelays = new Set<{ timer: NodeJS.Timeout; flush: () => void }>();
let flushingDelays = false;
let customWait: ((ms: number) => Promise<void>) | null = null;

function managedWait(ms: number): Promise<void> {
  if (customWait) return customWait(ms);
  if (ms <= 0 || flushingDelays) return Promise.resolve();
  return new Promise<void>(resolve => {
    const entry = {
      timer: setTimeout(() => { pendingDelays.delete(entry); resolve(); }, ms),
      flush: resolve,
    };
    entry.timer.unref();
    pendingDelays.add(entry);
  });
}

/** Flush in-flight reveal pauses on shutdown so podium and winner role complete before client.destroy(). */
export function flushEndgameDelays(): void {
  flushingDelays = true;
  for (const entry of [...pendingDelays]) {
    clearTimeout(entry.timer);
    pendingDelays.delete(entry);
    entry.flush();
  }
}

/** Reset the shutdown flush flag (tests only). */
export function resetEndgameDelays(): void {
  flushingDelays = false;
}

/** Override or restore the endgame reveal delay function (tests covering indirect callers such as crons). */
export function setEndgameWait(wait: ((ms: number) => Promise<void>) | null): void {
  customWait = wait;
}

/** Close the season once: mode awards, season archive, final status and locked players commit together, then the mode announces. */
export async function endSeason(
  client: Client,
  random: Random = Math.random,
  options?: EndSeasonOptions,
): Promise<SeasonClosing> {
  const endedAt = options?.now ?? gameNow();
  const closing = await withGameLock('season', () => sequelize.transaction(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau) return { success: false, alreadyEnded: true, playerCount: 0, summary: null, mode: '', seasonNumber: null };
    if (plateau.enigme_status === 'season_ended') return { success: true, alreadyEnded: true, playerCount: 0, summary: null, mode: plateau.game_mode, seasonNumber: null };
    // Escrowed duel stakes go back to their owners before the final ranking (#74).
    await cancelOpenDuelsInTransaction(transaction, endedAt, true);
    const players = await Joueur.findAll({ transaction });
    const summary = await getActiveMode(plateau).getEndgame().close(players, plateau, transaction, random);
    const archive = await archiveSeasonInTransaction({ plateau, players, summary, endedAt, client, transaction });
    if (plateau.active_enigme_id !== null && plateau.active_enigme_id !== undefined) {
      const activeEnigme = await Enigme.findByPk(plateau.active_enigme_id, { transaction });
      if (activeEnigme && activeEnigme.statut === 'active') {
        activeEnigme.statut = 'terminee';
        await activeEnigme.save({ transaction });
      }
    }
    if (isSaturdayEventOpen(plateau)) {
      const satState = resolveSaturdayState(plateau);
      if (satState.active) {
        plateau.saturday_state = { ...satState, active: null };
      }
      plateau.mode_data = { ...plateau.mode_data, paris_ouverts: false };
    }
    plateau.active_enigme_id = null;
    plateau.enigme_resolue = true;
    plateau.enigme_status = 'season_ended';
    await plateau.save({ transaction });
    await cancelOpenQuizSessionsInTransaction(transaction);
    await revokeMagicLinksInTransaction(transaction, {}, endedAt);
    await Joueur.update(
      { a_le_droit_de_jouer: false, action_en_attente: null, cases_restantes: 0, pari_coureurId: null, pari_montant: 0 },
      { where: {}, transaction },
    );
    return {
      success: true,
      alreadyEnded: false,
      playerCount: players.length,
      summary,
      mode: plateau.game_mode,
      seasonNumber: archive?.season_number ?? null,
    };
  }), true);
  if (!closing.alreadyEnded && closing.summary) {
    clearAllPendingTimers();
    invalidateBoardCache();
    const wait = options?.wait ?? managedWait;
    const announceOptions: AnnounceOptions = options?.renderPodium
      ? { wait, renderPodium: options.renderPodium }
      : { wait };
    const announceTask = () => getActiveMode({ game_mode: closing.mode }).getEndgame().announce(client, closing.summary, closing.playerCount, announceOptions);
    if (options?.awaitAnnounce === false) {
      runBackgroundEffect(announceTask);
    } else {
      // Unordered: multi-message suspense reveals must never stall /admin stop or other commands on the global publications queue.
      await afterGameAction(announceTask, { ordered: false });
    }
  }
  return {
    success: closing.success,
    alreadyEnded: closing.alreadyEnded,
    playerCount: closing.playerCount,
    seasonNumber: closing.seasonNumber,
  };
}
