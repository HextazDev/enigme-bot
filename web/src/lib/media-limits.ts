/**
 * Upload size limit for enigma images, shared with the bot: both containers read the same
 * MEDIA_MAX_IMAGE_BYTES variable (default 5 MB). The bot stays the authority and re-checks it.
 */
export const DEFAULT_MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export function mediaMaxImageBytes(): number {
  const raw = process.env.MEDIA_MAX_IMAGE_BYTES?.trim();
  if (!raw) return DEFAULT_MAX_IMAGE_BYTES;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_IMAGE_BYTES;
}

/** Upload size limit for blind test clips (MEDIA_MAX_AUDIO_BYTES, default 10 MB), shared with the bot. */
export const DEFAULT_MAX_AUDIO_BYTES = 10 * 1024 * 1024;

export function mediaMaxAudioBytes(): number {
  const raw = process.env.MEDIA_MAX_AUDIO_BYTES?.trim();
  if (!raw) return DEFAULT_MAX_AUDIO_BYTES;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_AUDIO_BYTES;
}

/** Human label of a byte size for French UI copy ("5 Mo", "512 Ko"). */
export function formatMediaSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1).replace('.', ',')} Mo`;
  }
  return `${Math.floor(bytes / 1024)} Ko`;
}
