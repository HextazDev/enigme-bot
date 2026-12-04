import { editReply } from '../discord/replies';
import { ids } from '../discord/custom-ids';
import cron from 'node-cron';
type ScheduledTask = ReturnType<typeof cron.schedule>;
import { ActionRowBuilder, ButtonBuilder, ButtonInteraction, ButtonStyle, Client, MessageFlags, ModalBuilder, ModalSubmitInteraction, TextInputBuilder, TextInputStyle } from 'discord.js';
import { Joueur, Plateau } from '../db/models';
import { ChannelHost, alertChannel, announce, enigmaChannel, getChannel, sendDirectMessages } from '../discord/channels';
import * as season from '../services/season';
import * as saturday from '../services/saturday';
import * as quizService from '../services/quiz';
import { purgeOrphanMedia } from '../services/media';
import {
  DEFAULT_PLANNING,
  GamePlanning,
  cronExpressions,
  formatHour,
  formatHoursDelta,
  formatWeekday,
  hintHours,
  resolvePlanning,
} from '../domain/schedule';
import { GameRuleError } from '../domain/types';
import { requireEnigmaFormat } from '../enigmas/registry';
import { getActiveInteractions } from '../gamemodes/registry';
import { HomestretchEntry, formatHomestretchAnnouncement } from '../gamemodes/mario_party/homestretch';
import { resolveSaturdayState } from '../saturday/event-interface';
import { YOSHI_RUNNERS, minBetAmount, stopYoshiCommentaryTimers } from '../saturday/events/yoshi-race';
import { requireSaturdayEvent } from '../saturday/registry';
import { endSeason } from './endgame';
import { triggerEnigmaEnd } from './enigma';
import { sendEnigmaMessage } from './enigma-media';
import { RESTART_MAX_DELAY_MS, tickSeasonSchedule, tickSeasonScheduleIfDue } from './season-schedule';
import { afterGameAction, withGameLock, withScheduledLock } from './transaction';
import { gameNow } from '../utils/clock';
import { parisClock, parisDateKey } from '../utils/time';
import { announceDuelResolutions } from '../gamemodes/mario_party/duel-discord';
import config = require('../config');

export { getChannel };
export const isSeasonActive = season.isSeasonActive;
type CronClient = ChannelHost & Client;

const MAX_TIMEOUT_MS = 2_147_483_647;
const scheduledJobs: ScheduledTask[] = [];
let restartEnigmaTimer: NodeJS.Timeout | null = null;
function schedule(expression: string, callback: () => Promise<unknown>): void {
  scheduledJobs.push(cron.schedule(expression, () => withScheduledLock(`cron:${expression}`, callback)
    .catch(error => console.error('[ERROR] Tâche planifiée :', error)), { timezone: 'Europe/Paris', noOverlap: true }));
}
export function getScheduledJobCount(): number {
  return scheduledJobs.length;
}
function destroyScheduledJobs(): void {
  for (const job of scheduledJobs.splice(0)) void job.destroy();
}
export function stopCronJobs(): void {
  destroyScheduledJobs();
  stopYoshiCommentaryTimers();
}
export function stopRestartTimer(): void {
  if (restartEnigmaTimer) { clearTimeout(restartEnigmaTimer); restartEnigmaTimer = null; }
}

const rolePing = () => (config.roleEnigmeId ? `<@&${config.roleEnigmeId}> ` : '');
async function announceGhosts(client: ChannelHost, ghosts: string[], ghostAfterDays = 3): Promise<void> {
  for (const id of ghosts) {
    await announce(client, `👻 **<@${id}>** ne donne plus de nouvelles depuis ${ghostAfterDays} tours et s'est transformé(e) en fantôme ! Son personnage est maintenant bloqué jusqu'à son possible réveil.`);
  }
}
/** Dernière Ligne Droite entry (committed by the turn transition): public announcement, post-commit. */
export async function announceHomestretch(client: ChannelHost, entry: HomestretchEntry | null): Promise<void> {
  if (!entry) return;
  await announce(client, `${rolePing()}${formatHomestretchAnnouncement(entry, id => `<@${id}>`)}`);
  console.log(`[GAME] Dernière Ligne Droite annoncée au tour ${entry.tour}/${entry.maxTours} (${entry.recipients.length} coup(s) de pouce).`);
}
async function username(client: ChannelHost, id: string): Promise<string> {
  if (!client.users) return `Joueur inconnu (ID: ${id})`;
  try { return (await client.users.fetch(id)).username; }
  catch (error) {
    console.warn(`[WARN] Utilisateur ${id} introuvable :`, error);
    return `Joueur inconnu (ID: ${id})`;
  }
}

