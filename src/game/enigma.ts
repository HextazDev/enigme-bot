import { afterGameAction } from './transaction';
import { attachEnigmaMedia } from './enigma-media';
import { enigmaMediaPlan } from '../services/enigma';
import { formatHour, resolvePlanning } from '../domain/schedule';
import { getEnigmaFormat, requireEnigmaFormat } from '../enigmas/registry';
import { finishEnigmaWithDetails, diceLabel } from '../services/enigma';
import { ChannelHost, enigmaChannel, sendDirectMessages } from '../discord/channels';
import config = require('../config');

/** Enigma close: close the enigma (committed first), then announce the answer and notify opted-in players. */
export async function triggerEnigmaEnd(client: ChannelHost): Promise<void> {
  const closed = await finishEnigmaWithDetails();
  if (!closed) return;
  const { plateau, activeEnigme, notifyPlateauOpenIds, attempts } = closed;
  const planning = resolvePlanning(plateau);
  const closeLabel = formatHour(planning.enigma.closeHour);
  const format = (activeEnigme ? getEnigmaFormat(activeEnigme.type) : null) ?? requireEnigmaFormat('texte');
  const message = format.close({
    enigmaId: activeEnigme?.id ?? null,
    titre: activeEnigme?.titre ?? null,
    payload: activeEnigme?.payload ?? null,
    reponsePrincipale: activeEnigme?.reponse_principale ?? plateau.enigme_reponse ?? '',
    gagnants: plateau.enigme_gagnants,
    attempts,
    gameMode: plateau.game_mode,
    planning,
    roleEnigmeId: config.roleEnigmeId,
    diceLabel,
  });
  const closeMedia = activeEnigme ? enigmaMediaPlan(format, activeEnigme.payload, 'close') : null;

  let signalAnnouncementDone!: () => void;
  const announcementSettled = new Promise<void>(resolve => {
    signalAnnouncementDone = resolve;
  });

  let publicError: unknown = null;
  try {
    await afterGameAction(async () => {
      try {
        const channel = await enigmaChannel(client);
        if (!channel) {
          console.warn('[WARN] Énigme clôturée, salon indisponible pour l’annonce.');
          return;
        }
        await channel.send(await attachEnigmaMedia(client, message, closeMedia, "clôture de l'énigme"));
        console.log(`[CRON] Énigme terminée à ${closeLabel}, plateau ouvert.`);
      } finally {
        signalAnnouncementDone();
      }
    });
  } catch (error) {
    publicError = error;
    signalAnnouncementDone();
  }

  if (notifyPlateauOpenIds.length) {
    const dmText = `🎲 **Le plateau est ouvert !** L'énigme du jour s'est clôturée à ${closeLabel}, tu peux maintenant jouer ton tour avec \`/jouer\` !`;
    await afterGameAction(async () => {
      await announcementSettled;
      await sendDirectMessages(client, notifyPlateauOpenIds, dmText, {
        logPrefix: "Alerte d'ouverture du plateau délivrée",
        warnLabel: "Alerte d'ouverture du plateau",
      });
    }, { ordered: false });
  }

  if (publicError) throw publicError;
}
