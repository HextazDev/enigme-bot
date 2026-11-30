import { Client } from 'discord.js';
import { Joueur, Plateau } from '../../db/models';
import { assignCompetitionRanks } from '../../domain/history';
import { BONUS_STAR_IDS, BonusStarId, resolveSeasonConfig } from '../../domain/season-config';
import { Random } from '../../domain/types';
import { announce, buildPodiumAttachment } from '../../discord/channels';
import { PODIUM_MEDALS, computePodiumRanks } from '../../utils/canvas';
import { AnnounceOptions, SeasonEnd } from '../mode-interface';
import config = require('../../config');
import { record, strings, integer } from '../../domain/persisted';

const BONUS_STAR_ID_SET = new Set<string>(BONUS_STAR_IDS);

export const BONUS_REVEAL_DELAY_MS = 2500;
const defaultWait = (ms: number): Promise<void> => new Promise(resolve => {
  const timer = setTimeout(resolve, ms);
  timer.unref();
});

async function sendRevealStep(client: Client, content: string, label: string): Promise<void> {
  try {
    await announce(client, content);
  } catch (error) {
    console.warn(`[WARN] Annonce de fin de saison impossible (${label}) :`, error);
  }
}

type Stat = 'stat_cases_chance' | 'stat_cases_malchance' | 'stat_cases_avancees' | 'stat_enigmes_trouvees' | 'stat_objets_utilises';
export interface BonusStar { id: BonusStarId; name: string; desc: string; stat: Stat; lowest?: boolean }
export const BONUS_STARS: readonly BonusStar[] = [
  { id: 'chance', name: 'Étoile de la Chance 🍀', desc: 'pour avoir atterri sur le plus de cases Chance ou Bleues', stat: 'stat_cases_chance' },
  { id: 'malchance', name: 'Étoile de la Malchance 🌩️', desc: 'pour avoir atterri sur le plus de cases Malchance, Rouges ou Bowser', stat: 'stat_cases_malchance' },
  { id: 'voyageur', name: 'Étoile du Grand Voyageur 🏃', desc: 'pour avoir le plus avancé sur le plateau', stat: 'stat_cases_avancees' },
  { id: 'paresseux', name: 'Étoile du Paresseux 🐢', desc: 'pour avoir le moins avancé sur le plateau', stat: 'stat_cases_avancees', lowest: true },
  { id: 'genie', name: 'Étoile du Génie 🧠', desc: "pour avoir résolu le plus d'énigmes", stat: 'stat_enigmes_trouvees' },
  { id: 'acheteur', name: "Étoile de l'Acheteur Compulsif 🎒", desc: "pour avoir utilisé le plus d'objets", stat: 'stat_objets_utilises' },
];

/**
 * Only non-ghost players with a strictly positive score (> 0) are eligible,
 * preventing ghosts (SEC-01) and inert 0-step accounts from winning bonus stars.
 * Every tied eligible player shares the star.
 */
export function bonusWinners(players: Joueur[], star: BonusStar): Joueur[] {
  const candidates = players.filter(p => !p.est_fantome && p[star.stat] > 0);
  if (!candidates.length) return [];
  const values = candidates.map(p => p[star.stat]);
  const target = star.lowest ? Math.min(...values) : Math.max(...values);
  return candidates.filter(p => p[star.stat] === target);
}

function formatMentions(ids: string[]): string {
  const mentions = ids.map(id => `<@${id}>`);
  if (mentions.length <= 1) return mentions[0] ?? '';
  return `${mentions.slice(0, -1).join(', ')} et ${mentions.at(-1)}`;
}

interface Summary {
  bonus: { id?: BonusStarId; name: string; desc: string; winners: string[] }[];
  podium: { discord_id: string; etoiles: number; pieces: number }[];
  maxTours?: number;
}

