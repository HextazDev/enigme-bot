import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth';
import { BotApiError, BotOfflineError, fetchAdminConfig, fetchAdminSeasonOptions } from '@/lib/bot-api';
import { AdminShell } from '@/components/AdminShell';
import { BotOfflineScreen } from '@/components/StatusScreens';
import { NewSeasonClient } from '@/components/admin/NewSeasonClient';
import type { SeasonConfigCatalog } from '@/components/admin/season-config/SeasonConfigSections';

export const dynamic = 'force-dynamic';

export default async function AdminNewSeasonPage() {
  const session = await getServerSession();
  if (!session || session.role === 'none') redirect('/admin/login');
  if (session.role === 'concepteur') redirect('/admin/concepteur');

  // The rules editor needs the item and Event-space catalogs, served with the Config screen: without them the
  // wizard still works with plain presets (customisation disabled).
  const catalogPromise = fetchAdminConfig(session.discordId).then(
    (config): SeasonConfigCatalog => ({ items: config.items, eventSpaceEffects: config.eventSpaceEffects }),
    () => null,
  );
  let data;
  try {
    data = await fetchAdminSeasonOptions(session.discordId);
  } catch (error) {
    // Only an unreachable bot is "offline": a refused role goes back to login, any other failure surfaces as a real error.
    if (error instanceof BotOfflineError) return <BotOfflineScreen />;
    if (error instanceof BotApiError && (error.status === 401 || error.status === 403)) redirect('/admin/login');
    throw error;
  }

  return (
    <AdminShell user={session} active="saison">
      <NewSeasonClient initial={data} catalog={await catalogPromise} />
    </AdminShell>
  );
}
