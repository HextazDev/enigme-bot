import { AttachmentBuilder, Client } from 'discord.js';
import { announce } from '../../discord/channels';
import { BOARD_IMAGE_EXTENSION, computePodiumRanks, generatePodiumImage } from '../../utils/canvas';
import { AnnounceOptions, SeasonEnd } from '../mode-interface';
import { boardData } from './turn';
import { record, strings, integer } from '../../domain/persisted';

interface Summary { dragonWinners: string[]; leaders: { discord_id: string; position: number }[] }

export const endgame: SeasonEnd<Summary> = {
  parseSummary(value) {
    const data = record(value, 'résumé île');
    if (!Array.isArray(data.leaders)) throw new TypeError('Classement île invalide');
    return { dragonWinners: strings(data.dragonWinners, 'vainqueurs dragon'), leaders: data.leaders.map(raw => {
      const p = record(raw, 'classement île');
      if (typeof p.discord_id !== 'string') throw new TypeError('Joueur du classement invalide');
      return { discord_id: p.discord_id, position: integer(p.position, 'position', 1) };
    }) };
  },
  async close(players, plateau): Promise<Summary> {
    const activePlayers = players.filter(p => !p.est_fantome);
    return {
      dragonWinners: boardData(plateau).gagnants_dragon,
      leaders: [...activePlayers].sort((a, b) => b.position - a.position).slice(0, 3).map(p => ({ discord_id: p.discord_id, position: p.position })),
    };
  },
  async announce(client: Client, raw: unknown, playerCount: number, options?: AnnounceOptions) {
    const summary = endgame.parseSummary(raw);
    let message = "🏁 **FIN DE L'ÎLE AUX DÉFIS !** La saison est clôturée et le plateau est désormais verrouillé.";
    if (summary.dragonWinners.length) message += `\n\n🐉👑 **Vainqueur(s) du Dragon :** ${summary.dragonWinners.map(id => `<@${id}>`).join(', ')} !`;
    if (playerCount === 0) message += "\nAucun joueur n'a participé à cette session.";
    else if (summary.leaders.length) {
      const medals: Record<1 | 2 | 3, string> = { 1: '🥇', 2: '🥈', 3: '🥉' };
      const ranked = computePodiumRanks(summary.leaders, 'ile_defis');
      const lines = ranked.map(item => `${medals[item.rank]} <@${item.entry.discord_id}>${item.tied ? ' *(ex-æquo)*' : ''} — case ${item.entry.position ?? 1}`);
      message += `\n\n**Classement de la course :**\n${lines.join('\n')}`;
    }

    let attachment: AttachmentBuilder | null = null;
    if (playerCount > 0 && summary.leaders.length > 0) {
      const renderPodium = options?.renderPodium ?? generatePodiumImage;
      try {
        const buffer = await renderPodium(summary.leaders, [], client?.users ? client : null, {
          mode: 'ile_defis',
          dragonWinners: summary.dragonWinners,
        });
        attachment = new AttachmentBuilder(buffer, { name: `podium.${BOARD_IMAGE_EXTENSION}` });
      } catch (error) {
        console.warn('[WARN] Génération de l\'infographie podium (Île aux Défis) impossible, repli texte seul :', error);
      }
    }
    await announce(client, attachment ? { content: message, files: [attachment] } : message);
  },
};