function compareMarioPlayers(a: Joueur, b: Joueur): number {
  return b.etoiles - a.etoiles || b.pieces - a.pieces || a.discord_id.localeCompare(b.discord_id);
}

export const endgame: SeasonEnd<Summary> = {
  parseSummary(value) {
    const data = record(value, 'résumé Mario');
    if (!Array.isArray(data.bonus) || !Array.isArray(data.podium)) throw new TypeError('Résumé Mario invalide');
    const maxTours = data.maxTours === undefined ? 30 : integer(data.maxTours, 'maxTours', 1);
    return {
      maxTours,
      bonus: data.bonus.map(raw => {
        const star = record(raw, 'étoile bonus');
        if (typeof star.name !== 'string' || typeof star.desc !== 'string') throw new TypeError('Étoile bonus invalide');
        const id = typeof star.id === 'string' && BONUS_STAR_ID_SET.has(star.id) ? (star.id as BonusStarId) : undefined;
        return { ...(id ? { id } : {}), name: star.name, desc: star.desc, winners: strings(star.winners, 'vainqueurs bonus') };
      }),
      podium: data.podium.map(raw => {
        const p = record(raw, 'podium');
        if (typeof p.discord_id !== 'string') throw new TypeError('Joueur du podium invalide');
        return { discord_id: p.discord_id, etoiles: integer(p.etoiles, 'étoiles'), pieces: integer(p.pieces, 'pièces') };
      }),
    };
  },
  async close(players, plateau, transaction, random: Random): Promise<Summary> {
    const seasonConfig = resolveSeasonConfig(plateau);
    const maxTours = seasonConfig.season.maxTours;
    const activePlayers = players.filter(p => !p.est_fantome);
    if (!activePlayers.length) return { bonus: [], podium: [], maxTours };
    const enabledSet = new Set(seasonConfig.season.enabledBonusStars);
    const pool = BONUS_STARS.filter(star => enabledSet.has(star.id));
    // Historical draw, kept as is: a comparator shuffle (not uniform) then the first categories.
    const picked = [...pool].sort(() => 0.5 - random()).slice(0, seasonConfig.season.bonusStarsCount);
    const bonus: Summary['bonus'] = [];
    const updated = new Set<Joueur>();
    for (const star of picked) {
      const winners = bonusWinners(activePlayers, star);
      for (const w of winners) {
        w.etoiles += 1;
        updated.add(w);
      }
      bonus.push({ id: star.id, name: star.name, desc: star.desc, winners: winners.map(w => w.discord_id) });
    }
    for (const p of updated) await p.save({ transaction });
    const podium = [...activePlayers].sort(compareMarioPlayers).slice(0, 3)
      .map(p => ({ discord_id: p.discord_id, etoiles: p.etoiles, pieces: p.pieces }));
    if (podium[0] && plateau.mode_data && typeof plateau.mode_data === 'object') {
      plateau.mode_data = { ...plateau.mode_data, last_winner_id: podium[0].discord_id };
    }
    return { bonus, podium, maxTours };
  },
  buildArchiveData(players, _plateau, summary) {
    const parsed = endgame.parseSummary(summary);
    const activePlayers = players.filter(p => !p.est_fantome);
    const sorted = [...activePlayers].sort(compareMarioPlayers);
    const rankedActive = assignCompetitionRanks(sorted, (a, b) => a.etoiles === b.etoiles && a.pieces === b.pieces)
      .map(({ item, rank, tied }) => ({ player: item, rank, tied }));
    return {
      rankedActive,
      winnerDiscordId: rankedActive[0]?.player.discord_id ?? null,
      bonusStars: parsed.bonus.map(b => ({
        ...(b.id ? { id: b.id } : {}),
        name: b.name,
        desc: b.desc,
        winners: [...b.winners],
      })),
    };
  },

  async announce(client: Client, raw: unknown, playerCount: number, options?: AnnounceOptions) {
    if (playerCount === 0) {
      await announce(client, "🏁 **FIN DE SAISON !** La saison a été clôturée. Aucun joueur n'a participé à cette session.");
      return;
    }
    const summary = endgame.parseSummary(raw);
    const maxTours = summary.maxTours ?? 30;
    if (!summary.podium.length) {
      await announce(client, `🏆 **FIN DU PLATEAU ${maxTours} TOURS !** 🏆\n\nAucun joueur actif n'a terminé cette saison : pas de podium ni de vainqueur.`);
      return;
    }
    const wait = options?.wait ?? defaultWait;
    if (summary.bonus.length > 0) {
      const introCount = summary.bonus.length === 1
        ? '1 étoile aléatoire va être distribuée'
        : `${summary.bonus.length} étoiles aléatoires vont être distribuées`;
      await sendRevealStep(client, `✨ **LE MOMENT DES ÉTOILES BONUS !** ✨\n\n${introCount} parmi plusieurs catégories…`, 'intro étoiles bonus');
      for (const star of summary.bonus) {
        await wait(BONUS_REVEAL_DELAY_MS);
        const award = star.winners.length
          ? `🏆 Décernée à : ${formatMentions(star.winners)} ! (+1 ⭐)`
          : '😔 Personne ne remporte cette étoile pour cette partie !';
        await sendRevealStep(client, `**${star.name}** (*${star.desc}*)\n${award}`, star.name);
      }
      await wait(BONUS_REVEAL_DELAY_MS);
    }
    const ranked = computePodiumRanks(summary.podium, 'mario_party');
    let podium = `🏆 **FIN DU PLATEAU ${maxTours} TOURS ! Voici le podium :** 🏆\n\n`;
    for (const item of ranked) {
      const tieTag = item.tied ? ' *(ex-æquo)*' : '';
      podium += `${PODIUM_MEDALS[item.rank]} <@${item.entry.discord_id}>${tieTag} avec ${item.entry.etoiles} ⭐ et ${item.entry.pieces} 🪙\n`;
    }
    const winner = summary.podium[0];
    if (winner && await giveWinnerRole(client, winner.discord_id)) {
      podium += `\n\n👑 Le titre exclusif de **Vainqueur d'une partie** a été attribué à <@${winner.discord_id}> !\nFélicitations pour cette victoire ! 🎉`;
    }

    const attachment = await buildPodiumAttachment(
      summary.podium,
      summary.bonus,
      client,
      { mode: 'mario_party', maxTours },
      options?.renderPodium,
    );
    await announce(client, attachment ? { content: podium, files: [attachment] } : podium);
  },
};

