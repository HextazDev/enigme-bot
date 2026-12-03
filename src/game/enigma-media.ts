import { AttachmentBuilder, MessageCreateOptions } from 'discord.js';
import { ChannelHost, Sendable, alertChannel } from '../discord/channels';
import { EnigmaMediaPlan } from '../enigmas/format-interface';
import { mediaExtension, readMedia } from '../services/media';
import { renderRevealGrid } from '../utils/reveal-grid';
import config = require('../config');

async function alertMj(client: ChannelHost, context: string, text: string): Promise<void> {
  try {
    const channel = await alertChannel(client);
    if (!channel) {
      console.warn(`[WARN] Alerte média (${context}) : salon d'alerte indisponible ou non configuré.`);
      return;
    }
    const mention = config.mjUserId ? `<@${config.mjUserId}> ` : '';
    await channel.send(`${mention}${text}`);
  } catch (error) {
    console.warn(`[WARN] Alerte média (${context}) non délivrée :`, error);
  }
}

/** Discord rejected the request itself (4xx except rate limits): resending the same files would fail again. */
function isDiscordRequestRejected(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 429;
}

function withFiles(message: string | MessageCreateOptions, files: AttachmentBuilder[]): string | MessageCreateOptions {
  if (!files.length) return message;
  if (typeof message === 'string') return { content: message, files };
  return { ...message, files: [...(message.files ?? []), ...files] };
}

/**
 * Resolve a format media plan into Discord attachments (call after the SQL transaction, outside the lock).
 * A missing file never blocks the publication: it is skipped with a [WARN] and the MJ is alerted.
 * Attachment names are neutral (`enigme.png`, `grille-indice-2.png`…), never the opaque media id.
 */
export async function attachEnigmaMedia(
  client: ChannelHost,
  message: string | MessageCreateOptions,
  plan: EnigmaMediaPlan | null,
  context: string,
): Promise<string | MessageCreateOptions> {
  if (!plan) return message;
  const missing: string[] = [];
  const files: AttachmentBuilder[] = [];

  if (plan.kind === 'files') {
    for (const image of plan.images) {
      const loaded = await readMedia(image.id);
      if (!loaded) { missing.push(image.id); continue; }
      files.push(new AttachmentBuilder(loaded.data, { name: `${image.name}.${mediaExtension(loaded.mime)}` }));
    }
  } else {
    const buffers = await Promise.all(plan.imageIds.map(async (id, idx) => {
      // Hidden grid images are never read: nothing secret ever enters the rendering pipeline.
      if (idx >= plan.revealed) return null;
      const loaded = await readMedia(id);
      if (!loaded) missing.push(id);
      return loaded?.data ?? null;
    }));
    files.push(new AttachmentBuilder(await renderRevealGrid(buffers, plan.revealed), { name: `${plan.name}.png` }));
  }

  if (missing.length) {
    console.warn(`[WARN] ${missing.length} média(s) introuvable(s) lors de : ${context}. Publication sans ces fichiers.`);
    await alertMj(
      client,
      context,
      `⚠️ **Média d'énigme introuvable** (${context}) : ${missing.length} fichier(s) n'ont pas pu être joints.`
      + "\nLe message a été publié sans eux. Vérifie le dossier des médias ou renvoie les fichiers depuis le back-office.",
    );
  }
  return withFiles(message, files);
}

/**
 * Send an enigma message with its stage media (after the SQL transaction, outside the lock).
 * If Discord rejects the attachments themselves (4xx, e.g. 40005 entity too large), the text is
 * republished without files and the MJ is alerted, so the enigma/hint/answer is never lost.
 * Network errors and rate limits are rethrown untouched: the caller decides (no duplicate message).
 */
export async function sendEnigmaMessage(
  client: ChannelHost,
  channel: Sendable,
  message: string | MessageCreateOptions,
  plan: EnigmaMediaPlan | null,
  context: string,
): Promise<void> {
  const withMedia = await attachEnigmaMedia(client, message, plan, context);
  try {
    await channel.send(withMedia);
  } catch (error) {
    if (withMedia === message || !isDiscordRequestRejected(error)) throw error;
    console.warn(`[WARN] Pièces jointes refusées par Discord (${context}), publication sans média :`, error);
    await channel.send(message);
    await alertMj(
      client,
      context,
      `⚠️ **Média d'énigme refusé par Discord** (${context}) : le message a été publié sans image.`
      + '\nRéduis le fichier ou exporte-le en JPEG depuis le back-office.',
    );
  }
}
