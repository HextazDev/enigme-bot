import { AttachmentBuilder, MessageCreateOptions } from 'discord.js';
import { Joueur, Plateau } from '../db/models';
import {
  BOARD_IMAGE_EXTENSION,
  BoardPlayer,
  PodiumBonusAward,
  PodiumEntry,
  PodiumRenderOptions,
  UserLookup,
  generateBoardImage,
  generatePodiumImage,
} from '../utils/canvas';
import config = require('../config');
import { afterGameAction } from '../game/transaction';

const PODIUM_RENDER_TIMEOUT_MS = 5000;
const DM_TIMEOUT_MS = 5000;

export interface Sendable { send(payload: string | MessageCreateOptions): Promise<unknown> }
/** Structural view of the Discord client: enough for crons and tests to provide a minimal fake. */
export interface ChannelHost {
  channels?: { fetch?(id: string): Promise<unknown>; cache?: { get(id: string): unknown } };
  users?: { fetch(id: string): Promise<{ username: string; send?(content: string): Promise<unknown> }> };
}
export interface DirectMessageOptions {
  logPrefix: string;
  warnLabel: string;
  timeoutMs?: number;
}
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  if (timeoutMs <= 0) return promise;
  promise.catch(() => {});
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
/**
 * Deliver a DM sequentially to each user with a bounded per-recipient timeout and isolated errors
 * so one closed DM (Discord 50007) or slow API call never blocks the remaining recipients.
 */
export async function sendDirectMessages(
  client: ChannelHost | null | undefined,
  userIds: readonly string[],
  content: string,
  options: DirectMessageOptions,
): Promise<number> {
  if (!userIds.length) return 0;
  const users = client?.users;
  if (!users) {
    console.warn(`[WARN] ${options.warnLabel} impossible (${userIds.length} destinataire(s)) : client.users indisponible.`);
    return 0;
  }
  const timeoutMs = options.timeoutMs ?? DM_TIMEOUT_MS;
  let delivered = 0;
  for (const discordId of userIds) {
    try {
      const ok = await withTimeout((async () => {
        const user = await users.fetch(discordId);
        if (!user?.send) {
          console.warn(`[WARN] ${options.warnLabel} impossible pour ${discordId} : méthode send indisponible.`);
          return false;
        }
        await user.send(content);
        return true;
      })(), timeoutMs, `Timeout envoi MP (${timeoutMs}ms)`);
      if (ok) delivered += 1;
    } catch (error) {
      console.warn(`[WARN] ${options.warnLabel} impossible pour ${discordId} (MP fermés ?) :`, error);
    }
  }
  console.log(`[CRON] ${options.logPrefix} à ${delivered}/${userIds.length} joueur(s).`);
  return delivered;
}
function isSendable(value: unknown): value is Sendable {
  return !!value && typeof value === 'object' && typeof Reflect.get(value, 'send') === 'function';
}

/** Fetch a channel (the cache can be cold after a restart), falling back to the cache. */
export async function getChannel(client: ChannelHost | null | undefined, channelId: string | undefined): Promise<Sendable | null> {
  if (!client?.channels || !channelId) return null;
  const { channels } = client;
  let channel: unknown = null;
  if (typeof channels.fetch === 'function') {
    try { channel = await channels.fetch(channelId); }
    catch (error) { console.warn(`[WARN] Salon ${channelId} non récupérable, repli sur le cache :`, error); }
  }
  if (!isSendable(channel) && channels.cache && typeof channels.cache.get === 'function') channel = channels.cache.get(channelId);
  return isSendable(channel) ? channel : null;
}
export const boardChannel = (client: ChannelHost | null | undefined) => getChannel(client, config.boardChannelId);
export const enigmaChannel = (client: ChannelHost | null | undefined) => getChannel(client, config.enigmaChannelId);
export const alertChannel = (client: ChannelHost | null | undefined) => getChannel(client, config.alertChannelId || undefined);

/** Send to the board channel; a missing channel is logged, never fatal once the game state is committed. */
export async function announce(client: ChannelHost | null | undefined, payload: string | MessageCreateOptions): Promise<void> {
  await afterGameAction(async () => {
    const channel = await boardChannel(client);
    if (!channel) { console.warn('[WARN] Salon du plateau indisponible pour une annonce.'); return; }
    await channel.send(payload);
  });
}

/** Public message with a fresh board image, the focused player drawn on top. */
export async function announceWithBoard(client: ChannelHost & { users: unknown } | null, content: string, focusUserId: string, zone: string | null = null): Promise<void> {
  const plateau = await Plateau.findByPk(1);
  if (!plateau) throw new Error('Plateau introuvable pour le rendu');
  const state = structuredClone(plateau.get({ plain: true }));
  const players: BoardPlayer[] = (await Joueur.findAll()).map(p => structuredClone(p.get({ plain: true })))
    .sort((a, b) => Number(a.discord_id === focusUserId) - Number(b.discord_id === focusUserId));
  await afterGameAction(async () => {
    const channel = await boardChannel(client);
    if (!channel) { console.warn('[WARN] Salon du plateau indisponible pour une annonce.'); return; }
    const buffer = await generateBoardImage(players, state, client as Parameters<typeof generateBoardImage>[2], zone);
    await channel.send({ content, files: [new AttachmentBuilder(buffer, { name: `board.${BOARD_IMAGE_EXTENSION}` })] });
  });
}

/**
 * Render the end-of-season podium image with a bounded timeout and graceful text-only fallback
 * so Canvas or CDN failures never block the final announcement or winner role.
 */
export async function buildPodiumAttachment(
  entries: readonly PodiumEntry[],
  bonusStars: readonly PodiumBonusAward[],
  client: UserLookup,
  options: PodiumRenderOptions,
  renderPodium: typeof generatePodiumImage = generatePodiumImage,
  timeoutMs = PODIUM_RENDER_TIMEOUT_MS,
): Promise<AttachmentBuilder | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const renderPromise = renderPodium(entries, bonusStars, client, options);
    renderPromise.catch(() => {});
    const buffer = timeoutMs > 0
      ? await Promise.race([
          renderPromise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Timeout rendu podium (${timeoutMs}ms)`)), timeoutMs);
            timer.unref();
          }),
        ])
      : await renderPromise;
    return new AttachmentBuilder(buffer, { name: `podium.${BOARD_IMAGE_EXTENSION}` });
  } catch (error) {
    const label = options.mode === 'ile_defis' ? ' (Île aux Défis)' : '';
    console.warn(`[WARN] Génération de l'infographie podium${label} impossible, repli texte seul :`, error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
