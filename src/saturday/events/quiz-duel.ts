import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { Op } from 'sequelize';
import { QuizQuestion, QuizRun, QuizSession } from '../../db/models';
import { announce, boardChannel, ChannelHost } from '../../discord/channels';
import { ids } from '../../discord/custom-ids';
import { formatHour, formatWeekday } from '../../domain/schedule';
import { at, Random } from '../../domain/types';
import { afterGameAction } from '../../game/transaction';
import { formatSaturdayReward, SaturdayEventDefinition } from '../event-interface';
import {
  DEFAULT_QUIZ_DUEL_CONFIG,
  formatQuizDuelConfig,
  isQuizSuperSamediConfig,
  QuizDuelConfig,
  QuizDuelState,
  QuizSaturdayCloseSummary,
  resolveQuizArenaRanking,
  validateQuizDuelConfig,
} from './quiz-duel-config';
import { splitDiscordMessage } from './yoshi-race';

export {
  DEFAULT_QUIZ_DUEL_CONFIG,
  formatQuizDuelConfig,
  isQuizSuperSamediConfig,
  QuizDuelConfig,
  QuizDuelState,
  QuizSaturdayCloseSummary,
  resolveQuizArenaRanking,
  validateQuizDuelConfig,
} from './quiz-duel-config';

const MEDALS = ['🥇', '🥈', '🥉'] as const;

function pickQuestionIds(poolIds: number[], count: number, random: Random): number[] {
  const copy = [...poolIds];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [at(copy, j), at(copy, i)];
  }
  return copy.slice(0, count);
}

function formatDurationSec(ms: number): string {
  const sec = ms / 1000;
  return `${sec.toFixed(1).replace('.', ',')}s`;
}

