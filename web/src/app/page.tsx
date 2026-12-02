import { BotOfflineError, fetchPublicSeason } from '@/lib/bot-api';
import { PortalHeader } from '@/components/PortalHeader';
import { PortalIslandView } from '@/components/PortalIslandView';
import { PortalMarioView } from '@/components/PortalMarioView';
import { BetweenSeasonsScreen, BotOfflineScreen } from '@/components/StatusScreens';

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
    return <BetweenSeasonsScreen lastSeason={season.lastSeason} discordUrl={discordUrl} />;
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#0A0D14]">
      <PortalHeader active="season" discordUrl={discordUrl} />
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
