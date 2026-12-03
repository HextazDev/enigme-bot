import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth';
import { BotApiError, fetchAdminQuizQuestions } from '@/lib/bot-api';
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
  } catch (error) {
    // A refused role (stale session) is not an offline bot: send the user back to a page they can open.
    if (error instanceof BotApiError && (error.status === 401 || error.status === 403)) redirect('/admin/login');
    return <BotOfflineScreen />;
  }

  return (
    <AdminShell user={session} active="quiz">
      <QuizBankClient initial={data} />
    </AdminShell>
  );
}
