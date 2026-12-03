import { Op, Transaction } from 'sequelize';
import { Joueur, MagicLinkScope, MagicLinkToken, Plateau } from '../db/models';
import { isMarioBonusDie, marioBonusDieLabel } from '../domain/dice';
import { BonusDieTier, resolvePlanning, rewardBracket as scheduleRewardBracket } from '../domain/schedule';
import { resolveSeasonConfig } from '../domain/season-config';
import { JsonObject, MarioBonusDie } from '../domain/types';
import { diceLabel } from './enigma';
import { MagicLinkError, ResolvedMagicLink } from './magic-link';

/**
 * Shared rules of the daily enigmas played on the WebApp through a magic link (Motus #25, Blind Test #51):
 * token re-check inside the lock, reward bracket, coin / bonus-die credit and token consumption.
 */

export interface WebPlayerMeta {
  username: string;
  avatarUrl: string | null;
}

export function marioBonusDieFromTier(tier: BonusDieTier): MarioBonusDie | null {
  return tier === 'chocolat' ? null : tier;
}

export function bonusDieLabelFor(gameMode: string, bonusDie: string | null): string | null {
  if (!bonusDie) return null;
  if (gameMode === 'ile_defis') return diceLabel(bonusDie);
  return isMarioBonusDie(bonusDie) ? marioBonusDieLabel(bonusDie) : null;
}

export function formatEnigmaTargetId(enigmaId: number): string {
  return `enigma-${enigmaId}`;
}

export function parseEnigmaTargetId(targetId: string, scope: MagicLinkScope, label: string): number {
  const match = /^(?:enigma-)?(\d+)$/.exec(targetId.trim());
  const id = match ? Number(match[1]) : NaN;
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new MagicLinkError('INVALID', 401, `Cible ${label} invalide.`, scope);
  }
  return id;
}

/** Bracket shown to the player (tranche, bonus die it would earn now) for the current game mode. */
export function currentBracketInfo(plateau: Plateau, now: Date): {
  bonusDiceEnabled: boolean;
  tranche: string;
  bonusDie: string | null;
} {
  const ile = plateau.game_mode === 'ile_defis';
  const seasonConfig = resolveSeasonConfig(plateau);
  const bracket = scheduleRewardBracket(now, resolvePlanning(plateau));
  return {
    bonusDiceEnabled: ile || seasonConfig.events.enigmaBonusDice,
    tranche: bracket.tranche,
    bonusDie: ile ? bracket.bonusDie : (seasonConfig.events.enigmaBonusDice ? marioBonusDieFromTier(bracket.bonusDie) : null),
  };
}

/** Re-verify a magic-link token atomically inside the caller's lock and transaction. */
export async function lockPlayToken(session: ResolvedMagicLink, now: Date, transaction: Transaction): Promise<MagicLinkToken> {
  const tokenRow = await MagicLinkToken.findByPk(session.id, { transaction });
  if (!tokenRow) throw new MagicLinkError('INVALID', 401, 'Lien de jeu introuvable ou invalide.', session.scope);
  if (tokenRow.revoked_at !== null) throw new MagicLinkError('REVOKED', 410, 'Ce lien personnel a été clôturé.', session.scope);
  if (tokenRow.used_at !== null) {
    throw new MagicLinkError('USED', 410, 'Ce lien personnel a déjà été utilisé pour cette partie.', session.scope);
  }
  if (new Date(tokenRow.expires_at).getTime() <= now.getTime()) {
    throw new MagicLinkError('EXPIRED', 410, 'Ce lien personnel a expiré.', session.scope);
  }
  return tokenRow;
}

/** Mark the token used and revoke the player's other live links for the same game (end of their game). */
export async function consumePlayToken(tokenRow: MagicLinkToken, now: Date, transaction: Transaction): Promise<void> {
  tokenRow.used_at = now;
  await tokenRow.save({ transaction });
  await MagicLinkToken.update({ revoked_at: now }, {
    where: {
      id: { [Op.ne]: tokenRow.id },
      discord_id: tokenRow.discord_id,
      scope: tokenRow.scope,
      target_id: tokenRow.target_id,
      revoked_at: { [Op.is]: null },
    },
    transaction,
  });
}

/**
 * Credit a solved web enigma: coins (Mario Party) or the bracket bonus die (Île aux Défis), the found
 * flag, stats and the winners list. Saves `joueur` and `plateau` in the caller's transaction.
 */
export async function creditWebEnigmaWin(params: {
  plateau: Plateau;
  joueur: Joueur;
  reward: number;
  now: Date;
  transaction: Transaction;
}): Promise<{ rewardPieces: number; bonusDie: string | null }> {
  const { plateau, joueur, reward, now, transaction } = params;
  const ile = plateau.game_mode === 'ile_defis';
  const bracket = scheduleRewardBracket(now, resolvePlanning(plateau));
  let rewardPieces = 0;
  let bonusDie: string | null = null;
  if (ile) {
    bonusDie = bracket.bonusDie;
    joueur.mode_data = { ...joueur.mode_data, bonus_de: bonusDie };
  } else {
    rewardPieces = reward;
    joueur.pieces += rewardPieces;
    if (resolveSeasonConfig(plateau).events.enigmaBonusDice) {
      const marioDie = marioBonusDieFromTier(bracket.bonusDie);
      if (marioDie) {
        bonusDie = marioDie;
        joueur.de_bonus_enigme = marioDie;
      }
    }
  }
  joueur.a_trouve_enigme = true;
  joueur.stat_enigmes_trouvees += 1;
  await joueur.save({ transaction });

  if (!plateau.enigme_gagnants.some(g => g.discord_id === joueur.discord_id)) {
    const winner: JsonObject = ile
      ? { discord_id: joueur.discord_id, pieces: 0, tranche: bracket.tranche, bonus_de: bonusDie }
      : { discord_id: joueur.discord_id, pieces: rewardPieces, tranche: bracket.tranche, ...(bonusDie ? { bonus_de: bonusDie } : {}) };
    plateau.enigme_gagnants = [...plateau.enigme_gagnants, winner];
    await plateau.save({ transaction });
  }
  return { rewardPieces, bonusDie };
}

/** Participation coins of an unsolved but finished game (never in Île aux Défis). Saves `joueur`. */
export async function creditParticipation(plateau: Plateau, joueur: Joueur, reward: number, transaction: Transaction): Promise<number> {
  if (plateau.game_mode === 'ile_defis' || reward <= 0) return 0;
  joueur.pieces += reward;
  await joueur.save({ transaction });
  return reward;
}
