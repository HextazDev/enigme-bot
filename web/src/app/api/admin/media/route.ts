import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth';
import { uploadAdminMedia } from '@/lib/bot-api';
import { assertSameOrigin, handleBotApiError } from '@/lib/route-helpers';

export const dynamic = 'force-dynamic';

/** Front-door cap (the bot enforces its own configured limit, 5 MB by default). */
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** Multipart framing overhead tolerated on top of the file itself. */
const MULTIPART_OVERHEAD = 64 * 1024;

function tooLarge() {
  return NextResponse.json(
    { error: 'MEDIA_TOO_LARGE', message: 'Image trop volumineuse (5 Mo maximum).' },
    { status: 413 },
  );
}

export async function POST(request: NextRequest) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const session = await getServerSession();
  if (!session || (session.role !== 'mj' && session.role !== 'concepteur')) {
    return NextResponse.json({ error: 'FORBIDDEN', message: 'Accès non autorisé.' }, { status: 403 });
  }
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD) return tooLarge();

  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get('file');
  } catch {
    return NextResponse.json({ error: 'INVALID_BODY', message: 'Formulaire d’envoi invalide.' }, { status: 400 });
  }
  if (!(file instanceof Blob) || file.size === 0) {
    return NextResponse.json({ error: 'MEDIA_TYPE', message: 'Aucun fichier image reçu.' }, { status: 415 });
  }
  if (file.size > MAX_UPLOAD_BYTES) return tooLarge();

  try {
    // The original file name is deliberately dropped: the bot stores the file under an opaque id.
    const stored = await uploadAdminMedia(session.discordId, await file.arrayBuffer());
    return NextResponse.json(stored, { status: 201 });
  } catch (error) {
    return handleBotApiError(error);
  }
}
