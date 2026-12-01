import { afterGameAction } from './transaction';
import { formatHour, resolvePlanning } from '../domain/schedule';
import { getEnigmaFormat, requireEnigmaFormat } from '../enigmas/registry';
import { finishEnigmaWithDetails, diceLabel } from '../services/enigma';
import { ChannelHost, enigmaChannel } from '../discord/channels';
import config = require('../config');

/** Enigma close: close the enigma (committed first), then announce the answer and the winners via its registered format. */
export async function triggerEnigmaEnd(client: ChannelHost): Promise<void> {
  const closed = await finishEnigmaWithDetails();
  if (!closed) return;
  const { plateau, activeEnigme, notifyPlateauOpenIds } = closed;
  const planning = resolvePlanning(plateau);
  const closeLabel = formatHour(planning.enigma.closeHour);
  const format = (activeEnigme ? getEnigmaFormat(activeEnigme.type) : null) ?? requireEnigmaFormat('texte');
  const message = format.close({
    enigmaId: activeEnigme?.id ?? null,
    titre: activeEnigme?.titre ?? null,
    payload: activeEnigme?.payload ?? null,
    reponsePrincipale: activeEnigme?.reponse_principale ?? plateau.enigme_reponse ?? '',
    gagnants: plateau.enigme_gagnants,
    gameMode: plateau.game_mode,
    planning,
    roleEnigmeId: config.roleEnigmeId,
    diceLabel,
  });
  await afterGameAction(async () => {
    const channel = await enigmaChannel(client);
    if (!channel) {
      console.warn('[WARN] Énigme clôturée, salon indisponible pour l’annonce.');
      return;
    }
    await channel.send(message);
    console.log(`[CRON] Énigme terminée à ${closeLabel}, plateau ouvert.`);
  });
  if (notifyPlateauOpenIds.length && client.users) {
    const dmText = `🎲 **Le plateau est ouvert !** L'énigme de ${closeLabel} est terminée, tu peux maintenant jouer ton tour avec \`/jouer\` !`;
    await afterGameAction(async () => {
      let delivered = 0;
      for (const discordId of notifyPlateauOpenIds) {
        try {
          const user = await client.users?.fetch(discordId);
          if (user?.send) {
            await user.send(dmText);
            delivered += 1;
          }
        } catch (error) {
          console.warn(`[WARN] Alerte d'ouverture du plateau impossible pour ${discordId} (MP fermés ?) :`, error);
        }
      }
      console.log(`[CRON] Alerte d'ouverture du plateau délivrée à ${delivered}/${notifyPlateauOpenIds.length} joueur(s).`);
    }, { ordered: false });
  }
}
