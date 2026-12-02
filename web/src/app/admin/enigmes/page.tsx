import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth';
import { fetchAdminEnigmas } from '@/lib/bot-api';
import { AdminShell } from '@/components/AdminShell';
import { BotOfflineScreen } from '@/components/StatusScreens';
import { EnigmaBankClient } from '@/components/admin/EnigmaBankClient';

export const dynamic = 'force-dynamic';

export default async function AdminEnigmasPage() {
  const session = await getServerSession();
  if (!session || session.role === 'none') redirect('/admin/login');
  if (session.role === 'concepteur') redirect('/admin/concepteur');

  let data;
  try {
    data = await fetchAdminEnigmas(session.discordId);
  } catch {
    return <BotOfflineScreen />;
  }

  const todayKey = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Paris',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(data.serverTime));

  return (
    <AdminShell user={session} active="enigmes" stockAvailable={data.summary.available}>
      <EnigmaBankClient initial={data} todayKey={todayKey} />
    </AdminShell>
  );
}