/** The role moves to the new winner. Failures are logged: the season is already closed. */
async function giveWinnerRole(client: Client, winnerId: string): Promise<boolean> {
  if (!config.guildId || !config.winnerRoleId) return false;
  try {
    const guild = await client.guilds.fetch(config.guildId);
    const role = await guild.roles.fetch(config.winnerRoleId);
    if (!role) { console.warn(`[WARN] Rôle vainqueur ${config.winnerRoleId} introuvable.`); return false; }
    const removed = new Set<string>();
    for (const member of role.members.values()) {
      if (member.id === winnerId) continue;
      await member.roles.remove(role);
      removed.add(member.id);
    }
    const previousWinner = await Plateau.findByPk(1).then(p => typeof p?.mode_data.last_winner_id === 'string' ? p.mode_data.last_winner_id : null).catch(() => null);
    if (previousWinner && previousWinner !== winnerId && !removed.has(previousWinner)) {
      const prevMember = await guild.members.fetch(previousWinner).catch(() => null);
      if (prevMember?.roles.cache.has(role.id)) await prevMember.roles.remove(role);
    }
    const member = await guild.members.fetch(winnerId);
    await member.roles.add(role);
    return true;
  } catch (error) {
    console.warn('[WARN] Attribution du rôle vainqueur impossible :', error);
    return false;
  }
}
