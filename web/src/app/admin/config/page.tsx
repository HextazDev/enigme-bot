import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth';
import { fetchAdminConfig } from '@/lib/bot-api';
import { AdminShell } from '@/components/AdminShell';
import { BotOfflineScreen } from '@/components/StatusScreens';
import { SeasonConfigClient } from '@/components/admin/SeasonConfigClient';

export const dynamic = 'force-dynamic';

export default async function AdminConfigPage() {
  const session = await getServerSession();
  if (!session || session.role === 'none') redirect('/admin/login');
  if (session.role === 'concepteur') redirect('/admin/concepteur');

  let data;
  try {
    data = await fetchAdminConfig(session.discordId);
  } catch {
    return <BotOfflineScreen />;
  }

  return (
    <AdminShell user={session} active="config">
      <SeasonConfigClient initial={data} />
    </AdminShell>
  );
}
