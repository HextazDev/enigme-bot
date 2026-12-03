import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth';
import { fetchAdminSeasonOptions } from '@/lib/bot-api';
import { AdminShell } from '@/components/AdminShell';
import { BotOfflineScreen } from '@/components/StatusScreens';
import { NewSeasonClient } from '@/components/admin/NewSeasonClient';

export const dynamic = 'force-dynamic';

export default async function AdminNewSeasonPage() {
  const session = await getServerSession();
  if (!session || session.role === 'none') redirect('/admin/login');
  if (session.role === 'concepteur') redirect('/admin/concepteur');

  let data;
  try {
    data = await fetchAdminSeasonOptions(session.discordId);
  } catch {
    return <BotOfflineScreen />;
  }

  return (
    <AdminShell user={session} active="saison">
      <NewSeasonClient initial={data} />
    </AdminShell>
  );
}
