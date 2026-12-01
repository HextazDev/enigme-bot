import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { announce, boardChannel, ChannelHost } from '../../discord/channels';
import { ids } from '../../discord/custom-ids';
import { formatHour, formatWeekday } from '../../domain/schedule';
import { at, GameRuleError, JsonObject, pick, Random } from '../../domain/types';
import { afterGameAction } from '../../game/transaction';
import {
  formatSaturdayReward,
  SaturdayEventDefinition,
  SaturdayReward,
  validateSaturdayReward,
} from '../event-interface';

export const YOSHI_RUNNERS: readonly string[] = Object.freeze([
  'Yoshi Vert',
  'Yoshi Rouge',
  'Yoshi Bleu',
  'Yoshi Jaune',
  'Yoshi Noir',
]);

export type YoshiRaceMode = 'bets' | 'event_ranking';

export interface YoshiRaceConfig extends JsonObject {
  mode: YoshiRaceMode;
  freeBet: number;
  maxBet: number;
  rankingRewards: [SaturdayReward, SaturdayReward, SaturdayReward];
}

export interface YoshiRaceState extends JsonObject {
  mode: YoshiRaceMode;
}

export interface BetPayout {
  discord_id: string;
  gain: number;
  stake: number;
  balance: number;
}

export interface YoshiBetsCloseSummary {
  mode: 'bets';
  winner: string;
  winnerIndex: number;
  pot: number;
  payouts: BetPayout[];
}

export interface YoshiRankingWinner {
  discord_id: string;
  rank: 1 | 2 | 3;
  runner: string;
  pieces: number;
  etoiles: number;
  totalPieces: number;
  totalEtoiles: number;
}

export interface YoshiRankingCloseSummary {
  mode: 'event_ranking';
  ranking: string[];
  rankingIndices: number[];
  rewards: [SaturdayReward, SaturdayReward, SaturdayReward];
  winners: YoshiRankingWinner[];
  participantCount: number;
}

export type YoshiRaceCloseSummary = YoshiBetsCloseSummary | YoshiRankingCloseSummary;

export const DEFAULT_YOSHI_RACE_CONFIG: YoshiRaceConfig = Object.freeze({
  mode: 'bets',
  freeBet: 3,
  maxBet: 30,
  rankingRewards: [
    { pieces: 15, etoiles: 0 },
    { pieces: 8, etoiles: 0 },
    { pieces: 4, etoiles: 0 },
  ] as [SaturdayReward, SaturdayReward, SaturdayReward],
});

const CONFIG_KEYS = new Set(['mode', 'freeBet', 'maxBet', 'rankingRewards']);
const activeCommentaryTimers = new Set<NodeJS.Timeout>();

function pause(ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(() => { activeCommentaryTimers.delete(timer); resolve(); }, ms);
    timer.unref();
    activeCommentaryTimers.add(timer);
  });
}

/** Clear any pending Yoshi race commentary timers during graceful shutdown. */
export function stopYoshiCommentaryTimers(): void {
  for (const timer of activeCommentaryTimers) clearTimeout(timer);
  activeCommentaryTimers.clear();
}

function failConfig(message: string): never {
  throw new GameRuleError('CONFIG', `Configuration yoshi_race invalide : ${message}`);
}

export function validateYoshiRaceConfig(raw: unknown): YoshiRaceConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    failConfig('la configuration doit être un objet.');
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!CONFIG_KEYS.has(key)) failConfig(`clé inconnue "${key}".`);
  }

  const modeRaw = obj.mode === undefined ? DEFAULT_YOSHI_RACE_CONFIG.mode : obj.mode;
  if (modeRaw !== 'bets' && modeRaw !== 'event_ranking') {
    failConfig(`mode inconnu "${String(modeRaw)}" (attendu 'bets' ou 'event_ranking').`);
  }

  const freeBet = obj.freeBet === undefined ? DEFAULT_YOSHI_RACE_CONFIG.freeBet : obj.freeBet;
  if (typeof freeBet !== 'number' || !Number.isSafeInteger(freeBet) || freeBet < 0 || freeBet > 100) {
    failConfig('freeBet doit être un entier entre 0 et 100.');
  }

  const maxBet = obj.maxBet === undefined ? DEFAULT_YOSHI_RACE_CONFIG.maxBet : obj.maxBet;
  if (typeof maxBet !== 'number' || !Number.isSafeInteger(maxBet) || maxBet < 1 || maxBet > 1000) {
    failConfig('maxBet doit être un entier entre 1 et 1000.');
  }
  if (maxBet < Math.max(1, freeBet)) {
    failConfig(`maxBet (${maxBet}) doit être supérieur ou égal à ${Math.max(1, freeBet)}.`);
  }

  let rankingRewards: [SaturdayReward, SaturdayReward, SaturdayReward] = [
    { ...DEFAULT_YOSHI_RACE_CONFIG.rankingRewards[0] },
    { ...DEFAULT_YOSHI_RACE_CONFIG.rankingRewards[1] },
    { ...DEFAULT_YOSHI_RACE_CONFIG.rankingRewards[2] },
  ];
  if (obj.rankingRewards !== undefined) {
    if (!Array.isArray(obj.rankingRewards) || obj.rankingRewards.length !== 3) {
      failConfig('rankingRewards doit contenir exactement 3 récompenses [1er, 2e, 3e].');
    }
    rankingRewards = [
      validateSaturdayReward(obj.rankingRewards[0], 'yoshi_race.rankingRewards[0]'),
      validateSaturdayReward(obj.rankingRewards[1], 'yoshi_race.rankingRewards[1]'),
      validateSaturdayReward(obj.rankingRewards[2], 'yoshi_race.rankingRewards[2]'),
    ];
  }

  return { mode: modeRaw, freeBet, maxBet, rankingRewards };
}

