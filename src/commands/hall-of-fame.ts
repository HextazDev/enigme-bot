import { ChatInputCommandInteraction, EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { ArchivedPlayerEntry, HallOfFameSummary, SeasonArchiveDTO } from '../domain/history';
import { GameRuleError } from '../domain/types';
import { afterGameAction } from '../game/transaction';
import { getMode } from '../gamemodes/registry';
import { getHallOfFame, getSeasonArchive } from '../services/history';
import { PODIUM_MEDALS } from '../utils/canvas';
import { mapConcurrent } from '../utils/concurrency';

const MAX_FIELD_CHARS = 1024;
const parisDateFormatter = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

export const data = new SlashCommandBuilder()
  .setName('hall_of_fame')
  .setDescription("Affiche le Hall of Fame des saisons passées ou le détail d'une saison.")
  .addIntegerOption(option =>
    option
      .setName('saison')
      .setDescription('Numéro de la saison à consulter en détail.')
      .setMinValue(1)
      .setRequired(false),
  );

function formatParisDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : parisDateFormatter.format(date);
}

function formatModeLabel(modeId: string): string {
  const mode = getMode(modeId);
  return mode ? `${mode.emoji} ${mode.name}` : modeId;
}

function formatMapLabel(modeId: string, mapId: string): string {
  const mode = getMode(modeId);
  return mode?.maps[mapId]?.name ?? mapId;
}

function joinLinesBounded(lines: string[], emptyFallback: string): string {
  if (!lines.length) return emptyFallback;
  const kept: string[] = [];
  let length = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const remaining = lines.length - i;
    const overflowNotice = `\n*… et ${remaining} autre(s).*`;
    const separator = kept.length ? 1 : 0;
    const isLast = i === lines.length - 1;
    const budget = isLast ? MAX_FIELD_CHARS : MAX_FIELD_CHARS - overflowNotice.length;
    if (length + separator + line.length > budget) {
      if (!kept.length) return `${line.slice(0, MAX_FIELD_CHARS - 1)}…`;
      return `${kept.join('\n')}${overflowNotice}`;
    }
    kept.push(line);
    length += separator + line.length;
  }
  return kept.join('\n');
}

async function resolvePlayerLabels(
  client: ChatInputCommandInteraction['client'],
  entries: ReadonlyArray<{ discord_id: string; username?: string | null }>,
): Promise<Map<string, string>> {
  const archivedById = new Map<string, string | null>();
  for (const entry of entries) {
    if (!archivedById.has(entry.discord_id) || entry.username) {
      archivedById.set(entry.discord_id, entry.username ?? null);
    }
  }
  const ids = [...archivedById.keys()];
  const pairs = await mapConcurrent(ids, 4, async id => {
    const cached = client.users?.cache?.get(id);
    if (cached?.username) return [id, cached.username] as const;
    try {
      const fetched = await client.users.fetch(id);
      if (fetched?.username) return [id, fetched.username] as const;
    } catch {
      // Former member or unreachable user: fall back cleanly to archived username or mention.
    }
    const archived = archivedById.get(id);
    return [id, archived || `<@${id}>`] as const;
  });
  return new Map(pairs);
}

function formatScore(entry: ArchivedPlayerEntry, gameMode: string): string {
  if (gameMode === 'ile_defis') {
    const dragon = entry.dragon_winner ? ' 🐉' : '';
    return `case ${entry.position}${dragon}`;
  }
  return `${entry.etoiles} ⭐ · ${entry.pieces} 🪙`;
}

function medalForRank(rank: number | null): string {
  if (rank === 1 || rank === 2 || rank === 3) return PODIUM_MEDALS[rank];
  return rank === null ? '👻' : `#${rank}`;
}

