import { afterGameAction } from './transaction';
import { formatHour, resolvePlanning } from '../domain/schedule';
import { finishEnigma, diceLabel } from '../services/enigma';
import { ChannelHost, enigmaChannel } from '../discord/channels';
import config = require('../config');

/** Enigma close: close the enigma (committed first), then announce the answer and the winners. */
export async function triggerEnigmaEnd(client: ChannelHost): Promise<void> {
  const plateau = await finishEnigma();
  if (!plateau) return;
  const planning = resolvePlanning(plateau);
  const publishLabel = formatHour(planning.enigma.publishHour);
  const closeLabel = formatHour(planning.enigma.closeHour);
  await afterGameAction(async () => {
    const channel = await enigmaChannel(client);
    if (!channel) {
      console.warn('[WARN] Énigme clôturée, salon indisponible pour l’annonce.');
      return;
    }
    const ile = plateau.game_mode === 'ile_defis';
    let message = `⏰ **FIN DE L'ÉNIGME !** La bonne réponse était : **${plateau.enigme_reponse}**\n\n`;
    if (plateau.enigme_gagnants.length) {
      message += '🏆 **Gagnants :**\n';
      for (const g of plateau.enigme_gagnants) {
        const tranche = String(g.tranche);
        const dieRef = typeof g.bonus_de === 'string' ? g.bonus_de : tranche;
        message += ile ? `• <@${g.discord_id}> — **${diceLabel(dieRef, planning)}** (${tranche})\n` : `• <@${g.discord_id}> — **+${g.pieces} pièces** (${tranche})\n`;
      }
    } else message += "😢 *Personne n'a trouvé la réponse aujourd'hui...*\n";
    message += `\n🎲 **Le plateau est maintenant ouvert !** Vous pouvez utiliser \`/jouer\` jusqu'à ${publishLabel} demain.`;
    if (config.roleEnigmeId) message = `<@&${config.roleEnigmeId}>\n${message}`;
    await channel.send(message);
    console.log(`[CRON] Énigme terminée à ${closeLabel}, plateau ouvert.`);
  });
}
