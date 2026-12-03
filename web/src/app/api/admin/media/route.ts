import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth';
import { uploadAdminMedia } from '@/lib/bot-api';
import { formatMediaSize, mediaMaxAudioBytes, mediaMaxImageBytes } from '@/lib/media-limits';
import { assertSameOrigin, handleBotApiError } from '@/lib/route-helpers';

export const dynamic = 'force-dynamic';

/** Multipart framing overhead tolerated on top of the file itself. */
const MULTIPART_OVERHEAD = 64 * 1024;

function tooLarge(maxBytes: number) {
  return NextResponse.json(
    { error: 'MEDIA_TOO_LARGE', message: `Fichier trop volumineux (${formatMediaSize(maxBytes)} maximum).` },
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
  // Front-door cap from the same MEDIA_MAX_IMAGE_BYTES / MEDIA_MAX_AUDIO_BYTES as the bot, which knows the
  // real type (magic bytes) and re-checks the limit of that type.
  const maxBytes = Math.max(mediaMaxImageBytes(), mediaMaxAudioBytes());
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes + MULTIPART_OVERHEAD) return tooLarge(maxBytes);

  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get('file');
  } catch {
    return NextResponse.json({ error: 'INVALID_BODY', message: 'Formulaire d’envoi invalide.' }, { status: 400 });
  }
  if (!(file instanceof Blob) || file.size === 0) {
    return NextResponse.json({ error: 'MEDIA_TYPE', message: 'Aucun fichier reçu.' }, { status: 415 });
  }
  if (file.size > maxBytes) return tooLarge(maxBytes);

  try {
    // The original file name is deliberately dropped: the bot stores the file under an opaque id.
    const stored = await uploadAdminMedia(session.discordId, await file.arrayBuffer());
    return NextResponse.json(stored, { status: 201 });
  } catch (error) {
    return handleBotApiError(error);
  }
}
