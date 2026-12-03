import { notFound, redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth';
import { BotApiError, fetchAdminEnigmaById } from '@/lib/bot-api';
import { AdminShell } from '@/components/AdminShell';
import { BotOfflineScreen } from '@/components/StatusScreens';
import { EnigmaEditorClient } from '@/components/admin/EnigmaEditorClient';
import { formatMediaSize, mediaMaxAudioBytes, mediaMaxImageBytes } from '@/lib/media-limits';

export const dynamic = 'force-dynamic';

export default async function EditEnigmaPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [session, { id: rawId }] = await Promise.all([getServerSession(), params]);
  if (!session || session.role === 'none') redirect('/admin/login');
  if (!/^\d+$/.test(rawId)) notFound();
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();

  let record;
  try {
    record = await fetchAdminEnigmaById(session.discordId, id);
  } catch (error) {
    if (error instanceof BotApiError) {
      if (error.status === 404) notFound();
      if (error.status === 403) redirect(session.role === 'concepteur' ? '/admin/concepteur' : '/admin/login');
    }
    return <BotOfflineScreen />;
  }

  return (
    <AdminShell user={session} active={session.role === 'mj' ? 'enigmes' : 'concepteur'}>
      <EnigmaEditorClient
        role={session.role}
        existing={record}
        maxImageSizeLabel={formatMediaSize(mediaMaxImageBytes())}
        maxAudioSizeLabel={formatMediaSize(mediaMaxAudioBytes())}
      />
    </AdminShell>
  );
}
