import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Op, QueryTypes, Transaction } from 'sequelize';
import {
  ENIGMA_AUDIO_MIMES,
  EnigmaAudioMime,
  EnigmaImageMime,
  EnigmaMedia,
  EnigmaMediaKind,
  EnigmaMediaMime,
  enigmaMediaKindOf,
  sequelize,
} from '../db/models';
import { createCanvas, loadImage } from 'canvas';
import { GameRuleError } from '../domain/types';
import { ENIGMA_MEDIA_ID_RE as MEDIA_ID_RE, EnigmaMediaReference } from '../enigmas/format-interface';
import { MAX_BLIND_TEST_DURATION_SECONDS } from '../enigmas/formats/blind-test';
import { getEnigmaFormat } from '../enigmas/registry';
import { withGameLock } from '../game/transaction';
import { projectRoot } from '../runtime/paths';
import config = require('../config');

/**
 * Enigma media storage (images of #66, blind test clips of #51):
 * - files live under DATA_DIR/uploads/<images|audio>/<uuid>.<ext>, never under a user-supplied name;
 * - the type comes from magic bytes only (PNG, JPEG, WebP), size and pixel count are bounded;
 * - PNG/JPEG are re-encoded through canvas (drops EXIF/text chunks and any trailing payload) and
 *   downscaled to MAX_STORED_IMAGE_SIDE, one upload at a time: canvas drawing/encoding is synchronous,
 *   so a full-resolution re-encode of a huge image would stall the event loop (Discord 3 s rule) for seconds;
 * - WebP (not decodable by node-canvas) keeps only its allow-listed RIFF chunks;
 * - the stored file never exceeds MAX_STORED_IMAGE_BYTES, so Discord always accepts it as an attachment;
 * - audio (MP3, WAV) is never decoded: tags are cut out (ID3v2 leading or appended, APEv2, Lyrics3, ID3v1,
 *   RIFF LIST/INFO) so that no title or artist reaches a player, and the stream must start with a valid MPEG
 *   frame / fmt+data chunks; its real length is measured (MPEG frames walked, WAV data size / byte rate),
 *   stored in `duration_ms` and compared to the stage it is attached to (BLIND-06); a clip longer than the
 *   longest allowed stage (60 s + tolerance) is refused at upload.
 */

export const DEFAULT_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Decompression-bomb guard: refuse images whose header declares more pixels / a longer side. */
export const MAX_IMAGE_PIXELS = 24_000_000;
export const MAX_IMAGE_SIDE = 10_000;
/** Longest side of a stored PNG/JPEG (Discord previews and the 480 px grid cells never need more). */
export const MAX_STORED_IMAGE_SIDE = 2048;
/** Stored file cap, below Discord's attachment limit for servers without boost (10 MiB). */
export const MAX_STORED_IMAGE_BYTES = 8 * 1024 * 1024;

const EXTENSIONS: Record<EnigmaMediaMime, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
};
const ROOT_FOLDERS: Record<EnigmaMediaKind, string> = { image: 'images', audio: 'audio' };

export interface StoredMedia {
  id: string;
  mime: EnigmaMediaMime;
  size: number;
  /** Measured clip length (audio only). */
  durationMs: number | null;
}

export interface MediaActor {
  role: 'mj' | 'concepteur';
  discordId: string;
}

export function maxImageBytes(): number {
  return config.mediaMaxImageBytes;
}

export function maxAudioBytes(): number {
  return config.mediaMaxAudioBytes;
}

/** Upload cap of the raw body, before the type is known: each sanitizer then enforces its own limit. */
export function maxUploadBytes(): number {
  return Math.max(maxImageBytes(), maxAudioBytes());
}

export function mediaExtension(mime: EnigmaMediaMime): string {
  return EXTENSIONS[mime];
}

/** Read lazily so DATA_DIR is honoured even when set after module load (tests, CLI). */
export function mediaRoot(kind: EnigmaMediaKind = 'image'): string {
  return path.resolve(process.env.DATA_DIR || projectRoot, 'uploads', ROOT_FOLDERS[kind]);
}

/** Absolute path of a media file; refuses anything that is not a canonical media UUID or escapes the root. */
export function mediaFilePath(id: string, mime: EnigmaMediaMime, root: string = mediaRoot(enigmaMediaKindOf(mime))): string {
  if (typeof id !== 'string' || !MEDIA_ID_RE.test(id)) {
    throw new GameRuleError('MEDIA_ID', 'Identifiant de média invalide.');
  }
  const resolvedRoot = path.resolve(root);
  const file = path.resolve(resolvedRoot, `${id}.${mediaExtension(mime)}`);
  if (path.dirname(file) !== resolvedRoot) {
    throw new GameRuleError('MEDIA_ID', 'Chemin de média hors du dossier autorisé.');
  }
  return file;
}

export function detectImageMime(data: Buffer): EnigmaImageMime | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (
    data.length >= 12
    && data.subarray(0, 4).toString('latin1') === 'RIFF'
    && data.subarray(8, 12).toString('latin1') === 'WEBP'
  ) return 'image/webp';
  return null;
}

function invalid(message: string): GameRuleError {
  return new GameRuleError('MEDIA_INVALID', message);
}