export const quizDuelEvent: SaturdayEventDefinition<QuizDuelConfig, QuizDuelState, QuizSaturdayCloseSummary> = {
  id: 'quiz_duel',
  name: 'Grand Quiz',
  emoji: '🧠',
  uiMode: 'web',
  description: 'Grand Quiz FFA sur WebApp (lien magique) : mêmes questions chronométrées pour tous, podium à la clôture.',
  defaultConfig: structuredClone(DEFAULT_QUIZ_DUEL_CONFIG),

  validateConfig: validateQuizDuelConfig,
  formatConfigSummary: formatQuizDuelConfig,

  async open({ config, transaction, random, now, saturdayKey }) {
    const where = config.theme
      ? { statut: 'en_stock' as const, theme: config.theme }
      : { statut: 'en_stock' as const };
    const available = await QuizQuestion.findAll({
      attributes: ['id'],
      where,
      order: [['id', 'ASC']],
      transaction,
    });

    if (available.length < config.questionCount) {
      const scopeLabel = config.theme ? `le thème "${config.theme}"` : 'la banque QCM';
      return {
        status: 'fallback',
        fallbackEventId: 'yoshi_race',
        reason: `Banque QCM insuffisante dans ${scopeLabel} (${available.length}/${config.questionCount} questions en stock). Repli automatique vers la Course de Yoshis.`,
      };
    }

    const questionIds = pickQuestionIds(available.map(q => q.id), config.questionCount, random);
    // Drawn questions leave the stock: their answers are revealed to players, so they must not come back next Saturday.
    await QuizQuestion.update(
      { statut: 'archivee' },
      { where: { id: { [Op.in]: questionIds } }, transaction },
    );
    const session = await QuizSession.create({
      context_type: 'saturday_ffa',
      context_key: saturdayKey,
      question_ids: questionIds,
      config_snapshot: structuredClone(config),
      status: 'open',
      created_at: now,
    }, { transaction });

    return {
      state: {
        sessionId: session.id,
        questionCount: config.questionCount,
        theme: config.theme,
      },
    };
  },

  async close({ players, config, state, transaction }) {
    const sessionId = typeof state.sessionId === 'number' ? state.sessionId : null;
    if (sessionId === null) {
      return {
        summary: {
          sessionId: null,
          theme: config.theme,
          questionCount: config.questionCount,
          participantCount: 0,
          ranking: [],
          rewards: config.rankingRewards,
          piecesPerCorrectAnswer: config.piecesPerCorrectAnswer,
        },
      };
    }

    const session = await QuizSession.findByPk(sessionId, { transaction });
    if (session && session.status === 'open') {
      session.status = 'closed';
      await session.save({ transaction });
    }

    const runs = await QuizRun.findAll({
      where: { session_id: sessionId },
      transaction,
    });
    const playerMap = new Map(players.map(p => [p.discord_id, p]));
    const participants = runs.map(run => ({
      discordId: run.discord_id,
      score: run.score,
      totalTimeMs: run.total_time_ms,
      answeredCount: Array.isArray(run.answers) ? run.answers.length : 0,
      completed: run.completed,
      isGhost: playerMap.get(run.discord_id)?.est_fantome ?? true,
    }));

    const ranked = resolveQuizArenaRanking(participants, config);
    const rankingWithTotals: QuizSaturdayCloseSummary['ranking'] = [];

    for (const entry of ranked) {
      const joueur = playerMap.get(entry.discordId);
      if (!joueur || joueur.est_fantome) continue;
      if (entry.pieces > 0 || entry.etoiles > 0) {
        joueur.pieces += entry.pieces;
        joueur.etoiles += entry.etoiles;
        await joueur.save({ transaction });
      }
      rankingWithTotals.push({
        ...entry,
        totalPieces: joueur.pieces,
        totalEtoiles: joueur.etoiles,
      });
    }

    return {
      summary: {
        sessionId,
        theme: config.theme,
        questionCount: config.questionCount,
        participantCount: rankingWithTotals.length,
        ranking: rankingWithTotals,
        rewards: config.rankingRewards,
        piecesPerCorrectAnswer: config.piecesPerCorrectAnswer,
      },
    };
  },

  async announceOpen(client: ChannelHost, { config, planning, manual, rolePing }) {
    const dayUpper = formatWeekday(planning.bets.day).toUpperCase();
    const closeLabel = formatHour(planning.bets.closeHour, true);
    const superBanner = isQuizSuperSamediConfig(config) ? '🌟 **SUPER SAMEDI !** ' : '';
    const themeLine = config.theme ? `🎯 **Thème** : ${config.theme}\n` : '🎲 **Thème** : Aléatoire (toute la banque)\n';
    const rewardsText = config.rankingRewards
      .map((r, i) => `${MEDALS[i]} **${i === 0 ? '1er' : `${i + 1}e`}** : ${formatSaturdayReward(r)}`)
      .join('\n');
    const bonusLine = config.piecesPerCorrectAnswer > 0
      ? `\n🪙 *Bonus : +${config.piecesPerCorrectAnswer} pièce${config.piecesPerCorrectAnswer > 1 ? 's' : ''} par bonne réponse !*`
      : '';

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(ids.saturdayQuizPlay.encode(null))
        .setLabel('🧠 Jouer au Grand Quiz')
        .setStyle(ButtonStyle.Primary),
    );

    await announce(client, {
      content: `${rolePing}${superBanner}🧠 **GRAND QUIZ DU ${dayUpper} !${manual ? ' (Action manuelle du MJ)' : ''}** 🧠\n\n`
        + `${themeLine}⏱️ **Format** : **${config.questionCount} questions** · **${config.timePerQuestionSec}s** par question (mêmes questions pour tous, chrono serveur)\n\n`
        + `**Podium à ${closeLabel} :**\n${rewardsText}${bonusLine}\n\n`
        + `*Clique sur le bouton ci-dessous pour recevoir ton lien magique personnel en privé (valable jusqu'à ${closeLabel}).*`,
      components: [row],
    });
  },

  async announceClose(client: ChannelHost, { summary }) {
    await afterGameAction(async () => {
      const channel = await boardChannel(client);
      if (!channel) {
        console.warn('[WARN] Grand Quiz réglé, salon indisponible pour la diffusion.');
        return;
      }

      const themeSuffix = summary.theme ? ` — ${summary.theme}` : '';
      let message = `🏆 **RÉSULTATS DU GRAND QUIZ${themeSuffix.toUpperCase()} !** 🏆\n\n`;

      if (summary.ranking.length === 0) {
        message += `*Aucun participant n'a joué cette manche.*`;
      } else {
        for (const entry of summary.ranking) {
          const badge = entry.rank <= 3 ? MEDALS[entry.rank - 1]! : `#${entry.rank}`;
          const tieLabel = entry.tied ? ' *(ex-æquo)*' : '';
          const gainText = entry.pieces > 0 || entry.etoiles > 0
            ? ` → ${formatSaturdayReward({ pieces: entry.pieces, etoiles: entry.etoiles })}`
            : '';
          message += `${badge} <@${entry.discordId}>${tieLabel} — **${entry.score}/${entry.totalQuestions}** (${formatDurationSec(entry.effectiveTimeMs)})${gainText}\n`;
        }
        message += `\n*${summary.participantCount} participant${summary.participantCount > 1 ? 's' : ''} classé${summary.participantCount > 1 ? 's' : ''}.*`;
      }

      for (const chunk of splitDiscordMessage(message)) {
        await channel.send(chunk);
      }
    });
  },

  jouerNotice(_config, planning) {
    const day = formatWeekday(planning.bets.day);
    return `🧠 *C'est ${day} ! Il n'y a pas de lancer de dé aujourd'hui. Place au Grand Quiz sur la WebApp !*`;
  },
};