async function remindPlayers(client: ChannelHost, text: string): Promise<number> {
  const players = await Joueur.findAll({
    attributes: ['discord_id'],
    where: { a_le_droit_de_jouer: true, auto_remind_turn: true },
  });
  const ids = players.map(j => j.discord_id);
  if (ids.length) {
    await afterGameAction(() => sendDirectMessages(client, ids, text, {
      logPrefix: 'Rappel de fin de tour délivré',
      warnLabel: 'Rappel',
    }), { ordered: false });
  }
  return players.length;
}

/** Enigma day reminder before the end of the turn. */
export async function handle15hReminder(client: ChannelHost): Promise<void> {
  const plateau = await Plateau.findByPk(1);
  if (!season.isSeasonActive(plateau)) return;
  const planning = resolvePlanning(plateau);
  const delta = planning.enigma.publishHour - planning.enigma.reminderHour;
  await remindPlayers(client, `⏰ **Rappel automatique** : Le tour en cours sur le plateau se termine dans ${formatHoursDelta(delta)} ! N'oublie pas de faire \`/jouer\` !`);
}

/** Bet day reminder before the Saturday event closes the board. */
export async function handleSaturday8hReminder(client: ChannelHost): Promise<void> {
  const plateau = await Plateau.findByPk(1);
  if (!saturday.canOpenSaturdayEvent(plateau) || saturday.isSaturdayEventOpen(plateau)) return;
  if (resolveSaturdayState(plateau).lastCompletedDate === parisDateKey(gameNow())) return;
  const planning = resolvePlanning(plateau);
  const delta = planning.bets.openHour - planning.bets.reminderHour;
  await remindPlayers(client, `⏰ **Rappel automatique** : Le tour en cours sur le plateau se termine dans ${formatHoursDelta(delta)} ! N'oublie pas de faire \`/jouer\` ! (L'événement du ${formatWeekday(planning.bets.day)} commence à ${formatHour(planning.bets.openHour, true)})`);
}

async function notifyLowStock(client: ChannelHost, lowStock: season.LowStockAlert | null): Promise<void> {
  if (!lowStock) return;
  await afterGameAction(async () => {
    const channel = await alertChannel(client);
    if (!channel) {
      console.warn(`[WARN] Stock d'énigmes bas (${lowStock.remaining}/${lowStock.threshold}), salon d'alerte indisponible ou non configuré.`);
      return;
    }
    const mention = config.roleConcepteurEnigmeId
      ? `<@&${config.roleConcepteurEnigmeId}> `
      : config.mjUserId
        ? `<@${config.mjUserId}> `
        : '';
    const headline = lowStock.remaining === 0
      ? "🚨 **STOCK D'ÉNIGMES VIDE !**"
      : lowStock.reserveEmpty
        ? "🚨 **RÉSERVE EN STOCK VIDE !**"
        : "⚠️ **Stock d'énigmes bas !**";
    const details = lowStock.reserveEmpty && lowStock.remaining > 0
      ? `Aucune énigme n'était disponible pour aujourd'hui (**0** en réserve \`en_stock\`, **${lowStock.remaining}** planifiée(s) pour d'autres dates ; seuil d'alerte : **${lowStock.threshold}**).`
      : `Il reste **${lowStock.remaining}** énigme(s) disponible(s) en banque (seuil d'alerte : **${lowStock.threshold}**).`;
    await channel.send(
      `${mention}${headline}\n${details}`
      + '\nUtilisez `/admin banque ajouter` ou `/admin programmer_enigme` pour alimenter la réserve.',
    );
    console.log(`[CRON] Alerte stock bas envoyée (${lowStock.remaining}/${lowStock.threshold}${lowStock.reserveEmpty ? ', reserveEmpty=true' : ''}).`);
  });
}

