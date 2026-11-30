import { editReply } from '../discord/replies';
import { ids } from '../discord/custom-ids';
import cron from 'node-cron';
type ScheduledTask = ReturnType<typeof cron.schedule>;
import { ActionRowBuilder, ButtonBuilder, ButtonInteraction, ButtonStyle, Client, ModalBuilder, ModalSubmitInteraction, TextInputBuilder, TextInputStyle } from 'discord.js';
import { Joueur, Plateau } from '../db/models';
import { ChannelHost, alertChannel, announce, boardChannel, enigmaChannel, getChannel } from '../discord/channels';
import * as season from '../services/season';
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
import { endSeason } from './endgame';
import { triggerEnigmaEnd } from './enigma';
import { afterGameAction, withGameLock, withScheduledLock } from './transaction';
import { gameNow } from '../utils/clock';
import { parisClock } from '../utils/time';
import config = require('../config');

export { getChannel };
export const isSeasonActive = season.isSeasonActive;
type CronClient = ChannelHost & Client;

const MAX_TIMEOUT_MS = 2_147_483_647;
const scheduledJobs: ScheduledTask[] = [];
const activeCommentaryTimers = new Set<NodeJS.Timeout>();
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
  for (const timer of activeCommentaryTimers) clearTimeout(timer);
  activeCommentaryTimers.clear();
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
async function username(client: ChannelHost, id: string): Promise<string> {
  if (!client.users) return `Joueur inconnu (ID: ${id})`;
  try { return (await client.users.fetch(id)).username; }
  catch (error) {
    console.warn(`[WARN] Utilisateur ${id} introuvable :`, error);
    return `Joueur inconnu (ID: ${id})`;
  }
}

