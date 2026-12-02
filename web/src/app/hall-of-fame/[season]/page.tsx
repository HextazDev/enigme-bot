import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BotApiError, fetchSeasonDetail } from '@/lib/bot-api';
import { formatSeasonDateRange, modeAccent } from '@/lib/format';
import { ChevronLeftIcon, GhostIcon, StarIcon } from '@/components/Icons';
import { PlayerAvatar } from '@/components/PlayerAvatar';
import { PortalHeader } from '@/components/PortalHeader';
import { BotOfflineScreen } from '@/components/StatusScreens';

export const dynamic = 'force-dynamic';

export default async function SeasonDetailPage({
  params,
}: {
  params: Promise<{ season: string }>;
}) {
  const { season: rawSeason } = await params;
  if (!/^\d+$/.test(rawSeason)) notFound();
  const seasonNum = Number(rawSeason);
  const discordUrl = process.env.DISCORD_INVITE_URL?.trim() || undefined;

  let archive;
  try {
    archive = await fetchSeasonDetail(seasonNum);
  } catch (error) {
    if (error instanceof BotApiError && error.status === 404) notFound();
    return <BotOfflineScreen discordUrl={discordUrl} />;
  }

  const accent = modeAccent(archive.game_mode);
  const activeRankings = archive.rankings.filter(r => !r.est_fantome);
  const ghosts = archive.rankings.filter(r => r.est_fantome);

  return (
    <div className="flex min-h-screen flex-col bg-[#0A0D14]">
      <PortalHeader active="hof" discordUrl={discordUrl} />
      <main className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-6 px-4 py-8 sm:px-8 sm:py-10">
        <Link
          href="/hall-of-fame"
          className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#45C8FF] no-underline hover:text-[#8BDDFF]"
        >
          <ChevronLeftIcon size={14} />
          Hall of Fame
        </Link>

        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="lbl">
              {formatSeasonDateRange(archive.started_at, archive.ended_at)} · {archive.tours_played} tours · preset {archive.config_summary.preset}
            </div>
            <h1 className="font-display m-0 mt-1.5 text-[56px] font-bold leading-none sm:text-[72px]">
              SAISON {archive.season_number}
            </h1>
          </div>
          <span className="inline-flex h-7 items-center gap-2 rounded-full border border-[#2E3849] px-3 text-[12px] font-semibold">
            <span className="h-2 w-2 rounded-[2px]" style={{ backgroundColor: accent.color }} />
            {accent.label} · {archive.game_map}
          </span>
        </div>

        {archive.bonus_stars.length > 0 ? (
          <section className="flex flex-wrap gap-3">
            {archive.bonus_stars.map((b, idx) => (
              <div key={idx} className="card-gold flex items-center gap-3 px-4.5 py-3">
                <StarIcon size={20} className="text-[#F4C152]" />
                <div>
                  <div className="lbl text-[#C9A14A]">{b.label}</div>
                  <div className="text-[14px] font-semibold">{b.winnerNames.join(', ')}</div>
                </div>
              </div>
            ))}
          </section>
        ) : null}

        <section className="card-surface overflow-hidden">
          <div className="border-b border-[#232B3A] px-6 py-4.5">
            <h2 className="font-display m-0 text-[30px] font-bold">CLASSEMENT FINAL</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[540px] border-collapse">
              <thead>
                <tr className="text-left">
                  <th className="lbl px-6 py-3">#</th>
                  <th className="lbl px-2 py-3">Joueur</th>
                  <th className="lbl px-2 py-3">Case</th>
                  <th className="lbl px-2 py-3 text-right">Étoiles</th>
                  <th className="lbl px-6 py-3 text-right">Pièces</th>
                </tr>
              </thead>
              <tbody>
                {activeRankings.map((r, idx) => (
                  <tr key={r.discord_id} className={`border-t border-[#1A202C] ${idx === 0 ? 'row-leader' : ''}`}>
                    <td className="font-display w-14 px-6 py-3 text-[28px] font-bold text-[#F4C152]">
                      {r.rank ?? '—'}
                    </td>
                    <td className="px-2 py-3">
                      <Link
                        href={`/joueurs/${encodeURIComponent(r.discord_id)}`}
                        className="flex items-center gap-3 text-[#E8ECF4] no-underline hover:text-[#45C8FF]"
                      >
                        <PlayerAvatar username={r.username || r.discord_id} avatarUrl={r.avatarUrl} size={36} ring={r.rank === 1 ? 'gold' : 'none'} />
                        <span className="font-semibold">{r.username || r.discord_id}</span>
                      </Link>
                    </td>
                    <td className="font-mono-code px-2 py-3 text-[13px] text-[#A3ADBF]">{r.position}</td>
                    <td className="font-display px-2 py-3 text-right text-[28px] font-bold text-[#F4C152]">{r.etoiles}</td>
                    <td className="font-display px-6 py-3 text-right text-[22px] font-semibold">{r.pieces}</td>
                  </tr>
                ))}
                {ghosts.length > 0 ? (
                  <>
                    <tr>
                      <td colSpan={5} className="border-t border-[#232B3A] bg-[#0D1119] px-6 py-2.5">
                        <span className="lbl inline-flex items-center gap-1.5">
                          <GhostIcon size={13} />
                          Fantômes · hors podium
                        </span>
                      </td>
                    </tr>
                    {ghosts.map(g => (
                      <tr key={g.discord_id} className="border-t border-[#1A202C] text-[#8A94A8]">
                        <td className="px-6 py-3">—</td>
                        <td className="px-2 py-3">{g.username || g.discord_id}</td>
                        <td className="font-mono-code px-2 py-3">{g.position}</td>
                        <td className="font-display px-2 py-3 text-right text-[22px]">{g.etoiles}</td>
                        <td className="font-display px-6 py-3 text-right text-[20px]">{g.pieces}</td>
                      </tr>
                    ))}
                  </>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