/** Enigma publication time: publish the enigma and lock the board, or keep it open without enigma. */
export async function handle17hTransition(client: CronClient, now: Date = gameNow()): Promise<void> {
  const result = await season.dailyTransition(now);
  if (result.kind === 'skip') {
    console.log('[CRON] Transition quotidienne : aucune transition (saison en attente, terminée ou sans joueur).');
    return;
  }
  if (result.kind === 'end_season') {
    await endSeason(client);
    return;
  }
  const cfg = result.seasonConfig;
  const planning = result.planning;
  const maxTours = cfg.season.maxTours;
  const closeLabel = formatHour(planning.enigma.closeHour);
  const publishLabel = formatHour(planning.enigma.publishHour);
  await announceDuelResolutions(client, result.duels);
  await announceGhosts(client, result.ghosts, cfg.season.ghostAfterDays);
  if (result.kind === 'enigma') {
    const format = requireEnigmaFormat(result.enigmaType);
    const publishPayload = format.publish({
      enigmaId: result.enigmaId,
      titre: result.enigmaTitre,
      tour: result.tour,
      maxTours,
      payload: result.enigmaPayload,
      planning,
      rewards: result.rewards,
      rolePing: rolePing(),
      configOverride: result.enigmaConfigOverride,
    });
    const publishMedia = format.mediaPlan?.(result.enigmaPayload, 'publish') ?? null;
    await afterGameAction(async () => {
      const channel = await enigmaChannel(client);
      if (channel) {
        await sendEnigmaMessage(client, channel, publishPayload, publishMedia, `publication du tour ${result.tour}`);
      } else console.warn('[WARN] Salon énigme indisponible : énigme publiée en base uniquement.');
      let lock = `⏰ **Fin du tour de jeu !** Le plateau est maintenant verrouillé jusqu'à ${closeLabel} (résolution de l'énigme).\n`;
      if (result.forgotten.length) {
        lock += "\n⚠️ **Ils ont oublié de jouer aujourd'hui :**\n";
        for (const id of result.forgotten) lock += `- **${await username(client, id)}**\n`;
        lock += "\n*Tant pis pour eux ! N'hésitez pas à activer un rappel avec la commande `/settings` pour ne plus oublier votre tour.*";
      }
      await announce(client, lock);
      console.log(`[CRON] Énigme du Tour ${result.tour} publiée à ${publishLabel} (type=${result.enigmaType}).`);
    });
    await announceHomestretch(client, result.homestretch);
    await notifyLowStock(client, result.lowStock);
    return;
  }
  if (result.seasonOver) {
    await endSeason(client);
    return;
  }
  console.warn("[WARN] Aucune énigme programmée aujourd'hui : le plateau reste ouvert.");
  await announce(client, `${rolePing()}⚠️ **Aucune énigme n'a été programmée aujourd'hui !** Le plateau reste ouvert. N'oubliez pas d'utiliser \`/admin programmer_enigme\` demain.`);
  await announceHomestretch(client, result.homestretch);
  await notifyLowStock(client, result.lowStock);
}

/** Bet day opening (or MJ / catch-up): delegates to SaturdayEventRegistry orchestrator and announces post-commit. */
export async function handleSaturday10hBets(client: ChannelHost, manual = false, now: Date = gameNow()): Promise<boolean> {
  const result = await saturday.openSaturdayEvent({ now });
  if (!result.opened || !result.eventId || !result.config || !result.state) return false;
  await announceDuelResolutions(client, result.duels);
  await announceGhosts(client, result.ghosts, result.ghostAfterDays);
  if (result.fallbackAlert) {
    const alert = result.fallbackAlert;
    await afterGameAction(async () => {
      const channel = await alertChannel(client);
      const mention = config.mjUserId ? `<@${config.mjUserId}> ` : '';
      const text = `${mention}⚠️ **Repli automatique de l'événement du samedi (\`${alert.fromEventId}\` → \`${alert.toEventId}\`)**\n${alert.reason}`;
      if (channel) {
        await channel.send(text);
      } else {
        console.warn(`[WARN] Repli samedi (${alert.fromEventId} -> ${alert.toEventId}) : salon d'alerte indisponible.`);
      }
    });
  }
  const event = requireSaturdayEvent(result.eventId);
  const openCtx = {
    config: result.config,
    state: result.state,
    planning: result.planning,
    manual,
    rolePing: rolePing(),
    saturdayKey: result.saturdayKey,
  };
  await afterGameAction(() => event.announceOpen(client, openCtx));
  return true;
}

/** Catch-up for missed Saturday event opening (restart or /admin start during the configured window). */
export async function catchUpSaturdayBets(client: ChannelHost, now?: Date): Promise<boolean> {
  const planning = resolvePlanning(await Plateau.findByPk(1));
  if (!season.isSaturdayBetsWindow(now, planning)) return false;
  return handleSaturday10hBets(client, false, now);
}

