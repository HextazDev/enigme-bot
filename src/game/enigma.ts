import { Enigme } from '../db/models';
import { afterGameAction } from './transaction';
import { formatHour, resolvePlanning } from '../domain/schedule';
import { getEnigmaFormat, requireEnigmaFormat } from '../enigmas/registry';
import { finishEnigma, diceLabel } from '../services/enigma';
import { ChannelHost, enigmaChannel } from '../discord/channels';
import config = require('../config');

/** Enigma close: close the enigma (committed first), then announce the answer and the winners via its registered format. */
export async function triggerEnigmaEnd(client: ChannelHost): Promise<void> {
  const plateau = await finishEnigma();
  if (!plateau) return;
  const activeEnigme = plateau.active_enigme_id !== null && plateau.active_enigme_id !== undefined
    ? await Enigme.findByPk(plateau.active_enigme_id)
    : null;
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
}
