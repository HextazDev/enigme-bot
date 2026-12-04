import { BotOfflineError, fetchPublicSeason } from '@/lib/bot-api';
import { PortalHeader } from '@/components/PortalHeader';
import { PortalIslandView } from '@/components/PortalIslandView';
import { PortalMarioView } from '@/components/PortalMarioView';
import { BetweenSeasonsScreen, BotOfflineScreen } from '@/components/StatusScreens';
import { formatParisDateTime } from '@/lib/format';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const discordUrl = process.env.DISCORD_INVITE_URL?.trim() || undefined;

  let season;
  try {
    season = await fetchPublicSeason();
  } catch (error) {
    if (error instanceof BotOfflineError) {
      return <BotOfflineScreen discordUrl={discordUrl} />;
    }
    return <BotOfflineScreen discordUrl={discordUrl} />;
  }

  if (!season.active) {
    return (
      <BetweenSeasonsScreen lastSeason={season.lastSeason} nextSeason={season.nextSeason} serverTime={season.serverTime} discordUrl={discordUrl} />
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#0A0D14]">
      <PortalHeader active="season" discordUrl={discordUrl} />
      {season.nextSeason ? (
        <div className="border-b border-[#1A202C] bg-[#0E1B25] px-5 py-2 text-center text-[13px] text-[#A3ADBF]">
          Saison suivante : <span className="font-semibold text-[#45C8FF]">{formatParisDateTime(season.nextSeason.startsAt)}</span>
          {' · '}
          {season.nextSeason.mode.name} sur {season.nextSeason.map.name}
        </div>
      ) : null}
      <main className="flex-1">
        {season.mode.id === 'ile_defis' ? (
          <PortalIslandView season={season} />
        ) : (
          <PortalMarioView season={season} />
        )}
      </main>
      <footer className="border-t border-[#1A202C] py-6 text-center text-[12px] text-[#8A94A8]">
        Le jeu se joue sur Discord. Ici, tu suis la partie.
      </footer>
    </div>
  );
}
