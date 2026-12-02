import Link from 'next/link';
import { fetchHallOfFame } from '@/lib/bot-api';
import { formatSeasonDateRange, modeAccent } from '@/lib/format';
import { CrownIcon } from '@/components/Icons';
import { PlayerAvatar } from '@/components/PlayerAvatar';
import { PortalHeader } from '@/components/PortalHeader';
import { BotOfflineScreen } from '@/components/StatusScreens';

export const dynamic = 'force-dynamic';

export default async function HallOfFamePage() {
  const discordUrl = process.env.DISCORD_INVITE_URL?.trim() || undefined;

  let hof;
  try {
    hof = await fetchHallOfFame();
  } catch {
    return <BotOfflineScreen discordUrl={discordUrl} />;
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#0A0D14]">
      <PortalHeader active="hof" discordUrl={discordUrl} />
      <main className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-10 px-4 py-8 sm:px-8 sm:py-12">
        {/* Hero & Records */}
        <section className="flex flex-wrap items-end justify-between gap-8">
          <div className="min-w-[280px] flex-[1_1_360px]">
            <div className="lbl">
              {hof.totalSeasons} saison{hof.totalSeasons > 1 ? 's' : ''} terminée{hof.totalSeasons > 1 ? 's' : ''} ·{' '}
              {hof.uniquePlayers} joueur{hof.uniquePlayers > 1 ? 's' : ''} passé{hof.uniquePlayers > 1 ? 's' : ''} par le plateau
            </div>
            <h1 className="font-display m-0 mt-2.5 text-[72px] font-bold leading-[0.85] sm:text-[104px]">
              HALL OF <span className="text-[#F4C152]">FAME</span>
            </h1>
          </div>

          <div className="grid min-w-[280px] flex-[2_1_560px] grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="card-gold p-4">
              <div className="lbl text-[#C9A14A]">Étoiles en une saison</div>
              <div className="font-display mt-2 text-[48px] font-bold leading-none text-[#F4C152]">
                {hof.records.maxStarsInSeason?.value ?? '—'}
              </div>
              <div className="mt-1 text-[12px] text-[#A3ADBF]">
                {hof.records.maxStarsInSeason
                  ? `${hof.records.maxStarsInSeason.username} · saison ${hof.records.maxStarsInSeason.seasonNumber}`
                  : 'Aucun record'}
              </div>
            </div>
            <div className="card-surface p-4">
              <div className="lbl">Fortune max</div>
              <div className="font-display mt-2 text-[48px] font-bold leading-none">
                {hof.records.maxCoinsInSeason?.value ?? '—'}
              </div>
              <div className="mt-1 text-[12px] text-[#A3ADBF]">
                {hof.records.maxCoinsInSeason
                  ? `${hof.records.maxCoinsInSeason.username} · saison ${hof.records.maxCoinsInSeason.seasonNumber}`
                  : 'Aucun record'}
              </div>
            </div>
            <div className="card-surface p-4">
              <div className="lbl">Titres</div>
              <div className="font-display mt-2 text-[48px] font-bold leading-none">
                {hof.records.mostTitles?.value ?? '—'}
              </div>
              <div className="mt-1 text-[12px] text-[#A3ADBF]">
                {hof.records.mostTitles ? hof.records.mostTitles.username : 'Aucun titre'}
              </div>
            </div>
            <div className="card-surface p-4">
              <div className="lbl">Énigmes trouvées</div>
              <div className="font-display mt-2 text-[48px] font-bold leading-none">
                {hof.records.mostEnigmas?.value ?? '—'}
              </div>
              <div className="mt-1 text-[12px] text-[#A3ADBF]">
                {hof.records.mostEnigmas ? `${hof.records.mostEnigmas.username} · au total` : 'Aucun record'}
              </div>
            </div>
          </div>
        </section>

        {hof.seasons.length === 0 ? (
          <section className="card-surface p-10 text-center text-[15px] text-[#A3ADBF]">
            Aucune saison archivée pour le moment. Le premier podium apparaîtra ici dès la clôture de la saison en cours.
          </section>
        ) : (
          <>
            {/* Season cards with 3-step podiums */}
            <section className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
              {hof.seasons.map(s => {
                const accent = modeAccent(s.game_mode);
                const p1 = s.podium[0] ?? null;
                const p2 = s.podium[1] ?? null;
                const p3 = s.podium[2] ?? null;
                const isIsland = s.game_mode === 'ile_defis';
                const formatScore = (entry: NonNullable<typeof p1>) =>
                  isIsland
                    ? (entry.dragon_winner ? 'Dragon vaincu' : `case ${entry.position}`)
                    : `${entry.etoiles} ★`;

                return (
                  <article key={s.season_number} className="card-surface flex flex-col overflow-hidden">
                    <div className="flex items-center justify-between border-b border-[#1A202C] px-5.5 py-4.5">
                      <div>
                        <div className="font-display text-[30px] font-bold leading-none">
                          SAISON {s.season_number}
                        </div>
                        <div className="mt-1 text-[12px] text-[#8A94A8]">
                          {formatSeasonDateRange(s.started_at, s.ended_at)} · {s.tours_played} tours
                        </div>
                      </div>
                      <span className="inline-flex h-[26px] items-center gap-1.5 rounded-full border border-[#2E3849] px-2.5 text-[12px] font-semibold">
                        <span className="h-2 w-2 rounded-[2px]" style={{ backgroundColor: accent.color }} />
                        {accent.label}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 items-end gap-2.5 px-5.5 pt-6">
                      <div className="flex flex-col items-center gap-2">
                        {p2 ? (
                          <>
                            <PlayerAvatar username={p2.username || '2e'} avatarUrl={p2.avatarUrl} size={44} />
                            <div className="max-w-full truncate text-[13px] font-semibold">{p2.username || '2e'}</div>
                            <div className="flex h-[76px] w-full flex-col items-center justify-center rounded-t-[10px] bg-[#1A202C]">
                              <span className="font-display text-[30px] font-bold leading-none text-[#D5DBE6]">2</span>
                              <span className="text-[11px] text-[#A3ADBF]">{formatScore(p2)}</span>
                            </div>
                          </>
                        ) : null}
                      </div>

                      <div className="flex flex-col items-center gap-2">
                        {p1 ? (
                          <>
                            <CrownIcon size={22} className="text-[#F4C152]" />
                            <PlayerAvatar username={p1.username || '1er'} avatarUrl={p1.avatarUrl} size={58} ring="gold" />
                            <div className="max-w-full truncate text-[14px] font-bold">{p1.username || '1er'}</div>
                            <div className="flex h-[110px] w-full flex-col items-center justify-center rounded-t-[10px] border border-b-0 border-[#4A3B1A] bg-gradient-to-b from-[#F4C152]/22 to-[#F4C152]/5">
                              <span className="font-display text-[38px] font-bold leading-none text-[#F4C152]">1</span>
                              <span className="text-[11px]">{formatScore(p1)}</span>
                            </div>
                          </>
                        ) : null}
                      </div>

                      <div className="flex flex-col items-center gap-2">
                        {p3 ? (
                          <>
                            <PlayerAvatar username={p3.username || '3e'} avatarUrl={p3.avatarUrl} size={44} />
                            <div className="max-w-full truncate text-[13px] font-semibold">{p3.username || '3e'}</div>
                            <div className="flex h-[56px] w-full flex-col items-center justify-center rounded-t-[10px] bg-[#1A202C]">
                              <span className="font-display text-[26px] font-bold leading-none text-[#E0A273]">3</span>
                              <span className="text-[11px] text-[#A3ADBF]">{formatScore(p3)}</span>
                            </div>
                          </>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-1 flex-col gap-3 border-t border-[#232B3A] px-5.5 py-4">
                      <div className="flex min-h-[26px] flex-wrap gap-1.5">
                        {s.bonus_stars.length > 0 ? (
                          s.bonus_stars.map((b, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center rounded-lg bg-[#F4C152]/10 px-2.5 py-1 text-[12px] font-semibold text-[#F4C152]"
                            >
                              ★ {b.label.replace(/^Étoile (de la |du |de l')/i, '')} · {b.winnerNames.join(', ')}
                            </span>
                          ))
                        ) : (
                          <span className="text-[12px] text-[#8A94A8]">
                            {isIsland ? "Pas d'étoiles bonus sur l'Île" : 'Aucune étoile bonus attribuée'}
                          </span>
                        )}
                      </div>
                      <Link
                        href={`/hall-of-fame/${s.season_number}`}
                        className="mt-auto text-[13px] font-semibold text-[#45C8FF] no-underline hover:text-[#8BDDFF]"
                      >
                        Classement complet de la saison {s.season_number}
                      </Link>
                    </div>
                  </article>
                );
              })}
            </section>

            {/* Champions table */}
            <section className="card-surface overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#232B3A] px-6 py-5">
                <h2 className="font-display m-0 text-[32px] font-bold tracking-[0.02em]">LES PLUS TITRÉS</h2>
                <span className="text-[12px] text-[#8A94A8]">Toutes saisons confondues</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] border-collapse">
                  <thead>
                    <tr className="text-left">
                      <th className="lbl px-6 py-3">Joueur</th>
                      <th className="lbl px-2 py-3 text-right">Titres</th>
                      <th className="lbl px-2 py-3 text-right">Podiums</th>
                      <th className="lbl px-2 py-3 text-right">Étoiles cumulées</th>
                      <th className="lbl px-2 py-3 text-right">Étoiles bonus</th>
                      <th className="lbl px-6 py-3 text-right">Saisons</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hof.champions.map(c => (
                      <tr key={c.discord_id} className="border-t border-[#1A202C] hover:bg-[#171D29]/45">
                        <td className="px-6 py-3">
                          <Link
                            href={`/joueurs/${encodeURIComponent(c.discord_id)}`}
                            className="flex items-center gap-3 text-[#E8ECF4] no-underline hover:text-[#45C8FF]"
                          >
                            <PlayerAvatar username={c.username} avatarUrl={c.avatarUrl} size={36} />
                            <span className="text-[15px] font-semibold">{c.username}</span>
                          </Link>
                        </td>
                        <td className="px-2 py-3 text-right">
                          <span
                            className={`font-display text-[28px] font-bold ${
                              c.wins > 0 ? 'text-[#F4C152]' : 'text-[#8A94A8]'
                            }`}
                          >
                            {c.wins}
                          </span>
                        </td>
                        <td className="font-display px-2 py-3 text-right text-[24px] font-semibold">{c.podiums}</td>
                        <td className="font-display px-2 py-3 text-right text-[24px] font-bold text-[#F4C152]">
                          {c.totalStars}
                        </td>
                        <td className="font-display px-2 py-3 text-right text-[22px] font-semibold text-[#A3ADBF]">
                          {c.bonusStarsWon}
                        </td>
                        <td className="font-display px-6 py-3 text-right text-[22px] font-semibold text-[#A3ADBF]">
                          {c.seasonsPlayed}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
