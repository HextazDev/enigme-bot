import { fetchPublicSeason } from '@/lib/bot-api';
import { formatHourFr, formatWeekdayShortFr } from '@/lib/format';
import { PortalHeader } from '@/components/PortalHeader';
import { BetweenSeasonsScreen, BotOfflineScreen } from '@/components/StatusScreens';

export const dynamic = 'force-dynamic';

export default async function RulesPage() {
  const discordUrl = process.env.DISCORD_INVITE_URL?.trim() || undefined;

  let season;
  try {
    season = await fetchPublicSeason();
  } catch {
    return <BotOfflineScreen discordUrl={discordUrl} />;
  }

  if (!season.active) {
    return <BetweenSeasonsScreen lastSeason={season.lastSeason} nextSeason={season.nextSeason} serverTime={season.serverTime} discordUrl={discordUrl} />;
  }

  const normalShop = season.rules.items.filter(i => !i.sundayOnly && !i.dropOnly);
  const blackMarket = season.rules.items.filter(i => i.sundayOnly && !i.dropOnly);
  const specialDice = season.rules.items.filter(i => i.dropOnly);

  return (
    <div className="flex min-h-screen flex-col bg-[#0A0D14]">
      <PortalHeader active="rules" discordUrl={discordUrl} />
      <main className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-7 px-4 py-8 sm:px-8 sm:py-10">
        <div>
          <div className="lbl">
            Saison {season.seasonNumber} · {season.mode.name} · preset {season.rules.preset}
          </div>
          <h1 className="font-display m-0 mt-1.5 text-[52px] font-bold leading-none sm:text-[68px]">
            RÈGLES & OBJETS ACTIFS
          </h1>
        </div>

        {/* Core numbers */}
        <section className="grid grid-cols-2 gap-3.5 md:grid-cols-4">
          <div className="card-surface p-5">
            <div className="lbl">Durée de saison</div>
            <div className="font-display mt-2 text-[44px] font-bold leading-none">{season.rules.maxTours} tours</div>
          </div>
          <div className="card-gold p-5">
            <div className="lbl text-[#C9A14A]">Prix de l’Étoile</div>
            <div className="font-display mt-2 text-[44px] font-bold leading-none text-[#F4C152]">
              {season.rules.starPrice} p.
            </div>
          </div>
          <div className="card-surface p-5">
            <div className="lbl">Inventaire max</div>
            <div className="font-display mt-2 text-[44px] font-bold leading-none">
              {season.rules.inventoryLimit} objets
            </div>
          </div>
          <div className="card-surface p-5">
            <div className="lbl">Seuil fantôme</div>
            <div className="font-display mt-2 text-[44px] font-bold leading-none">
              {season.rules.ghostAfterDays} tours
            </div>
          </div>
        </section>

        {/* Planning */}
        <section className="card-surface p-6">
          <div className="lbl mb-3">Planning (heure de Paris)</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-[#1A202C] bg-[#0D1119] p-4">
              <div className="text-[12px] font-semibold text-[#8A94A8]">Énigmes quotidiennes</div>
              <div className="font-mono-code mt-1 text-[20px] font-bold text-[#45C8FF]">
                {formatHourFr(season.planning.enigma.publishHour)} → {formatHourFr(season.planning.enigma.closeHour)}
              </div>
              <div className="mt-1 text-[12px] text-[#A3ADBF]">
                Jours : {season.planning.enigma.days.map(formatWeekdayShortFr).join(', ')}
              </div>
            </div>
            <div className="rounded-xl border border-[#1A202C] bg-[#0D1119] p-4">
              <div className="text-[12px] font-semibold text-[#8A94A8]">Événement du samedi</div>
              <div className="font-mono-code mt-1 text-[20px] font-bold text-[#FFB547]">
                {formatHourFr(season.planning.bets.openHour)} → {formatHourFr(season.planning.bets.closeHour)}
              </div>
              <div className="mt-1 text-[12px] text-[#A3ADBF]">
                {season.saturday.enabled ? `Prochain : ${season.saturday.eventName}` : 'Désactivé cette saison'}
              </div>
            </div>
            <div className="rounded-xl border border-[#1A202C] bg-[#0D1119] p-4">
              <div className="text-[12px] font-semibold text-[#8A94A8]">Marché Noir</div>
              <div className="font-mono-code mt-1 text-[20px] font-bold text-[#B48CFF]">
                {formatWeekdayShortFr(season.planning.blackMarket.day)} · {formatHourFr(season.planning.blackMarket.openHour)}
              </div>
              <div className="mt-1 text-[12px] text-[#A3ADBF]">
                {season.rules.events.sundayBlackMarket ? 'Objets rares disponibles' : 'Désactivé cette saison'}
              </div>
            </div>
          </div>
        </section>

        {/* Active Items */}
        {season.mode.hasShop ? (
          <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div className="card-surface overflow-hidden">
              <div className="flex items-center justify-between border-b border-[#232B3A] px-5 py-4">
                <h2 className="font-display m-0 text-[26px] font-bold">BOUTIQUE NORMALE</h2>
                <span className="text-[12px] text-[#8A94A8]">{normalShop.length} objets</span>
              </div>
              {normalShop.map(item => (
                <div key={item.key} className="flex items-center justify-between border-b border-[#1A202C] px-5 py-3.5 last:border-b-0">
                  <div>
                    <div className="text-[14px] font-semibold">{item.name}</div>
                    <div className="text-[12px] text-[#8A94A8]">{item.description}</div>
                  </div>
                  <span className="font-display text-[22px] font-bold text-[#E8ECF4]">{item.price} p.</span>
                </div>
              ))}
            </div>

            <div className="flex flex-col gap-5">
              <div className="card-surface overflow-hidden">
                <div className="flex items-center justify-between border-b border-[#232B3A] px-5 py-4">
                  <h2 className="font-display m-0 text-[26px] font-bold text-[#B48CFF]">MARCHÉ NOIR</h2>
                  <span className="text-[12px] text-[#8A94A8]">{blackMarket.length} objets</span>
                </div>
                {blackMarket.map(item => (
                  <div key={item.key} className="flex items-center justify-between border-b border-[#1A202C] px-5 py-3.5 last:border-b-0">
                    <div>
                      <div className="text-[14px] font-semibold">{item.name}</div>
                      <div className="text-[12px] text-[#8A94A8]">{item.description}</div>
                    </div>
                    <span className="font-display text-[22px] font-bold text-[#E8ECF4]">{item.price} p.</span>
                  </div>
                ))}
              </div>

              {specialDice.length > 0 && season.rules.events.specialDice ? (
                <div className="card-surface overflow-hidden">
                  <div className="flex items-center justify-between border-b border-[#232B3A] px-5 py-4">
                    <h2 className="font-display m-0 text-[26px] font-bold text-[#45C8FF]">DÉS SPÉCIAUX (CASES BLEUES)</h2>
                    <span className="text-[12px] text-[#8A94A8]">Drop 15 %</span>
                  </div>
                  {specialDice.map(item => (
                    <div key={item.key} className="flex items-center justify-between border-b border-[#1A202C] px-5 py-3 last:border-b-0">
                      <span className="text-[14px] font-semibold">{item.name}</span>
                      <span className="text-[12px] text-[#A3ADBF]">{item.description}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
}
