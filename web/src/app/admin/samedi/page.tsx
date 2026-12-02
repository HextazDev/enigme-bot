import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth';
import { fetchAdminSaturday } from '@/lib/bot-api';
import { AdminShell } from '@/components/AdminShell';
import { BotOfflineScreen } from '@/components/StatusScreens';
import { SaturdayClient } from '@/components/admin/SaturdayClient';

export const dynamic = 'force-dynamic';

export default async function AdminSaturdayPage() {
  const session = await getServerSession();
  if (!session || session.role === 'none') redirect('/admin/login');
  if (session.role === 'concepteur') redirect('/admin/concepteur');

  let data;
  try {
    data = await fetchAdminSaturday(session.discordId);
  } catch {
    return <BotOfflineScreen />;
  }

  return (
    <AdminShell user={session} active="samedi">
      <SaturdayClient initial={data} />
    </AdminShell>
  );
}