/** Bet day closing: commits rewards first via SaturdayEventRegistry, then delegates post-commit announcement. */
export async function handleSaturday21hBetsResult(client: ChannelHost, pauseMs = 3000, now: Date = gameNow()): Promise<void> {
  const result = await saturday.closeSaturdayEvent({ now });
  if (!result) return;
  const event = requireSaturdayEvent(result.eventId);
  const closeCtx = {
    config: result.config,
    summary: result.summary,
    planning: result.planning,
    rolePing: rolePing(),
    pauseMs,
  };
  await afterGameAction(() => event.announceClose(client, closeCtx));
}

/** Nightly media purge (AUD-DATA-01, MEDIA-08): leaked files and unreferenced uploads past the retention. */
export async function handleMediaPurge(): Promise<void> {
  await purgeOrphanMedia();
}

/** Black market day (or MJ): no enigma, the board opens with the black market. */
export async function handleSunday11hBlackMarket(client: CronClient, manual = false): Promise<boolean> {
  const result = await season.openBlackMarket();
  if (!result.opened) return false;
  await announceDuelResolutions(client, result.duels);
  if (result.seasonOver) {
    await endSeason(client);
    return true;
  }
  await announce(client, `${rolePing()}🛍️ **LE MARCHÉ NOIR EST OUVERT !${manual ? ' (Action manuelle du MJ)' : ''}** 🛍️\nLe plateau est déverrouillé, aucune énigme aujourd'hui. Les boutiques proposent des objets dévastateurs exclusifs ! Utilisez \`/jouer\` pour en profiter !`);
  await announceHomestretch(client, result.homestretch);
  return true;
}

/** Publish a hint once: claimed atomically under lock, sent outside the lock, and unclaimed if Discord delivery fails. */
export async function publishHint(client: ChannelHost, index: 1 | 2 | 3): Promise<void> {
  const claimed = await season.claimHintDetails(index);
  if (!claimed) return;
  const hour = hintHours(claimed.planning)[index - 1]!;
  await afterGameAction(async () => {
    try {
      const channel = await enigmaChannel(client);
      if (!channel) throw new Error(`Salon énigme indisponible pour l'indice ${index}`);
      const body = claimed.text ?? '🖼️ Une nouvelle image est révélée dans la grille !';
      const text = `${rolePing()}💡 **Indice ${index} (${formatHour(hour)}) :** ${body}`;
      await sendEnigmaMessage(client, channel, text, claimed.media, `indice ${index}`);
      console.log(`[CRON] Indice ${index} publié.`);
    } catch (error) {
      console.warn(`[WARN] Indice ${index} non publié, remise en attente :`, error);
      await withScheduledLock('hint-rollback', () => season.unclaimHint(index))
        .catch(rollbackError => console.error(`[ERROR] Échec remise en attente indice ${index} :`, rollbackError));
    }
  });
}

export async function handlePari(interaction: ButtonInteraction): Promise<void> {
  const plateau = await Plateau.findByPk(1);
  const yoshiCfg = saturday.getActiveYoshiConfig(plateau);
  if (!yoshiCfg || yoshiCfg.mode !== 'bets') throw new GameRuleError('CLOSED', 'Les paris sont fermés !');
  const runner = ids.bet.decode(interaction.customId);
  const name = YOSHI_RUNNERS[runner];
  if (!name) throw new GameRuleError('RUNNER', 'Coureur introuvable.');
  const minAmt = minBetAmount(yoshiCfg);
  const label = yoshiCfg.freeBet > 0
    ? `Montant du pari (Max ${yoshiCfg.maxBet}, ${yoshiCfg.freeBet} offerts)`
    : `Montant du pari (${minAmt} à ${yoshiCfg.maxBet} pièces)`;
  const amount = new TextInputBuilder()
    .setCustomId('montant')
    .setLabel(label.slice(0, 45))
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setValue(String(minAmt));
  await interaction.showModal(new ModalBuilder().setCustomId(ids.betModal.encode(runner)).setTitle(`Pari sur ${name}`)
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(amount)));
}

export async function handleModalPari(interaction: ModalSubmitInteraction): Promise<void> {
  const runner = ids.betModal.decode(interaction.customId);
  const amount = Number(interaction.fields.getTextInputValue('montant'));
  const { balance } = await saturday.placeYoshiBet(interaction.user.id, runner, amount);
  await editReply(interaction, { content: `Tu as parié **${amount} pièces** sur **${YOSHI_RUNNERS[runner]}** ! *(Il te reste ${balance} 🪙)*` });
}

