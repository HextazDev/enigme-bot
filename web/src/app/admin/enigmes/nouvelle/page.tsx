import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth';
import { AdminShell } from '@/components/AdminShell';
import { EnigmaEditorClient } from '@/components/admin/EnigmaEditorClient';
import { formatMediaSize, mediaMaxAudioBytes, mediaMaxImageBytes } from '@/lib/media-limits';

export const dynamic = 'force-dynamic';

export default async function NewEnigmaPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>;
}) {
  const [session, params] = await Promise.all([getServerSession(), searchParams]);
  if (!session || session.role === 'none') redirect('/admin/login');

  return (
    <AdminShell user={session} active={session.role === 'mj' ? 'enigmes' : 'nouvelle'}>
      <EnigmaEditorClient
        role={session.role}
        defaultDate={params.date}
        maxImageSizeLabel={formatMediaSize(mediaMaxImageBytes())}
        maxAudioSizeLabel={formatMediaSize(mediaMaxAudioBytes())}
      />
    </AdminShell>
  );
}
