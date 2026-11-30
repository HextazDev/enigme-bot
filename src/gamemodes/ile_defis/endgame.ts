import { Client } from 'discord.js';
import { assignCompetitionRanks } from '../../domain/history';
import { announce, buildPodiumAttachment } from '../../discord/channels';
import { PODIUM_MEDALS, computePodiumRanks } from '../../utils/canvas';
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
      leaders: [...activePlayers].sort((a, b) => b.position - a.position || a.discord_id.localeCompare(b.discord_id)).slice(0, 3).map(p => ({ discord_id: p.discord_id, position: p.position })),
    };
  },
  buildArchiveData(players, _plateau, summary) {
    const parsed = endgame.parseSummary(summary);
    const activePlayers = players.filter(p => !p.est_fantome);
    const dragonOrder = new Map(parsed.dragonWinners.map((id, idx) => [id, idx]));
    const sorted = [...activePlayers].sort((a, b) => {
      const aDragon = dragonOrder.get(a.discord_id);
      const bDragon = dragonOrder.get(b.discord_id);
      if (aDragon !== undefined || bDragon !== undefined) {
        if (aDragon === undefined) return 1;
        if (bDragon === undefined) return -1;
        return aDragon - bDragon;
      }
      return b.position - a.position || a.discord_id.localeCompare(b.discord_id);
    });
    const rankedActive = assignCompetitionRanks(sorted, (a, b) => {
      const aDragon = dragonOrder.has(a.discord_id);
      const bDragon = dragonOrder.has(b.discord_id);
      if (aDragon || bDragon) return aDragon === bDragon;
      return a.position === b.position;
    }).map(({ item, rank, tied }) => ({
      player: item,
      rank,
      tied,
      dragonWinner: dragonOrder.has(item.discord_id),
    }));
    return {
      rankedActive,
      winnerDiscordId: rankedActive[0]?.player.discord_id ?? null,
      bonusStars: [],
    };
  },
  async announce(client: Client, raw: unknown, playerCount: number, options?: AnnounceOptions) {
    const summary = endgame.parseSummary(raw);
    let message = "🏁 **FIN DE L'ÎLE AUX DÉFIS !** La saison est clôturée et le plateau est désormais verrouillé.";
    if (summary.dragonWinners.length) message += `\n\n🐉👑 **Vainqueur(s) du Dragon :** ${summary.dragonWinners.map(id => `<@${id}>`).join(', ')} !`;
    if (playerCount === 0) message += "\nAucun joueur n'a participé à cette session.";
    else if (summary.leaders.length) {
      const ranked = computePodiumRanks(summary.leaders, 'ile_defis');
      const lines = ranked.map(item => `${PODIUM_MEDALS[item.rank]} <@${item.entry.discord_id}>${item.tied ? ' *(ex-æquo)*' : ''} — case ${item.entry.position}`);
      message += `\n\n**Classement de la course :**\n${lines.join('\n')}`;
    }

    const attachment = playerCount > 0 && summary.leaders.length > 0
      ? await buildPodiumAttachment(
          summary.leaders,
          [],
          client,
          { mode: 'ile_defis', dragonWinners: summary.dragonWinners },
          options?.renderPodium,
        )
      : null;
    await announce(client, attachment ? { content: message, files: [attachment] } : message);
  },
};