function buildSeasonDetailEmbed(archive: SeasonArchiveDTO, labels: Map<string, string>): EmbedBuilder {
  const label = (id: string) => labels.get(id) ?? `<@${id}>`;
  const dates = archive.started_at
    ? `${formatParisDate(archive.started_at)} → ${formatParisDate(archive.ended_at)}`
    : `Clôturée le ${formatParisDate(archive.ended_at)}`;

  const embed = new EmbedBuilder()
    .setTitle(`🏆 Hall of Fame — Saison #${archive.season_number}`)
    .setColor('#FFD700')
    .setDescription(
      `**Mode :** ${formatModeLabel(archive.game_mode)} (${archive.game_variant})\n`
      + `**Plateau :** ${formatMapLabel(archive.game_mode, archive.game_map)} · **Preset :** ${archive.config_summary.preset}\n`
      + `**Tours joués :** ${archive.tours_played}/${archive.config_summary.maxTours} · **Dates :** ${dates}`,
    );

  const podiumLines = archive.podium.map(entry => {
    const tie = entry.tied ? ' *(ex-æquo)*' : '';
    return `${medalForRank(entry.rank)} **${label(entry.discord_id)}**${tie} — ${formatScore(entry, archive.game_mode)}`;
  });
  embed.addFields({
    name: '🏅 Podium',
    value: joinLinesBounded(podiumLines, "*Aucun joueur actif n'a terminé sur le podium.*"),
  });

  if (archive.bonus_stars.length > 0) {
    const bonusLines = archive.bonus_stars.map(star => {
      const winners = star.winners.length
        ? star.winners.map(id => label(id)).join(', ')
        : '*Aucun vainqueur*';
      return `• **${star.name}** : ${winners}`;
    });
    embed.addFields({
      name: '✨ Étoiles Bonus',
      value: joinLinesBounded(bonusLines, '*Aucune étoile bonus distribuée.*'),
    });
  }

  const rankingLines = archive.rankings.map(entry => {
    const tie = entry.tied ? ' *(ex-æquo)*' : '';
    const ghostTag = entry.est_fantome ? ' *(fantôme)*' : '';
    return `${medalForRank(entry.rank)} ${label(entry.discord_id)}${tie}${ghostTag} — ${formatScore(entry, archive.game_mode)}`;
  });
  embed.addFields({
    name: `📊 Classement complet (${archive.rankings.length} joueur${archive.rankings.length > 1 ? 's' : ''})`,
    value: joinLinesBounded(rankingLines, '*Aucun participant.*'),
  });

  embed.setFooter({ text: 'Utilise /hall_of_fame sans option pour consulter le palmarès global.' });
  return embed;
}

function buildGlobalHallOfFameEmbed(hof: HallOfFameSummary, labels: Map<string, string>): EmbedBuilder {
  const label = (id: string) => labels.get(id) ?? `<@${id}>`;
  const embed = new EmbedBuilder()
    .setTitle(`🏆 Hall of Fame (${hof.totalSeasons} saison${hof.totalSeasons > 1 ? 's' : ''})`)
    .setColor('#FFD700')
    .setDescription('Palmarès cumulé des saisons archivées.');

  const topChampions = hof.champions.slice(0, 10);
  const championLines = topChampions.map((champ, idx) => {
    const prefix = idx < 3 ? PODIUM_MEDALS[(idx + 1) as 1 | 2 | 3] : `#${idx + 1}`;
    return `${prefix} **${label(champ.discord_id)}** — **${champ.wins}** victoire${champ.wins > 1 ? 's' : ''} · ${champ.podiums} podium${champ.podiums > 1 ? 's' : ''} · ${champ.totalStars} ⭐`;
  });
  embed.addFields({
    name: '👑 Champions cumulés',
    value: joinLinesBounded(championLines, '*Aucun champion classé pour le moment.*'),
  });

  const seasonLines = hof.recentSeasons.map(season => {
    const winner = season.winner_discord_id ? label(season.winner_discord_id) : '*Aucun vainqueur*';
    return `• **Saison #${season.season_number}** (${formatParisDate(season.ended_at)}) — ${formatModeLabel(season.game_mode)} (${formatMapLabel(season.game_mode, season.game_map)}, ${season.tours_played} tours) • 👑 ${winner}`;
  });
  embed.addFields({
    name: '📜 Saisons récentes',
    value: joinLinesBounded(seasonLines, '*Aucune saison archivée.*'),
  });

  embed.setFooter({ text: "Utilise /hall_of_fame saison:<numéro> pour le détail d'une saison." });
  return embed;
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const requestedSeason = interaction.options.getInteger('saison');

  if (requestedSeason !== null) {
    const archive = await getSeasonArchive(requestedSeason);
    if (!archive) {
      throw new GameRuleError('NOT_FOUND', `La saison #${requestedSeason} est introuvable dans le Hall of Fame.`);
    }
    await afterGameAction(async () => {
      const toResolve: Array<{ discord_id: string; username?: string | null }> = [
        ...archive.rankings.slice(0, 30),
        ...archive.bonus_stars.flatMap(star => star.winners.map(discord_id => ({ discord_id }))),
      ];
      const labels = await resolvePlayerLabels(interaction.client, toResolve);
      const embed = buildSeasonDetailEmbed(archive, labels);
      await interaction.editReply({ embeds: [embed] });
    }, { ordered: false });
    return;
  }

  const hof = await getHallOfFame({ recentLimit: 10 });
  if (hof.totalSeasons === 0) {
    await afterGameAction(
      () => interaction.editReply({ content: "🏆 Aucune saison n'a encore été archivée dans le Hall of Fame." }),
      { ordered: false },
    );
    return;
  }

  await afterGameAction(async () => {
    const toResolve: Array<{ discord_id: string; username?: string | null }> = [
      ...hof.champions.slice(0, 10).map(c => ({ discord_id: c.discord_id, username: c.username })),
      ...hof.recentSeasons
        .filter(s => s.winner_discord_id !== null)
        .map(s => ({ discord_id: s.winner_discord_id as string, username: s.winner_username })),
    ];
    const labels = await resolvePlayerLabels(interaction.client, toResolve);
    const embed = buildGlobalHallOfFameEmbed(hof, labels);
    await interaction.editReply({ embeds: [embed] });
  }, { ordered: false });
}