export async function handleYoshiPick(interaction: ButtonInteraction): Promise<void> {
  const runner = ids.saturdayYoshiPick.decode(interaction.customId);
  const { runnerName } = await saturday.pickYoshiRunner(interaction.user.id, runner);
  await afterGameAction(() => interaction.followUp({
    content: `🏇 Tu as choisi **${runnerName}** gratuitement pour la Course de Yoshis ! Résultat à la clôture.`,
    flags: MessageFlags.Ephemeral,
  }));
}

export async function handleQuizPlay(interaction: ButtonInteraction): Promise<void> {
  ids.saturdayQuizPlay.decode(interaction.customId);
  const issued = await quizService.issueSaturdayQuizMagicLink(interaction.user.id, gameNow());
  if (issued.alreadyCompleted) {
    const timeLabel = `${(issued.totalTimeMs / 1000).toFixed(1).replace('.', ',')}s`;
    const rankInfo = issued.provisionalStanding
      ? ` · Rang provisoire : **#${issued.provisionalStanding.rank}/${issued.provisionalStanding.totalCompleted}**${issued.provisionalStanding.tied ? ' *(ex-æquo)*' : ''}`
      : '';
    await afterGameAction(() => interaction.followUp({
      content: `🧠 Tu as déjà terminé ta manche du Grand Quiz ! Ton score : **${issued.score}/${issued.totalQuestions}** (${timeLabel})${rankInfo}. Verdict final à la clôture.`,
      flags: MessageFlags.Ephemeral,
    }));
    return;
  }

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setLabel('🧠 Ouvrir mon Grand Quiz')
      .setStyle(ButtonStyle.Link)
      .setURL(issued.url),
  );
  await afterGameAction(() => interaction.followUp({
    content: '🔐 **Ton lien personnel pour le Grand Quiz est prêt !**\nNe le partage pas : il est lié à ton compte et reste valable jusqu’à la clôture.',
    components: [row],
    flags: MessageFlags.Ephemeral,
  }));
}

export function initCronJobs(client: CronClient, planning: GamePlanning = DEFAULT_PLANNING): void {
  destroyScheduledJobs();
  const expr = cronExpressions(planning);
  schedule(expr.enigmaReminder, () => handle15hReminder(client));
  schedule(expr.betsReminder, () => handleSaturday8hReminder(client));
  schedule(expr.enigmaPublish, () => handle17hTransition(client));
  schedule(expr.hint1, () => publishHint(client, 1));
  schedule(expr.hint2, () => publishHint(client, 2));
  schedule(expr.hint3, () => publishHint(client, 3));
  schedule(expr.enigmaClose, () => triggerEnigmaEnd(client));
  schedule(expr.blackMarketOpen, () => handleSunday11hBlackMarket(client));
  schedule(expr.betsOpen, () => handleSaturday10hBets(client));
  schedule(expr.betsClose, () => handleSaturday21hBetsResult(client));
  // Scheduled season (#85): a minute tick rather than a long setTimeout, so it follows `/dev horloge`, survives
  // restarts and is not capped by MAX_TIMEOUT_MS. Idle cost: one indexed read, no log.
  // Registered without the lock wrapper: tickSeasonScheduleIfDue only takes the global lock when a step is due.
  scheduledJobs.push(cron.schedule('* * * * *', () => tickSeasonScheduleIfDue(client, gameNow())
    .catch(error => console.error('[ERROR] Tâche planifiée (programmation de saison) :', error)), { timezone: 'Europe/Paris', noOverlap: true }));
  schedule(expr.snapshotPurge, async () => {
    try {
      const deleted = await season.purgeOldSnapshots();
      if (deleted) console.log(`[CRON] ${deleted} anciens snapshots de tours supprimés.`);
    } catch (error) {
      // Independent housekeeping: a snapshot failure must not skip the media purge.
      console.error('[ERROR] Purge des snapshots de tours :', error);
    }
    await handleMediaPurge();
  });
}

