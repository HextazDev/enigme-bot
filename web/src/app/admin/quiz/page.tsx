import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth';
import { fetchAdminQuizQuestions } from '@/lib/bot-api';
import { AdminShell } from '@/components/AdminShell';
import { BotOfflineScreen } from '@/components/StatusScreens';
import { QuizBankClient } from '@/components/admin/QuizBankClient';

export const dynamic = 'force-dynamic';

export default async function AdminQuizBankPage() {
  const session = await getServerSession();
  if (!session || session.role === 'none') redirect('/admin/login');

  let data;
  try {
    data = await fetchAdminQuizQuestions(session.discordId);
  } catch {
    return <BotOfflineScreen />;
  }

  return (
    <AdminShell user={session} active="quiz">
      <QuizBankClient initial={data} />
    </AdminShell>
  );
}
