import { AttachmentBuilder, MessageCreateOptions } from 'discord.js';
import { ChannelHost, alertChannel } from '../discord/channels';
import { EnigmaMediaPlan } from '../enigmas/format-interface';
import { mediaExtension, readMedia } from '../services/media';
import { renderRevealGrid } from '../utils/reveal-grid';
import config = require('../config');

async function alertMissingMedia(client: ChannelHost, context: string, missing: readonly string[]): Promise<void> {
  try {
    const channel = await alertChannel(client);
    if (!channel) {
      console.warn(`[WARN] Média manquant (${context}) : salon d'alerte indisponible ou non configuré.`);
      return;
    }
    const mention = config.mjUserId ? `<@${config.mjUserId}> ` : '';
    await channel.send(
      `${mention}⚠️ **Média d'énigme introuvable** (${context}) : ${missing.length} fichier(s) n'ont pas pu être joints.`
      + "\nLe message a été publié sans eux. Vérifie le dossier des médias ou renvoie les fichiers depuis le back-office.",
    );
  } catch (error) {
    console.warn(`[WARN] Alerte de média manquant (${context}) non délivrée :`, error);
  }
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
    await alertMissingMedia(client, context, missing);
  }
  return withFiles(message, files);
}