async function remindPlayers(client: ChannelHost, text: string): Promise<number> {
  const players = await Joueur.findAll({ where: { a_le_droit_de_jouer: true, auto_remind_turn: true } });
  await afterGameAction(async () => {
    let delivered = 0;
    for (const j of players) {
      try {
        const user = await client.users?.fetch(j.discord_id);
        await user?.send?.(text);
        delivered += 1;
      } catch (error) { console.warn(`[WARN] Rappel impossible pour ${j.discord_id} (MP fermés ?) :`, error); }
    }
    console.log(`[CRON] Rappel de fin de tour délivré à ${delivered}/${players.length} joueur(s).`);
  });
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

/** Bet day reminder before the bets close the board. */
export async function handleSaturday8hReminder(client: ChannelHost): Promise<void> {
  const plateau = await Plateau.findByPk(1);
  if (!season.canOpenBets(plateau) || plateau.mode_data.paris_ouverts === true) return;
  const planning = resolvePlanning(plateau);
  const delta = planning.bets.openHour - planning.bets.reminderHour;
  await remindPlayers(client, `⏰ **Rappel automatique** : Le tour en cours sur le plateau se termine dans ${formatHoursDelta(delta)} ! N'oublie pas de faire \`/jouer\` ! (Les paris commencent à ${formatHour(planning.bets.openHour, true)})`);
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
export async function handle17hTransition(client: CronClient): Promise<void> {
  const result = await season.dailyTransition();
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
    await afterGameAction(async () => {
      const channel = await enigmaChannel(client);
      if (channel) {
        await channel.send(publishPayload);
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
    await notifyLowStock(client, result.lowStock);
    return;
  }
  if (result.seasonOver) {
    await endSeason(client);
    return;
  }
  console.warn("[WARN] Aucune énigme programmée aujourd'hui : le plateau reste ouvert.");
  await announce(client, `${rolePing()}⚠️ **Aucune énigme n'a été programmée aujourd'hui !** Le plateau reste ouvert. N'oubliez pas d'utiliser \`/admin programmer_enigme\` demain.`);
  await notifyLowStock(client, result.lowStock);
}

/** Bet day opening (or MJ / catch-up): the board closes, bets on the Yoshi race open. */
export async function handleSaturday10hBets(client: ChannelHost, manual = false): Promise<boolean> {
  const { opened, ghosts, ghostAfterDays, planning } = await season.openBets();
  if (!opened) return false;
  await announceGhosts(client, ghosts, ghostAfterDays);
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(season.BET_RUNNERS.map((name, index) =>
    new ButtonBuilder().setCustomId(ids.bet.encode(index)).setLabel(`Parier sur ${name}`).setStyle(ButtonStyle.Primary)));
  const dayUpper = formatWeekday(planning.bets.day).toUpperCase();
  const closeLabel = formatHour(planning.bets.closeHour, true);
  await announce(client, {
    content: `${rolePing()}🏇 **LES PARIS DU ${dayUpper} SONT OUVERTS !${manual ? ' (Action manuelle du MJ)' : ''}** 🏇\n\nMisez sur votre Yoshi favori ! Le système fonctionne comme les prédictions Twitch : le pot total sera partagé entre les gagnants proportionnellement à leur mise.\n\n*Vous avez jusqu'à ${closeLabel} pour parier (Max 30 pièces). Un ticket gratuit de 3 pièces est offert à tous !*`,
    components: [row],
  });
  return true;
}

/** Catch-up for missed bet opening (restart or /admin start during the configured bet window). */
export async function catchUpSaturdayBets(client: ChannelHost, now?: Date): Promise<boolean> {
  const planning = resolvePlanning(await Plateau.findByPk(1));
  if (!season.isSaturdayBetsWindow(now, planning)) return false;
  return handleSaturday10hBets(client);
}

function pause(ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(() => { activeCommentaryTimers.delete(timer); resolve(); }, ms);
    timer.unref();
    activeCommentaryTimers.add(timer);
  });
}
/** Bet day closing: payouts are committed first; the race commentary only follows. */
export async function handleSaturday21hBetsResult(client: ChannelHost, pauseMs = 3000): Promise<void> {
  const result = await season.settleBets();
  if (!result) return;
  await afterGameAction(async () => {
    const channel = await boardChannel(client);
    if (!channel) { console.warn('[WARN] Paris réglés, salon indisponible pour la course.'); return; }
    let message = `🏆 **${result.winner.toUpperCase()} REMPORTE LA COURSE !** 🏆\n\n`;
    for (const p of result.payouts) message += `<@${p.discord_id}> gagne **${p.gain} pièces** (Mise: ${p.stake}) ! *(Total: ${p.balance} 🪙)*\n`;
    message += result.payouts.length
      ? `\n*Pot total de ${result.pot} pièces partagé entre les gagnants !*`
      : `*Personne n'a parié sur ${result.winner}... Le pot de ${result.pot} pièces est perdu ! 🤖💰*`;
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
}

/** Black market day (or MJ): no enigma, the board opens with the black market. */
export async function handleSunday11hBlackMarket(client: CronClient, manual = false): Promise<boolean> {
  const result = await season.openBlackMarket();
  if (!result.opened) return false;
  if (result.seasonOver) {
    await endSeason(client);
    return true;
  }
  await announce(client, `${rolePing()}🛍️ **LE MARCHÉ NOIR EST OUVERT !${manual ? ' (Action manuelle du MJ)' : ''}** 🛍️\nLe plateau est déverrouillé, aucune énigme aujourd'hui. Les boutiques proposent des objets dévastateurs exclusifs ! Utilisez \`/jouer\` pour en profiter !`);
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
      await channel.send(`${rolePing()}💡 **Indice ${index} (${formatHour(hour)}) :** ${claimed.text}`);
      console.log(`[CRON] Indice ${index} publié.`);
    } catch (error) {
      console.warn(`[WARN] Indice ${index} non publié, remise en attente :`, error);
      await withScheduledLock('hint-rollback', () => season.unclaimHint(index))
        .catch(rollbackError => console.error(`[ERROR] Échec remise en attente indice ${index} :`, rollbackError));
    }
  });
}

export async function handlePari(interaction: ButtonInteraction): Promise<void> {
  if (!await season.betsOpen()) throw new GameRuleError('CLOSED', 'Les paris sont fermés !');
  const runner = ids.bet.decode(interaction.customId);
  const name = season.BET_RUNNERS[runner];
  if (!name) throw new GameRuleError('RUNNER', 'Coureur introuvable.');
  const amount = new TextInputBuilder().setCustomId('montant').setLabel('Montant du pari (Max 30, 3 offerts)').setStyle(TextInputStyle.Short).setRequired(true).setValue('3');
  await interaction.showModal(new ModalBuilder().setCustomId(ids.betModal.encode(runner)).setTitle(`Pari sur ${name}`)
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(amount)));
}

export async function handleModalPari(interaction: ModalSubmitInteraction): Promise<void> {
  const runner = ids.betModal.decode(interaction.customId);
  const amount = Number(interaction.fields.getTextInputValue('montant'));
  const { balance } = await season.placeBet(interaction.user.id, runner, amount);
  await editReply(interaction, { content: `Tu as parié **${amount} pièces** sur **${season.BET_RUNNERS[runner]}** ! *(Il te reste ${balance} 🪙)*` });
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
  schedule(expr.snapshotPurge, async () => {
    const deleted = await season.purgeOldSnapshots();
    if (deleted) console.log(`[CRON] ${deleted} anciens snapshots de tours supprimés.`);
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
export async function applyPlanningUpdate(client: CronClient, persist: () => Promise<GamePlanning>): Promise<GamePlanning> {
  return withGameLock('cron-rearm', async () => {
    const updated = await persist();
    initCronJobs(client, updated);
    return updated;
  }, true);
}

/** After a restart: re-arm pending timers, close an overdue enigma or publish missed hints, then catch up missed bets. */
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
  if (season.isSaturdayBetsWindow(now, planning)) {
    try {
      const opened = await withScheduledLock('restart', () => catchUpSaturdayBets(client, now));
      if (opened) console.log('[CRON] Redémarrage : ouverture des paris rattrapée.');
    } catch (error) {
      console.error('[ERROR] Redémarrage : rattrapage des paris :', error);
    }
  }
}
