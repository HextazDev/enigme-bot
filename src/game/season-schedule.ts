import { ChannelHost, alertChannel, announce, boardChannel } from '../discord/channels';
import { getMode } from '../gamemodes/registry';
import * as scheduleService from '../services/season-schedule';
import { ScheduleMutation, ScheduleNotice, ScheduleStep, SeasonScheduleInput, TickOptions } from '../services/season-schedule';
import { gameNow } from '../utils/clock';
import { formatParisDateTime } from '../utils/time';
import { describeLaunchedSeason, publishLaunchedSeason } from './season-launch';
import { afterGameAction, runBackgroundEffect, withGameLock } from './transaction';
import config = require('../config');

/** After a restart, a launch late by more than this fails as `OVERDUE` (never start a season hours or days late). */
export const RESTART_MAX_DELAY_MS = 6 * 60 * 60 * 1000;

const FAILURE_LABELS: Record<string, string> = {
  SEASON_ACTIVE: 'saison encore en cours',
  OVERDUE: 'bot hors ligne trop longtemps',
  INVALID_CONFIG: 'paramètres invalides',
  ERROR: 'erreur inattendue',
};

/** Mode and map names come from the registry only: the MJ never injects free text in public announcements. */
function describeTarget(modeId: string, mapId: string): string {
  const mode = getMode(modeId);
  if (!mode) return `**${modeId}** sur **${mapId}**`;
  const map = Object.hasOwn(mode.maps, mapId) ? mode.maps[mapId] : undefined;
  return `${mode.emoji} **${mode.name}** sur **${map?.name ?? mapId}**`;
}

/**
 * Send to the board channel, failing loudly so that a claim can be released (unlike `announce`). A missing client
 * (Discord gateway down) fails the same way: the schedule mutation stays committed, only its announcement is skipped.
 */
async function sendToBoard(client: ChannelHost | null | undefined, text: string): Promise<void> {
  const channel = await boardChannel(client);
  if (!channel) throw new Error('Salon du plateau indisponible');
  await channel.send(text);
}

function noticeText(notice: ScheduleNotice): string {
  const when = formatParisDateTime(notice.startsAt);
  const target = describeTarget(notice.modeId, notice.mapId);
  if (notice.kind === 'cancelled') return `🗓️ **Lancement de la prochaine saison annulé.** Le lancement prévu le ${when} n'aura pas lieu : une nouvelle date sera annoncée.`;
  if (notice.kind === 'rescheduled') return `📅 **Changement de programme !** La prochaine saison commence le **${when}** : ${target}.`;
  return `📅 **La prochaine saison commence le ${when}** : ${target}. Soyez prêts pour le premier tour !`;
}

/** Publish a schedule notice after commit; a failed delivery releases the `announced_at` claim, never the schedule. */
async function publishNotice(client: ChannelHost | null | undefined, notice: ScheduleNotice | null, awaitAnnounce: boolean): Promise<void> {
  if (!notice) return;
  const present = async () => {
    try {
      await sendToBoard(client, noticeText(notice));
      console.log(`[ADMIN] Annonce de programmation de saison publiée (#${notice.scheduleId}, ${notice.kind}).`);
    } catch (error) {
      console.warn(`[WARN] Annonce de programmation de saison non publiée (#${notice.scheduleId}, ${notice.kind}) :`, error);
      if (notice.claimedAt) {
        await scheduleService.releaseScheduleClaim(notice.scheduleId, 'announced_at', notice.claimedAt)
          .catch(releaseError => console.error(`[ERROR] Libération de l'annonce de programmation #${notice.scheduleId} :`, releaseError));
      }
    }
  };
  if (awaitAnnounce) await afterGameAction(present);
  else runBackgroundEffect(present);
}

interface AnnounceOptions { now?: Date; awaitAnnounce?: boolean }

/** Create the pending schedule then announce it publicly (no role ping). */
export async function scheduleSeasonAndAnnounce(client: ChannelHost | null | undefined, input: SeasonScheduleInput, actorId: string, options: AnnounceOptions = {}): Promise<ScheduleMutation> {
  const mutation = await scheduleService.scheduleSeason(input, actorId, options.now ?? gameNow());
  console.log(`[ADMIN] Saison programmée (#${mutation.schedule.id}, ${input.modeId}/${input.variantId}/${input.mapId}, preset=${mutation.schedule.seasonConfig?.preset ?? '?'}) par ${actorId}.`);
  await publishNotice(client, mutation.notice, options.awaitAnnounce !== false);
  return mutation;
}

/** Update the pending schedule; a date or mode/map change publishes a correction, a rules-only change stays silent. */
export async function updateScheduledSeasonAndAnnounce(
  client: ChannelHost | null | undefined,
  id: number,
  input: SeasonScheduleInput,
  expectedUpdatedAt: Date | string,
  actorId: string,
  options: AnnounceOptions = {},
): Promise<ScheduleMutation> {
  const mutation = await scheduleService.updateScheduledSeason(id, input, expectedUpdatedAt, actorId, options.now ?? gameNow());
  console.log(`[ADMIN] Programmation de saison #${id} modifiée par ${actorId}.`);
  await publishNotice(client, mutation.notice, options.awaitAnnounce !== false);
  return mutation;
}