function pngDimensions(data: Buffer): { width: number; height: number } {
  if (data.length < 33 || data.subarray(12, 16).toString('latin1') !== 'IHDR') throw invalid('Image PNG illisible.');
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

function jpegDimensions(data: Buffer): { width: number; height: number } {
  let offset = 2;
  while (offset + 4 <= data.length) {
    if (data[offset] !== 0xff) throw invalid('Image JPEG illisible.');
    const marker = data[offset + 1]!;
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) break;
    const length = data.readUInt16BE(offset + 2);
    if (length < 2) throw invalid('Image JPEG illisible.');
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (offset + 9 > data.length) break;
      return { height: data.readUInt16BE(offset + 5), width: data.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  throw invalid('Image JPEG illisible (dimensions introuvables).');
}

function assertSaneDimensions({ width, height }: { width: number; height: number }): void {
  if (width <= 0 || height <= 0 || width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE || width * height > MAX_IMAGE_PIXELS) {
    throw invalid(
      `Dimensions d'image refusées (${width}×${height}, max ${MAX_IMAGE_SIDE} px de côté et ${MAX_IMAGE_PIXELS / 1_000_000} MP) : réduis l'image.`,
    );
  }
}

interface RiffChunk { type: string; start: number; end: number }

/** Top-level chunks of a RIFF container (WebP image, WAV audio); `label` names the file in error messages. */
function readRiffChunks(data: Buffer, label: string): RiffChunk[] {
  if (data.length < 20) throw invalid(`${label} illisible.`);
  const declared = data.readUInt32LE(4) + 8;
  if (declared > data.length || declared < 20) throw invalid(`${label} : fichier tronqué.`);
  const chunks: RiffChunk[] = [];
  let offset = 12;
  while (offset < declared) {
    if (offset + 8 > declared) throw invalid(`${label} : fichier tronqué.`);
    const type = data.subarray(offset, offset + 4).toString('latin1');
    const size = data.readUInt32LE(offset + 4);
    const end = offset + 8 + size + (size % 2);
    if (offset + 8 + size > declared) throw invalid(`${label} : fichier tronqué.`);
    chunks.push({ type, start: offset, end: Math.min(end, declared) });
    offset = end;
  }
  return chunks;
}

/** Keep only the allow-listed chunks of a RIFF file and rewrite its size header. */
function rebuildRiff(form: string, kept: Buffer[]): Buffer {
  const body = Buffer.concat([Buffer.from(form, 'latin1'), ...kept]);
  const header = Buffer.alloc(8);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

/** Image-bearing WebP chunks: everything else (EXIF, XMP, unknown or custom chunks) is dropped. */
const WEBP_KEPT_CHUNKS = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);

/** Keep only allow-listed WebP chunks, clear the VP8X EXIF/XMP flags and rewrite the RIFF size. */
export function stripWebpMetadata(data: Buffer): Buffer {
  const chunks = readRiffChunks(data, 'Image WebP');
  if (!chunks.some(c => c.type === 'VP8 ' || c.type === 'VP8L' || c.type === 'VP8X')) {
    throw invalid('Image WebP sans flux image.');
  }
  const kept = chunks
    .filter(c => WEBP_KEPT_CHUNKS.has(c.type))
    .map(c => Buffer.from(data.subarray(c.start, c.end)));
  const vp8x = kept.find(c => c.subarray(0, 4).toString('latin1') === 'VP8X');
  if (vp8x && vp8x.length >= 9) vp8x[8] = vp8x[8]! & ~0x0c;
  return rebuildRiff('WEBP', kept);
}

const PNG_IEND = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const JPEG_EOI = Buffer.from([0xff, 0xd9]);

/** Decoders tolerate truncated files (partial render): require the format's end marker explicitly. */
function assertComplete(data: Buffer, mime: 'image/png' | 'image/jpeg'): void {
  const complete = mime === 'image/png' ? data.includes(PNG_IEND) : data.lastIndexOf(JPEG_EOI) > 2;
  if (!complete) throw invalid('Image tronquée ou incomplète.');
}

async function reencode(data: Buffer, mime: 'image/png' | 'image/jpeg'): Promise<Buffer> {
  assertSaneDimensions(mime === 'image/png' ? pngDimensions(data) : jpegDimensions(data));
  assertComplete(data, mime);
  let image: Awaited<ReturnType<typeof loadImage>>;
  try {
    image = await loadImage(data);
  } catch {
    throw invalid('Image illisible ou corrompue.');
  }
  assertSaneDimensions({ width: image.width, height: image.height });
  const scale = Math.min(1, MAX_STORED_IMAGE_SIDE / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = createCanvas(width, height);
  canvas.getContext('2d').drawImage(image, 0, 0, width, height);
  return mime === 'image/png'
    ? canvas.toBuffer('image/png')
    : canvas.toBuffer('image/jpeg', { quality: 0.92 });
}

/** Validate an uploaded image and return a metadata-free copy (throws GameRuleError MEDIA_*). */
export async function sanitizeImage(
  data: Buffer,
  maxBytes: number = maxImageBytes(),
): Promise<{ data: Buffer; mime: EnigmaImageMime }> {
  if (data.length > maxBytes) {
    throw new GameRuleError('MEDIA_TOO_LARGE', `Image trop volumineuse (max ${Math.floor(maxBytes / 1024)} Ko).`);
  }
  const mime = detectImageMime(data);
  if (!mime) throw new GameRuleError('MEDIA_TYPE', 'Format non pris en charge : PNG, JPEG ou WebP uniquement.');
  const cleaned = mime === 'image/webp' ? stripWebpMetadata(data) : await serialized(() => reencode(data, mime));
  if (cleaned.length > MAX_STORED_IMAGE_BYTES) {
    throw new GameRuleError(
      'MEDIA_TOO_LARGE',
      `Image trop lourde une fois nettoyée (max ${Math.floor(MAX_STORED_IMAGE_BYTES / 1024)} Ko) : exporte-la en JPEG ou réduis-la.`,
    );
  }
  return { data: cleaned, mime };
}

// ---------------------------------------------------------------------------
// Audio (blind test clips, #51)
// ---------------------------------------------------------------------------

const MPEG_BITRATES_KBPS: Record<string, readonly number[]> = {
  // [version][layer] -> bitrate table indexed by the 4-bit bitrate index (0 = free, 15 = bad).
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-3': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};

/** True when `offset` starts a well-formed MPEG audio frame header (sync, version, layer, bitrate, rate). */
function isMpegFrameHeader(data: Buffer, offset: number): boolean {
  if (offset + 4 > data.length) return false;
  const b1 = data[offset + 1]!;
  const b2 = data[offset + 2]!;
  if (data[offset] !== 0xff || (b1 & 0xe0) !== 0xe0) return false;
  const versionBits = (b1 >> 3) & 0x03; // 00 = 2.5, 01 = reserved, 10 = 2, 11 = 1
  const layerBits = (b1 >> 1) & 0x03; // 00 = reserved
  const bitrateIndex = b2 >> 4;
  const rateIndex = (b2 >> 2) & 0x03;
  if (versionBits === 0x01 || layerBits === 0x00 || bitrateIndex === 0x0f || rateIndex === 0x03) return false;
  const version = versionBits === 0x03 ? 1 : 2;
  const layer = 4 - layerBits;
  return MPEG_BITRATES_KBPS[`${version}-${layer}`]?.[bitrateIndex] !== undefined;
}

/** Sample rates by version bits (11 = MPEG-1, 10 = MPEG-2, 00 = MPEG-2.5) and 2-bit rate index. */
const MPEG_SAMPLE_RATES: Record<number, readonly number[]> = {
  3: [44100, 48000, 32000],
  2: [22050, 24000, 16000],
  0: [11025, 12000, 8000],
};

interface MpegFrame {
  length: number;
  /** Duration of the frame in seconds (samples per frame / sample rate). */
  seconds: number;
}

/** Length and duration of the frame starting at `offset`, or null (no frame, or free-format bitrate). */
function mpegFrameAt(data: Buffer, offset: number): MpegFrame | null {
  if (!isMpegFrameHeader(data, offset)) return null;
  const b1 = data[offset + 1]!;
  const b2 = data[offset + 2]!;
  const versionBits = (b1 >> 3) & 0x03;
  const version = versionBits === 0x03 ? 1 : 2;
  const layer = 4 - ((b1 >> 1) & 0x03);
  const bitrate = MPEG_BITRATES_KBPS[`${version}-${layer}`]![b2 >> 4]! * 1000;
  if (bitrate === 0) return null; // free format: the frame length cannot be derived from the header
  const sampleRate = MPEG_SAMPLE_RATES[versionBits]![(b2 >> 2) & 0x03]!;
  const padding = (b2 >> 1) & 0x01;
  if (layer === 1) return { length: (Math.floor((12 * bitrate) / sampleRate) + padding) * 4, seconds: 384 / sampleRate };
  const samples = layer === 3 && version === 2 ? 576 : 1152;
  return { length: Math.floor(((samples / 8) * bitrate) / sampleRate) + padding, seconds: samples / sampleRate };
}

/** True when the frame at `offset` is a Xing/Info or VBRI header (a silent metadata frame, not audio). */
function isVbrHeaderFrame(data: Buffer, offset: number, frame: MpegFrame): boolean {
  const b1 = data[offset + 1]!;
  const mono = data[offset + 3]! >> 6 === 0x03;
  const mpeg1 = ((b1 >> 3) & 0x03) === 0x03;
  const sideInfo = mpeg1 ? (mono ? 17 : 32) : (mono ? 9 : 17);
  const tagAt = (at: number) => (at + 4 <= offset + frame.length && at + 4 <= data.length ? data.subarray(at, at + 4).toString('latin1') : '');
  const xing = tagAt(offset + 4 + sideInfo);
  return xing === 'Xing' || xing === 'Info' || tagAt(offset + 36) === 'VBRI';
}

/** Next offset >= `from` where two consecutive frames (or a last frame ending the file) are found, or -1. */
function resyncMpeg(data: Buffer, from: number): number {
  for (let at = data.indexOf(0xff, from); at !== -1; at = data.indexOf(0xff, at + 1)) {
    const frame = mpegFrameAt(data, at);
    if (frame && (at + frame.length >= data.length || mpegFrameAt(data, at + frame.length))) return at;
  }
  return -1;
}

/**
 * Real length of a tag-free MPEG audio stream, frame by frame (exact for CBR and VBR alike: every frame
 * carries its own bitrate). A leading Xing/Info/VBRI frame is skipped, junk between frames is resynchronized
 * (never trusted to end the stream early) and a truncated last frame still counts: the result never
 * underestimates what a browser will play.
 */
export function mp3DurationMs(data: Buffer): number {
  let offset = 0;
  let seconds = 0;
  const first = mpegFrameAt(data, 0);
  if (first && isVbrHeaderFrame(data, 0, first)) offset = first.length;
  while (offset < data.length) {
    const frame = mpegFrameAt(data, offset);
    if (frame) {
      seconds += frame.seconds;
      offset += frame.length;
      continue;
    }
    const next = resyncMpeg(data, offset + 1);
    if (next === -1) break;
    offset = next;
  }
  if (seconds === 0) throw invalid('Durée de l’extrait MP3 illisible (débit libre ou trames invalides) : réexporte-le en MP3 standard.');
  return Math.round(seconds * 1000);
}

/** Real length of a WAV clip from its `data` chunk size and the `fmt ` byte rate. */
function wavDurationMs(data: Buffer, chunks: readonly RiffChunk[]): number {
  const fmt = chunks.find(c => c.type === 'fmt ');
  const audio = chunks.find(c => c.type === 'data');
  if (!fmt || !audio) throw invalid('Fichier WAV sans format ou sans données audio.');
  const byteRate = fmt.end - fmt.start >= 8 + 16 ? data.readUInt32LE(fmt.start + 16) : 0;
  if (byteRate === 0) throw invalid('Fichier WAV illisible (débit nul).');
  return Math.round((data.readUInt32LE(audio.start + 4) * 1000) / byteRate);
}

/** Real length of a stored (already sanitized) clip. */
export function audioDurationMs(data: Buffer, mime: EnigmaAudioMime): number {
  return mime === 'audio/mpeg' ? mp3DurationMs(data) : wavDurationMs(data, readRiffChunks(data, 'Fichier WAV'));
}

/** "1,5 s" under a minute, "3:42" beyond (stage errors shown to the MJ). */
export function formatClipDuration(ms: number): string {
  if (ms < 60_000) return `${(Math.round(ms / 100) / 10).toLocaleString('fr-FR')} s`;
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function detectAudioMime(data: Buffer): EnigmaAudioMime | null {
  if (data.length >= 3 && data.subarray(0, 3).toString('latin1') === 'ID3') return 'audio/mpeg';
  if (isMpegFrameHeader(data, 0)) return 'audio/mpeg';
  if (
    data.length >= 12
    && data.subarray(0, 4).toString('latin1') === 'RIFF'
    && data.subarray(8, 12).toString('latin1') === 'WAVE'
  ) return 'audio/wav';
  return null;
}

/** Size of an ID3v2 tag from its 4 syncsafe bytes (each < 0x80). */
function id3SyncsafeSize(data: Buffer, offset: number): number {
  const sizeBytes = data.subarray(offset, offset + 4);
  if (sizeBytes.some(b => b > 0x7f)) throw invalid('Tag ID3 illisible.');
  return (sizeBytes[0]! << 21) | (sizeBytes[1]! << 14) | (sizeBytes[2]! << 7) | sizeBytes[3]!;
}

const LYRICS3_BEGIN = Buffer.from('LYRICSBEGIN', 'latin1');
/** Lyrics3 v1 blocks are at most 5100 bytes of lyrics between their begin and end markers. */
const LYRICS3_V1_MAX_BYTES = 5100;

/** Byte length of the tag ending at `end` (ID3v1, ID3v2.4 appended, Lyrics3 v1/v2, APEv2), or 0 if none. */
function trailingTagLength(data: Buffer, start: number, end: number): number {
  const available = end - start;
  const endsWith = (marker: string, at = end) =>
    at - start >= marker.length && data.subarray(at - marker.length, at).toString('latin1') === marker;

  if (available >= 128 && data.subarray(end - 128, end - 125).toString('latin1') === 'TAG') return 128;
  if (available >= 32 && data.subarray(end - 32, end - 24).toString('latin1') === 'APETAGEX') {
    const size = data.readUInt32LE(end - 20); // items + footer
    const hasHeader = (data.readUInt32LE(end - 12) & 0x80000000) !== 0;
    const total = size + (hasHeader ? 32 : 0);
    if (total < 32 || total > available) throw invalid('Tag APE illisible.');
    return total;
  }
  if (available >= 20 && data.subarray(end - 10, end - 7).toString('latin1') === '3DI') {
    // ID3v2.4 tag appended after the audio: header + body + "3DI" footer.
    const total = id3SyncsafeSize(data, end - 4) + 20;
    if (total > available || data.subarray(end - total, end - total + 3).toString('latin1') !== 'ID3') {
      throw invalid('Tag ID3 de fin de fichier illisible.');
    }
    return total;
  }
  if (endsWith('LYRICS200')) {
    const digits = available >= 15 ? data.subarray(end - 15, end - 9).toString('latin1') : '';
    const total = /^\d{6}$/.test(digits) ? Number(digits) + 15 : Infinity;
    if (total > available || !data.subarray(end - total, end - total + LYRICS3_BEGIN.length).equals(LYRICS3_BEGIN)) {
      throw invalid('Bloc Lyrics3 illisible.');
    }
    return total;
  }
  if (endsWith('LYRICSEND')) {
    const floor = Math.max(start, end - 9 - LYRICS3_V1_MAX_BYTES - LYRICS3_BEGIN.length);
    const begin = data.lastIndexOf(LYRICS3_BEGIN, end - 9 - LYRICS3_BEGIN.length);
    if (begin < floor) throw invalid('Bloc Lyrics3 illisible.');
    return end - begin;
  }
  return 0;
}

/**
 * Remove leading ID3v2 tags and every trailing tag (ID3v1, ID3v2.4 appended, Lyrics3 v1/v2, APEv2, in any
 * order); the remaining stream must start with a frame.
 */
function stripMp3Tags(data: Buffer): Buffer {
  let start = 0;
  while (start + 10 <= data.length && data.subarray(start, start + 3).toString('latin1') === 'ID3') {
    const size = id3SyncsafeSize(data, start + 6);
    const footer = (data[start + 5]! & 0x10) !== 0 ? 10 : 0;
    start += 10 + size + footer;
  }
  let end = data.length;
  for (let length = trailingTagLength(data, start, end); length > 0; length = trailingTagLength(data, start, end)) {
    end -= length;
  }
  if (start >= end) throw invalid('Fichier MP3 sans flux audio.');
  if (!isMpegFrameHeader(data, start)) throw invalid('Fichier MP3 illisible (aucune trame audio valide au début du flux).');
  return Buffer.from(data.subarray(start, end));
}

/** WAV keeps its audio-bearing chunks only: LIST/INFO (artist, title), id3, bext... are dropped. */
const WAV_KEPT_CHUNKS = new Set(['fmt ', 'data', 'fact']);

function stripWavMetadata(data: Buffer): { data: Buffer; durationMs: number } {
  const chunks = readRiffChunks(data, 'Fichier WAV');
  const durationMs = wavDurationMs(data, chunks);
  return {
    data: rebuildRiff('WAVE', chunks
      .filter(c => WAV_KEPT_CHUNKS.has(c.type))
      .map(c => Buffer.from(data.subarray(c.start, c.end)))),
    durationMs,
  };
}

/** Overrun tolerated between a clip and its stage label (hand-cut files, encoder padding). */
export const BLIND_TEST_DURATION_TOLERANCE_MS = 500;

/** True when a clip of `durationMs` is too long for a stage of `seconds` (shorter clips are the MJ's choice). */
export function exceedsStageDuration(durationMs: number, seconds: number): boolean {
  return durationMs > seconds * 1000 + BLIND_TEST_DURATION_TOLERANCE_MS;
}

/** Validate an uploaded clip and return a tag-free copy and its real length (throws GameRuleError MEDIA_*). */
export function sanitizeAudio(
  data: Buffer,
  maxBytes: number = maxAudioBytes(),
): { data: Buffer; mime: EnigmaAudioMime; durationMs: number } {
  if (data.length > maxBytes) {
    throw new GameRuleError('MEDIA_TOO_LARGE', `Extrait audio trop volumineux (max ${Math.floor(maxBytes / 1024)} Ko).`);
  }
  const mime = detectAudioMime(data);
  if (!mime) throw new GameRuleError('MEDIA_TYPE', 'Format audio non pris en charge : MP3 ou WAV uniquement (convertis un OGG en MP3).');
  let cleaned: Buffer;
  let durationMs: number;
  if (mime === 'audio/mpeg') {
    cleaned = stripMp3Tags(data);
    durationMs = mp3DurationMs(cleaned);
  } else {
    ({ data: cleaned, durationMs } = stripWavMetadata(data));
  }
  // The stage durations are only labels: refuse a clip longer than any stage may be (e.g. the whole song).
  if (exceedsStageDuration(durationMs, MAX_BLIND_TEST_DURATION_SECONDS)) {
    throw invalid(`Extrait trop long (${formatClipDuration(durationMs)}) : ${MAX_BLIND_TEST_DURATION_SECONDS} s maximum.`);
  }
  return { data: cleaned, mime, durationMs };
}

export function isAudioMime(mime: EnigmaMediaMime): mime is EnigmaAudioMime {
  return (ENIGMA_AUDIO_MIMES as readonly string[]).includes(mime);
}

/** One canvas re-encode at a time: bounds peak memory and keeps event-loop stalls short and isolated. */
let reencodeQueue: Promise<unknown> = Promise.resolve();
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = reencodeQueue.then(task, task);
  reencodeQueue = run.catch(() => undefined);
  return run;
}

/**
 * Sanitize, write atomically (temp file + rename) and register an uploaded image.
 * Sanitizing and file I/O stay outside the game lock; only the registry INSERT takes it (fail-fast:
 * GameBusyError -> 409 BUSY), so it never races a player turn or a cron on SQLite.
 */
export async function storeImage(
  raw: Buffer,
  uploadedBy: string,
  options: { maxBytes?: number } = {},
): Promise<StoredMedia> {
  assertUploader(uploadedBy);
  const { data, mime } = await sanitizeImage(raw, options.maxBytes ?? maxImageBytes());
  return writeMedia(data, mime, uploadedBy, null);
}

/** Sanitize (tags removed), write atomically and register a blind test clip (same guarantees as storeImage). */
export async function storeAudio(
  raw: Buffer,
  uploadedBy: string,
  options: { maxBytes?: number } = {},
): Promise<StoredMedia> {
  assertUploader(uploadedBy);
  const { data, mime, durationMs } = sanitizeAudio(raw, options.maxBytes ?? maxAudioBytes());
  return writeMedia(data, mime, uploadedBy, durationMs);
}

/** Back-office upload: the kind comes from the magic bytes only (audio signature, image otherwise). */
export async function storeUploadedMedia(raw: Buffer, uploadedBy: string): Promise<StoredMedia> {
  return detectAudioMime(raw) ? storeAudio(raw, uploadedBy) : storeImage(raw, uploadedBy);
}

function assertUploader(uploadedBy: string): void {
  if (typeof uploadedBy !== 'string' || !uploadedBy.trim()) {
    throw new GameRuleError('FORBIDDEN', 'Auteur du média requis.');
  }
}

async function writeMedia(data: Buffer, mime: EnigmaMediaMime, uploadedBy: string, durationMs: number | null): Promise<StoredMedia> {
  const kind = enigmaMediaKindOf(mime);
  const id = randomUUID();
  const root = mediaRoot(kind);
  const file = mediaFilePath(id, mime, root);
  await fs.mkdir(root, { recursive: true });
  const temp = path.join(root, `.${id}.tmp`);
  await fs.writeFile(temp, data, { flag: 'wx', mode: 0o640 });
  try {
    await fs.rename(temp, file);
    await withGameLock('media-upload', () => EnigmaMedia.create({
      id, kind, mime, size: data.length, uploaded_by: uploadedBy, duration_ms: durationMs,
    }));
  } catch (error) {
    await fs.rm(temp, { force: true });
    await fs.rm(file, { force: true });
    throw error;
  }
  console.log(`[ADMIN] Média ${id} enregistré (${mime}, ${data.length} octets).`);
  return { id, mime, size: data.length, durationMs };
}

/** Load a registered media file; null (with a warning) when unknown, invalid or missing on disk. */
export async function readMedia(id: string): Promise<{ record: EnigmaMedia; mime: EnigmaMediaMime; data: Buffer } | null> {
  if (typeof id !== 'string' || !MEDIA_ID_RE.test(id)) return null;
  const record = await EnigmaMedia.findByPk(id);
  if (!record) return null;
  try {
    const data = await fs.readFile(mediaFilePath(id, record.mime));
    return { record, mime: record.mime, data };
  } catch (error) {
    console.warn(`[WARN] Fichier du média ${id} introuvable sur le disque :`, error);
    return null;
  }
}

/**
 * Open a registered media file for streaming (blind test clips): the size comes from the open file
 * handle (no gap between stat and read) and the caller pipes the stream instead of buffering the file.
 * The stream closes its file handle when it ends, fails or is destroyed. Null when the row or file is missing.
 */
export async function openMediaStream(
  id: string,
): Promise<{ record: EnigmaMedia; mime: EnigmaMediaMime; size: number; stream: import('node:fs').ReadStream } | null> {
  if (typeof id !== 'string' || !MEDIA_ID_RE.test(id)) return null;
  const record = await EnigmaMedia.findByPk(id);
  if (!record) return null;
  let handle: import('node:fs/promises').FileHandle;
  try {
    handle = await fs.open(mediaFilePath(id, record.mime), 'r');
  } catch (error) {
    console.warn(`[WARN] Fichier du média ${id} introuvable sur le disque :`, error);
    return null;
  }
  try {
    const { size } = await handle.stat();
    return { record, mime: record.mime, size, stream: handle.createReadStream() };
  } catch (error) {
    await handle.close().catch(() => undefined);
    console.warn(`[WARN] Fichier du média ${id} illisible :`, error);
    return null;
  }
}

/**
 * Check the media referenced by an enigma payload, inside the caller's transaction:
 * every id must be registered, a Concepteur may only use their own uploads (or ids already
 * attached to the enigma), grid images must be decodable by the bot (PNG/JPEG), and a blind test clip
 * must not outlast its stage by more than BLIND_TEST_DURATION_TOLERANCE_MS (BLIND-06).
 */
export async function assertMediaReferences(
  references: readonly EnigmaMediaReference[],
  options: { actor?: MediaActor | null; alreadyAttached?: readonly string[]; transaction?: Transaction } = {},
): Promise<void> {
  if (!references.length) return;
  const ids = [...new Set(references.map(r => r.id))];
  const rows = await EnigmaMedia.findAll({ where: { id: { [Op.in]: ids } }, transaction: options.transaction });
  const byId = new Map(rows.map(row => [row.id, row]));
  const attached = new Set(options.alreadyAttached ?? []);
  for (const ref of references) {
    const row = byId.get(ref.id);
    if (!row) throw new GameRuleError('MEDIA_MISSING', 'Un média joint est introuvable : renvoie le fichier.');
    if (options.actor?.role === 'concepteur' && row.uploaded_by !== options.actor.discordId && !attached.has(ref.id)) {
      throw new GameRuleError('FORBIDDEN', 'Tu ne peux joindre que les fichiers que tu as envoyés.');
    }
    if (row.kind !== ref.kind) {
      throw new GameRuleError(
        'MEDIA_TYPE',
        ref.kind === 'audio' ? 'Ce champ attend un extrait audio (MP3 ou WAV).' : 'Ce champ attend une image (PNG, JPEG ou WebP).',
      );
    }
    if (ref.requiresDecoding && row.mime === 'image/webp') {
      throw new GameRuleError('MEDIA_TYPE', 'La grille « 4 images » accepte uniquement des images PNG ou JPEG.');
    }
    if (ref.maxDurationSeconds !== undefined && isAudioMime(row.mime)) {
      const durationMs = row.duration_ms ?? await backfillClipDuration(row, options.transaction);
      if (durationMs !== null && exceedsStageDuration(durationMs, ref.maxDurationSeconds)) {
        throw new GameRuleError(
          'MEDIA_DURATION',
          `L’extrait du ${ref.label ?? 'palier'} dure ${formatClipDuration(durationMs)}, attendu ${ref.maxDurationSeconds} s `
          + `(tolérance ${formatClipDuration(BLIND_TEST_DURATION_TOLERANCE_MS)}) : recoupe-le ou change la durée du palier.`,
        );
      }
    }
  }
}

/**
 * Clips uploaded before migration 018 have no recorded length: measure the stored file at the first save
 * that references them, and record it in the caller's transaction (rolled back with a refused save).
 * An unreadable or missing file never blocks the save (null + [WARN]): it is checked again at the next one.
 */
async function backfillClipDuration(row: EnigmaMedia, transaction?: Transaction): Promise<number | null> {
  if (!isAudioMime(row.mime)) return null;
  let durationMs: number;
  try {
    durationMs = audioDurationMs(await fs.readFile(mediaFilePath(row.id, row.mime)), row.mime);
  } catch (error) {
    console.warn(`[WARN] Durée de l'extrait ${row.id} non mesurable, contrôle du palier ignoré :`, error);
    return null;
  }
  await row.update({ duration_ms: durationMs }, { transaction });
  return durationMs;
}

// ---------------------------------------------------------------------------
// Orphan purge (AUD-DATA-01, MEDIA-08)
// ---------------------------------------------------------------------------

/** Unreferenced uploads (abandoned back-office drafts) are kept this long before being purged. */
export const MEDIA_ORPHAN_RETENTION_DAYS = 7;
/**
 * Files younger than this are never treated as orphans: storeImage writes `.<uuid>.tmp`, renames it
 * and only then INSERTs the row, outside the game lock (an upload may be in flight during the purge).
 */
export const MEDIA_ORPHAN_GRACE_MS = 10 * 60_000;
/** At most this many media ids are listed in the [CRON] summary (the count is always exact). */
export const MEDIA_PURGE_LOGGED_IDS = 5;

const MEDIA_FILE_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.(png|jpg|webp|mp3|wav)$/;
const MEDIA_TEMP_RE = /^\.([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.tmp$/;
const UUID_ANYWHERE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi;

export interface MediaPurgeResult {
  rowsDeleted: number;
  orphanFilesDeleted: number;
  tempFilesDeleted: number;
  ignoredEntries: number;
}

/** Every media-id-shaped string anywhere in an unreadable payload (conservative: over-keeps, never under-keeps). */
function scanMediaIds(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(UUID_ANYWHERE_RE)) into.add(match[0].toLowerCase());
  } else if (Array.isArray(value)) {
    for (const item of value) scanMediaIds(item, into);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      scanMediaIds(key, into);
      scanMediaIds(item, into);
    }
  }
}

/**
 * Media ids referenced by any enigma, whatever its status (history may still need `terminee` media).
 * Read raw (bypassing the model's validation hooks) so one corrupted row cannot abort the scan; such a row
 * (invalid payload or retired format) falls back to a raw UUID scan instead of counting as "references nothing".
 */
async function referencedMediaIds(transaction: Transaction): Promise<Set<string>> {
  const rows = await sequelize.query<{ type: string; payload: unknown }>(
    'SELECT type, payload FROM enigmes',
    { type: QueryTypes.SELECT, transaction },
  );
  const referenced = new Set<string>();
  let unreadable = 0;
  for (const row of rows) {
    const format = getEnigmaFormat(row.type);
    if (format) {
      try {
        const payload: unknown = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
        for (const ref of format.mediaReferences?.(format.validatePayload(payload)) ?? []) referenced.add(ref.id);
        continue;
      } catch {
        // Fall through to the conservative scan below.
      }
    }
    unreadable += 1;
    scanMediaIds(row.payload, referenced);
  }
  if (unreadable) {
    console.warn(`[WARN] Purge des médias : ${unreadable} énigme(s) au payload illisible ou au format inconnu, tous les identifiants qu'elles mentionnent sont conservés.`);
  }
  return referenced;
}

async function removeFile(file: string, label: string): Promise<boolean> {
  try {
    await fs.rm(file, { force: true });
    return true;
  } catch (error) {
    console.warn(`[WARN] Purge des médias : suppression de ${label} impossible, nouvel essai à la prochaine purge :`, error);
    return false;
  }
}

/**
 * Daily purge of leaked media (AUD-DATA-01):
 * 1. `enigma_media` rows older than `retentionDays` that no enigma references are deleted (one transaction),
 *    then their files once the transaction is committed (a crash in between leaves an orphan file, caught next run);
 * 2. files under uploads/images/ and uploads/audio/ without a matching row (crash between rename and INSERT) and stale
 *    `.<uuid>.tmp` files are deleted once older than `graceMs`.
 * Anything else in the folder (foreign names, folders, symlinks) is left untouched.
 * Takes the game lock itself (re-entrant under a cron or an interaction lease).
 *
 * Retention counts from the upload (`created_at`), not from the moment a media stopped being referenced:
 * a media detached from its enigma more than `retentionDays` after its upload is purged at the next run.
 *
 * Ages are measured in real time, not on the dev virtual clock (gameNow()): this is storage housekeeping,
 * not a game rule, and both file mtimes and `created_at` (DataTypes.NOW) are written in real time. A shifted
 * /dev horloge would otherwise purge fresh uploads or defeat the grace period of an in-flight upload (AUD-CLK-01).
 */
export async function purgeOrphanMedia(options: { now?: Date; retentionDays?: number; graceMs?: number } = {}): Promise<MediaPurgeResult> {
  // Real time on purpose (not gameNow()): see the doc comment above.
  const now = options.now ?? new Date();
  const retentionDays = options.retentionDays ?? MEDIA_ORPHAN_RETENTION_DAYS;
  const graceMs = options.graceMs ?? MEDIA_ORPHAN_GRACE_MS;
  if (!Number.isFinite(retentionDays) || retentionDays < 0 || !Number.isFinite(graceMs) || graceMs < 0) {
    throw new RangeError('Purge des médias : rétention et délai de grâce doivent être des durées positives.');
  }
  const rowCutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const fileCutoff = now.getTime() - graceMs;

  return withGameLock('media-purge', async () => {
    const result: MediaPurgeResult = { rowsDeleted: 0, orphanFilesDeleted: 0, tempFilesDeleted: 0, ignoredEntries: 0 };

    const { expired, registeredFiles, referenced } = await sequelize.transaction(async transaction => {
      const refs = await referencedMediaIds(transaction);
      const rows = await EnigmaMedia.findAll({ attributes: ['id', 'mime', 'created_at'], transaction });
      const toDelete = rows.filter(row => row.created_at < rowCutoff && !refs.has(row.id));
      if (toDelete.length) {
        await EnigmaMedia.destroy({ where: { id: { [Op.in]: toDelete.map(row => row.id) } }, transaction });
      }
      const doomed = new Set(toDelete.map(row => row.id));
      // Absolute paths: a file stored in the folder of the other kind is an orphan too.
      const kept = new Set(rows.filter(row => !doomed.has(row.id)).map(row => mediaFilePath(row.id, row.mime)));
      return { expired: toDelete, registeredFiles: kept, referenced: refs };
    });
    result.rowsDeleted = expired.length;

    for (const row of expired) {
      await removeFile(mediaFilePath(row.id, row.mime), `du fichier du média ${row.id}`);
    }
    if (expired.length) {
      const listed = expired.slice(0, MEDIA_PURGE_LOGGED_IDS).map(row => row.id).join(', ');
      const more = expired.length > MEDIA_PURGE_LOGGED_IDS ? ', …' : '';
      console.log(`[CRON] Purge des médias : ${expired.length} média(s) envoyé(s) depuis plus de ${retentionDays} jour(s) et non référencé(s) supprimé(s) (${listed}${more}).`);
    }

    for (const kind of ['image', 'audio'] as const) {
      await purgeFolder(mediaRoot(kind), { registeredFiles, referenced, fileCutoff, result });
    }

    if (result.orphanFilesDeleted || result.tempFilesDeleted) {
      console.log(`[CRON] Purge des médias : ${result.orphanFilesDeleted} fichier(s) orphelin(s) et ${result.tempFilesDeleted} fichier(s) temporaire(s) supprimé(s).`);
    }
    if (result.ignoredEntries) {
      console.warn(`[WARN] Purge des médias : ${result.ignoredEntries} entrée(s) inattendue(s) dans le dossier des médias ignorée(s).`);
    }
    return result;
  }, true);
}

/** Second pass of the purge on one media folder (orphan and stale temporary files, see purgeOrphanMedia). */
async function purgeFolder(
  root: string,
  ctx: { registeredFiles: Set<string>; referenced: Set<string>; fileCutoff: number; result: MediaPurgeResult },
): Promise<void> {
  const { registeredFiles, referenced, fileCutoff, result } = ctx;
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[WARN] Purge des médias : lecture du dossier des médias impossible, nouvel essai à la prochaine purge :', error);
    }
    return;
  }

  for (const entry of entries) {
    const fileMatch = MEDIA_FILE_RE.exec(entry.name);
    const tempMatch = fileMatch ? null : MEDIA_TEMP_RE.exec(entry.name);
    if (!entry.isFile() || (!fileMatch && !tempMatch)) {
      result.ignoredEntries += 1;
      continue;
    }
    if (fileMatch && registeredFiles.has(path.join(root, entry.name))) continue;
    const file = path.join(root, entry.name);
    let mtime: number;
    try {
      mtime = (await fs.lstat(file)).mtimeMs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        const id = (fileMatch ?? tempMatch)![1]!;
        console.warn(`[WARN] Purge des médias : lecture de l'entrée ${id} impossible, ignorée jusqu'à la prochaine purge :`, error);
      }
      continue;
    }
    if (mtime > fileCutoff) continue;
    const id = (fileMatch ?? tempMatch)![1]!;
    if (fileMatch && referenced.has(id)) {
      // Possible when the conservative scan of an unreadable payload mentions this id: keep it and flag it.
      console.warn(`[WARN] Purge des médias : le fichier du média ${id} est référencé par une énigme mais non enregistré ; conservé.`);
      continue;
    }
    if (!(await removeFile(file, fileMatch ? `du fichier orphelin ${id}` : `du fichier temporaire ${id}`))) continue;
    if (fileMatch) result.orphanFilesDeleted += 1;
    else result.tempFilesDeleted += 1;
  }
}