/** Fisher-Yates shuffle returning a complete unbiased ranking of the 5 Yoshi indices. */
export function drawYoshiRanking(random: Random = Math.random): number[] {
  const indices = YOSHI_RUNNERS.map((_, idx) => idx);
  for (let i = indices.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [indices[i], indices[j]] = [at(indices, j), at(indices, i)];
  }
  return indices;
}

export function minBetAmount(cfg: YoshiRaceConfig): number {
  return cfg.freeBet > 0 ? cfg.freeBet : 1;
}

export function isSuperSamediConfig(cfg: YoshiRaceConfig): boolean {
  return cfg.mode === 'event_ranking' && cfg.rankingRewards.some(r => r.etoiles > 0);
}

const MEDALS = ['🥇', '🥈', '🥉', '4️⃣', '5️⃣'] as const;

export const yoshiRaceEvent: SaturdayEventDefinition<YoshiRaceConfig, YoshiRaceState, YoshiRaceCloseSummary> = {
  id: 'yoshi_race',
  name: 'Course de Yoshis',
  emoji: '🏇',
  uiMode: 'discord',
  description: 'Course de 5 Yoshis : mode Paris classiques (pot partagé) ou mode Classement (choix gratuit, barème pièces/Étoile).',
  defaultConfig: structuredClone(DEFAULT_YOSHI_RACE_CONFIG),

  validateConfig: validateYoshiRaceConfig,

  async open({ players, config }) {
    for (const j of players) {
      j.pari_coureurId = null;
      j.pari_montant = 0;
    }
    return { state: { mode: config.mode } };
  },

  async close({ players, config, transaction, random }) {
    if (config.mode === 'bets') {
      const winnerIndex = YOSHI_RUNNERS.indexOf(pick(random, YOSHI_RUNNERS));
      const bettors = players.filter(j => j.pari_coureurId !== null);
      const pot = bettors.reduce((sum, j) => sum + j.pari_montant, 0);
      const winningStake = bettors
        .filter(j => j.pari_coureurId === winnerIndex)
        .reduce((sum, j) => sum + j.pari_montant, 0);
      const payouts: BetPayout[] = [];
      for (const j of bettors) {
        if (winningStake > 0 && j.pari_coureurId === winnerIndex) {
          const gain = Math.floor((j.pari_montant / winningStake) * pot);
          j.pieces += gain;
          payouts.push({ discord_id: j.discord_id, gain, stake: j.pari_montant, balance: j.pieces });
        }
        j.pari_coureurId = null;
        j.pari_montant = 0;
        await j.save({ transaction });
      }
      return {
        summary: {
          mode: 'bets',
          winner: at(YOSHI_RUNNERS, winnerIndex),
          winnerIndex,
          pot,
          payouts,
        },
      };
    }

    const rankingIndices = drawYoshiRanking(random);
    const ranking = rankingIndices.map(idx => at(YOSHI_RUNNERS, idx));
    const participants = players.filter(j => j.pari_coureurId !== null);
    const winners: YoshiRankingWinner[] = [];

    for (const j of participants) {
      const runnerIndex = j.pari_coureurId!;
      const rankPos = rankingIndices.indexOf(runnerIndex);
      if (rankPos >= 0 && rankPos < 3 && !j.est_fantome) {
        const reward = config.rankingRewards[rankPos]!;
        if (reward.pieces > 0 || reward.etoiles > 0) {
          j.pieces += reward.pieces;
          j.etoiles += reward.etoiles;
          winners.push({
            discord_id: j.discord_id,
            rank: (rankPos + 1) as 1 | 2 | 3,
            runner: at(YOSHI_RUNNERS, runnerIndex),
            pieces: reward.pieces,
            etoiles: reward.etoiles,
            totalPieces: j.pieces,
            totalEtoiles: j.etoiles,
          });
        }
      }
      j.pari_coureurId = null;
      j.pari_montant = 0;
      await j.save({ transaction });
    }

    winners.sort((a, b) => a.rank - b.rank);
    return {
      summary: {
        mode: 'event_ranking',
        ranking,
        rankingIndices,
        rewards: config.rankingRewards,
        winners,
        participantCount: participants.length,
      },
    };
  },

  async announceOpen(client: ChannelHost, { config, planning, manual, rolePing }) {
    const dayUpper = formatWeekday(planning.bets.day).toUpperCase();
    const closeLabel = formatHour(planning.bets.closeHour, true);

    if (config.mode === 'bets') {
      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        YOSHI_RUNNERS.map((name, index) =>
          new ButtonBuilder()
            .setCustomId(ids.bet.encode(index))
            .setLabel(`Parier sur ${name}`)
            .setStyle(ButtonStyle.Primary)),
      );
      const freeNote = config.freeBet > 0
        ? ` Un ticket gratuit de ${config.freeBet} pièce${config.freeBet > 1 ? 's' : ''} est offert à tous !`
        : '';
      await announce(client, {
        content: `${rolePing}🏇 **LES PARIS DU ${dayUpper} SONT OUVERTS !${manual ? ' (Action manuelle du MJ)' : ''}** 🏇\n\nMisez sur votre Yoshi favori ! Le système fonctionne comme les prédictions Twitch : le pot total sera partagé entre les gagnants proportionnellement à leur mise.\n\n*Vous avez jusqu'à ${closeLabel} pour parier (Max ${config.maxBet} pièces).${freeNote}*`,
        components: [row],
      });
      return;
    }

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      YOSHI_RUNNERS.map((name, index) =>
        new ButtonBuilder()
          .setCustomId(ids.saturdayYoshiPick.encode(index))
          .setLabel(`Choisir ${name}`)
          .setStyle(ButtonStyle.Success)),
    );
    const superBanner = isSuperSamediConfig(config) ? '🌟 **SUPER SAMEDI !** ' : '';
    const rewardsText = config.rankingRewards
      .map((r, i) => `${MEDALS[i]} **${i === 0 ? '1er' : `${i + 1}e`}** : ${formatSaturdayReward(r)}`)
      .join('\n');
    await announce(client, {
      content: `${rolePing}${superBanner}🏇 **COURSE DE YOSHIS (CLASSEMENT) DU ${dayUpper} !${manual ? ' (Action manuelle du MJ)' : ''}** 🏇\n\nChoisissez gratuitement votre Yoshi favori ! À **${closeLabel}**, le classement complet des 5 Yoshis sera tiré et récompensera le podium :\n${rewardsText}\n\n*Participation gratuite, 1 choix par joueur jusqu'à ${closeLabel}.*`,
      components: [row],
    });
  },

  async announceClose(client: ChannelHost, { summary, pauseMs = 3000 }) {
    await afterGameAction(async () => {
      const channel = await boardChannel(client);
      if (!channel) {
        console.warn('[WARN] Course de Yoshis réglée, salon indisponible pour la diffusion.');
        return;
      }

      let message: string;
      if (summary.mode === 'bets') {
        message = `🏆 **${summary.winner.toUpperCase()} REMPORTE LA COURSE !** 🏆\n\n`;
        for (const p of summary.payouts) {
          message += `<@${p.discord_id}> gagne **${p.gain} pièces** (Mise: ${p.stake}) ! *(Total: ${p.balance} 🪙)*\n`;
        }
        message += summary.payouts.length
          ? `\n*Pot total de ${summary.pot} pièces partagé entre les gagnants !*`
          : `*Personne n'a parié sur ${summary.winner}... Le pot de ${summary.pot} pièces est perdu ! 🤖💰*`;
      } else {
        message = `🏆 **CLASSEMENT FINAL DE LA COURSE DE YOSHIS !** 🏆\n\n`;
        for (let i = 0; i < summary.ranking.length; i += 1) {
          const rewardNote = i < 3 ? ` — ${formatSaturdayReward(summary.rewards[i]!)}` : '';
          message += `${MEDALS[i]} **${summary.ranking[i]}**${rewardNote}\n`;
        }
        message += '\n';
        if (summary.winners.length) {
          for (const w of summary.winners) {
            const gain = formatSaturdayReward({ pieces: w.pieces, etoiles: w.etoiles });
            message += `${MEDALS[w.rank - 1]} <@${w.discord_id}> (${w.runner}) remporte ${gain} ! *(Total: ${w.totalEtoiles} ⭐ · ${w.totalPieces} 🪙)*\n`;
          }
        } else {
          message += `*Aucun joueur n'a fini sur le podium (${summary.participantCount} participant(s)).*`;
        }
      }

      // Commentary runs outside the game lock: timers are tracked and cleared on shutdown.
      void (async () => {
        await channel.send('🏁 **LA COURSE DE YOSHIS COMMENCE !** 🏁');
        await pause(pauseMs);
        await channel.send('Les Yoshis sont dans le dernier virage...');
        await pause(pauseMs);
        await channel.send("C'est très serré !");
        await pause(pauseMs);
        await channel.send(message);
      })().catch(error => console.error('[ERROR] Annonce de la course :', error));
    });
  },

  jouerNotice(config, planning) {
    const day = formatWeekday(planning.bets.day);
    if (config.mode === 'event_ranking') {
      return `🏇 *C'est ${day} ! Il n'y a pas de lancer de dé aujourd'hui. Place à la Course de Yoshis (classement gratuit) !*`;
    }
    return `🎰 *C'est ${day} ! Il n'y a pas de lancer de dé aujourd'hui. Place aux paris sur la course de Yoshis !*`;
  },
};