/** Cancel the pending schedule; publicly announced only if it had been announced. */
export async function cancelScheduledSeasonAndAnnounce(client: ChannelHost | null | undefined, id: number, actorId: string, options: AnnounceOptions = {}): Promise<ScheduleMutation> {
  const mutation = await scheduleService.cancelScheduledSeason(id, actorId, options.now ?? gameNow());
  reminderRetries.delete(id);
  console.log(`[ADMIN] Programmation de saison #${id} annulée par ${actorId}.`);
  await publishNotice(client, mutation.notice, options.awaitAnnounce !== false);
  return mutation;
}

/**
 * Retry budget of the J-1 reminder: one retry after a failed delivery, then give up (logged). Kept in memory on
 * purpose: a restart grants a fresh budget (at worst one more attempt), and entries are purged once the schedule is
 * reminded, cancelled, launched or failed.
 */
const reminderRetries = new Map<number, number>();

async function publishReminder(client: ChannelHost, step: Extract<ScheduleStep, { kind: 'reminder' }>): Promise<void> {
  const ping = config.roleEnigmeId ? `<@&${config.roleEnigmeId}> ` : '';
  const text = `⏰ ${ping}**Rappel : la nouvelle saison commence le ${formatParisDateTime(step.startsAt)}** : ${describeTarget(step.modeId, step.mapId)}. Rendez-vous sur le plateau avec \`/jouer\` !`;
  await afterGameAction(async () => {
    try {
      await sendToBoard(client, text);
      reminderRetries.delete(step.scheduleId);
      console.log(`[CRON] Rappel de lancement de saison publié (#${step.scheduleId}).`);
    } catch (error) {
      const retries = reminderRetries.get(step.scheduleId) ?? 0;
      if (retries >= 1) {
        reminderRetries.delete(step.scheduleId);
        console.warn(`[WARN] Rappel de lancement de saison #${step.scheduleId} abandonné après une nouvelle tentative :`, error);
        return;
      }
      reminderRetries.set(step.scheduleId, retries + 1);
      console.warn(`[WARN] Rappel de lancement de saison #${step.scheduleId} non publié, nouvelle tentative au prochain passage :`, error);
      await scheduleService.releaseScheduleClaim(step.scheduleId, 'reminder_sent_at', step.claimedAt)
        .catch(releaseError => console.error(`[ERROR] Remise en attente du rappel de saison #${step.scheduleId} :`, releaseError));
    }
  });
}

async function publishFailure(client: ChannelHost, step: Extract<ScheduleStep, { kind: 'failed' }>): Promise<void> {
  const when = formatParisDateTime(step.startsAt);
  console.warn(`[WARN] Lancement programmé de la saison #${step.scheduleId} en échec (${step.reason}).`);
  await afterGameAction(async () => {
    const channel = await alertChannel(client);
    const mention = config.mjUserId ? `<@${config.mjUserId}> ` : '';
    const text = `${mention}⚠️ **Lancement programmé de la saison impossible** (${FAILURE_LABELS[step.reason] ?? step.reason}, prévu le ${when}).\n${step.detail}\nAucune saison n'a été lancée ni arrêtée : reprogramme-la depuis le back-office.`;
    if (channel) await channel.send(text);
    else console.warn(`[WARN] Échec du lancement programmé #${step.scheduleId} (${step.reason}) : salon d'alerte indisponible.`);
  });
  if (step.wasAnnounced) {
    await announce(client, `⏳ **Le lancement de la saison prévu le ${when} est reporté.** Une nouvelle date sera annoncée.`);
  }
}

/**
 * Minute tick of the scheduled season (#85), shared by the cron, the restart catch-up and `/dev etape`: J-1 reminder,
 * then launch through the same reset + publication as a manual launch, or a failure alert. Runs under the game lock
 * (inherited from the cron / interaction, otherwise awaited) and publishes only after commit.
 */
export async function tickSeasonSchedule(client: ChannelHost, now: Date = gameNow(), options: TickOptions = {}): Promise<ScheduleStep> {
  return withGameLock('cron:season-schedule', async () => {
    const step = await scheduleService.claimSeasonScheduleStep(now, options);
    if (step.kind === 'launched' || step.kind === 'failed') reminderRetries.delete(step.scheduleId);
    if (step.kind === 'reminder') await publishReminder(client, step);
    else if (step.kind === 'failed') await publishFailure(client, step);
    else if (step.kind === 'launched') {
      console.log(`[CRON] Saison programmée #${step.scheduleId} lancée (${step.modeId}/${step.variantId}/${step.mapId}/preset=${step.seasonConfig.preset}).`);
      const launched = describeLaunchedSeason(step.modeId, step.variantId, step.mapId, step.star, step.seasonConfig);
      await publishLaunchedSeason(client, launched, now, { origin: 'scheduled' });
    }
    return step;
  }, true);
}

/**
 * Minute cron entry point: lock-free indexed read first, so that an idle minute never holds the global lock (a player
 * interaction at that instant would otherwise be refused as busy). The step itself is reread under the lock.
 */
export async function tickSeasonScheduleIfDue(client: ChannelHost, now: Date = gameNow()): Promise<ScheduleStep> {
  if (!(await scheduleService.isSeasonScheduleStepDue(now))) return { kind: 'idle' };
  return tickSeasonSchedule(client, now);
}