/** Load persisted planning (falling back to DEFAULT_PLANNING on DB corruption) and arm all cron jobs under lock. */
export async function initCronJobsFromBoard(client: CronClient): Promise<GamePlanning> {
  return withScheduledLock('cron-init', async () => {
    let planning: GamePlanning = DEFAULT_PLANNING;
    try {
      const plateau = await Plateau.findByPk(1, { attributes: ['id', 'planning'] });
      planning = resolvePlanning(plateau);
    } catch (error) {
      console.error('[ERROR] Chargement du planning au démarrage impossible, repli sur le planning par défaut :', error);
    }
    initCronJobs(client, planning);
    return planning;
  });
}

/** Rebuild all cron jobs safely under the global lock (re-entrant inside interactions, queued outside). */
export async function rearmCronJobs(client: CronClient, planning: GamePlanning): Promise<void> {
  await withGameLock('cron-rearm', async () => {
    initCronJobs(client, planning);
  }, true);
}

/** Persist a new planning and immediately rearm cron jobs under a single global lock (prevents DB/cron ordering races). */
export async function applyPlanningUpdate(
  client: CronClient,
  persist: () => Promise<GamePlanning>,
  options: { wait?: boolean } = {},
): Promise<GamePlanning> {
  return withGameLock('cron-rearm', async () => {
    const updated = await persist();
    initCronJobs(client, updated);
    return updated;
  }, options.wait ?? true);
}

/** After a restart: re-arm pending timers, close overdue enigma/Saturday event or publish missed hints, then catch up missed Saturday opening. */
export async function resumeAfterRestart(client: CronClient, now: Date = gameNow()): Promise<void> {
  const plateau = await withScheduledLock('restart', async () => {
    let board = await Plateau.findByPk(1);
    if (!board) board = await Plateau.create({ id: 1, position_etoile: 1, pieges_actifs: [] });
    await getActiveInteractions(board).rearmTimers(client);
    return board;
  });
  const planning = resolvePlanning(plateau);
  if (plateau.enigme_status === 'active' && plateau.fin_enigme_timestamp) {
    const remaining = Number(plateau.fin_enigme_timestamp) - now.getTime();
    if (remaining <= 0) {
      console.log("[CRON] Redémarrage : l'énigme aurait dû se clôturer, clôture immédiate.");
      try {
        await withScheduledLock('restart', () => triggerEnigmaEnd(client));
      } catch (error) {
        console.error("[ERROR] Redémarrage : clôture de l'énigme :", error);
      }
    } else {
      console.log(`[CRON] Redémarrage : fin de l'énigme dans ${Math.floor(remaining / 60000)} minutes.`);
      stopRestartTimer();
      restartEnigmaTimer = setTimeout(() => {
        restartEnigmaTimer = null;
        withScheduledLock('restart', () => triggerEnigmaEnd(client)).catch(error => console.error("[ERROR] Clôture de l'énigme :", error));
      }, Math.min(remaining, MAX_TIMEOUT_MS));
      restartEnigmaTimer.unref();
      const { hour } = parisClock(now);
      const hours = hintHours(planning);
      for (const index of [1, 2, 3] as const) {
        if (hour >= hours[index - 1]!) {
          try {
            await withScheduledLock('restart', () => publishHint(client, index));
          } catch (error) {
            console.error(`[ERROR] Redémarrage : publication de l'indice ${index} :`, error);
          }
        }
      }
    }
  }
  if (saturday.isSaturdayEventOverdue(plateau, now, planning)) {
    console.log("[CRON] Redémarrage : l'événement du samedi aurait dû se clôturer, clôture immédiate.");
    try {
      await withScheduledLock('restart', () => handleSaturday21hBetsResult(client, 3000, now));
    } catch (error) {
      console.error("[ERROR] Redémarrage : clôture de l'événement du samedi :", error);
    }
  }
  if (season.isSaturdayBetsWindow(now, planning)) {
    try {
      const opened = await withScheduledLock('restart', () => catchUpSaturdayBets(client, now));
      if (opened) console.log('[CRON] Redémarrage : ouverture des paris rattrapée.');
    } catch (error) {
      console.error('[ERROR] Redémarrage : rattrapage des paris :', error);
    }
  }
  try {
    // A launch missed while offline starts now if late by <= 6h, otherwise fails as OVERDUE with an MJ alert.
    const step = await withScheduledLock('restart', () => tickSeasonSchedule(client, now, { maxDelayMs: RESTART_MAX_DELAY_MS }));
    if (step.kind !== 'idle') console.log(`[CRON] Redémarrage : programmation de saison traitée (${step.kind}).`);
  } catch (error) {
    console.error('[ERROR] Redémarrage : programmation de saison :', error);
  }
}
