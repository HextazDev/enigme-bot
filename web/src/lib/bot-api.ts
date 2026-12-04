import type {
  AdminConfigResponse,
  AdminEnigmasListResponse,
  AdminQuizQuestionsResponse,
  AdminSaturdayResponse,
  AdminSeasonOptionsResponse,
  AdminSeasonSchedulePreview,
  AdminSeasonScheduleResponse,
  AdminSeasonStartResponse,
  AdminSupervisionResponse,
  BankEnigmaRecord,
  BuiltinSeasonPresetId,
  HallOfFameResponse,
  MagicLinkScope,
  PlaySessionResponse,
  PlayerProfileResponse,
  PublicSeasonResponse,
  QuizQuestionRecord,
  SeasonArchivePublic,
  SeasonConfig,
  WebRole,
} from './types';

export class BotOfflineError extends Error {
  constructor(message = 'Le bot ne répond pas pour le moment.') {
    super(message);
    this.name = 'BotOfflineError';
  }
}

export class BotApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly scope?: MagicLinkScope;

  constructor(status: number, code: string, message: string, scope?: MagicLinkScope) {
    super(message);
    this.name = 'BotApiError';
    this.status = status;
    this.code = code;
    this.scope = scope;
  }
}

function getBotConfig(): { baseUrl: string; secret: string } {
  const baseUrl = (process.env.BOT_API_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
  const secret = process.env.BOT_API_SECRET || '';
  return { baseUrl, secret };
}

async function botRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    actorId?: string;
    body?: unknown;
  } = {},
): Promise<T> {
  const { baseUrl, secret } = getBotConfig();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${secret}`,
    Accept: 'application/json',
  };
  if (options.actorId) headers['X-Actor-Id'] = options.actorId;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new BotOfflineError();
  }

  const text = await response.text();
  let parsed: Record<string, unknown> | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) throw botApiErrorFrom(response.status, parsed, 'Erreur de communication avec le bot.');

  return parsed as T;
}

/** BotApiError from the bot's JSON error body (`error`, `message`, `scope`), with a fallback message. */
function botApiErrorFrom(status: number, parsed: Record<string, unknown> | null, fallbackMessage: string): BotApiError {
  const code = typeof parsed?.error === 'string' ? parsed.error : `HTTP_${status}`;
  const message = typeof parsed?.message === 'string' ? parsed.message : fallbackMessage;
  const scope =
    parsed?.scope === 'motus' || parsed?.scope === 'quiz_duel' || parsed?.scope === 'blind_test'
      ? parsed.scope
      : undefined;
  return new BotApiError(status, code, message, scope);
}

export async function fetchPublicSeason(): Promise<PublicSeasonResponse> {
  return botRequest<PublicSeasonResponse>('/internal/public/season');
}

export async function fetchHallOfFame(): Promise<HallOfFameResponse> {
  return botRequest<HallOfFameResponse>('/internal/public/hall-of-fame');
}

export async function fetchSeasonDetail(seasonNumber: number): Promise<SeasonArchivePublic> {
  return botRequest<SeasonArchivePublic>(`/internal/public/seasons/${seasonNumber}`);
}

export async function fetchPlayerProfile(discordId: string): Promise<PlayerProfileResponse> {
  return botRequest<PlayerProfileResponse>(`/internal/public/players/${encodeURIComponent(discordId)}`);
}

export async function fetchBoardImageRaw(): Promise<{ contentType: string; buffer: ArrayBuffer }> {
  const { baseUrl, secret } = getBotConfig();
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/internal/public/board-image`, {
      headers: { Authorization: `Bearer ${secret}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new BotOfflineError();
  }
  if (!response.ok) {
    throw new BotApiError(response.status, 'BOARD_IMAGE_ERROR', 'Image plateau indisponible.');
  }
  return {
    contentType: response.headers.get('content-type') || 'image/jpeg',
    buffer: await response.arrayBuffer(),
  };
}

export async function fetchActorRole(discordId: string): Promise<WebRole> {
  const res = await botRequest<{ discordId: string; role: WebRole }>(
    `/internal/auth/role/${encodeURIComponent(discordId)}`,
  );
  return res.role;
}

export async function fetchAdminSupervision(actorId: string): Promise<AdminSupervisionResponse> {
  return botRequest<AdminSupervisionResponse>('/internal/admin/supervision', { actorId });
}

export async function fetchAdminConfig(actorId: string): Promise<AdminConfigResponse> {
  return botRequest<AdminConfigResponse>('/internal/admin/config', { actorId });
}

export async function putAdminConfig(actorId: string, body: unknown) {
  return botRequest<Record<string, unknown>>('/internal/admin/config', {
    method: 'PUT',
    actorId,
    body,
  });
}

export async function fetchAdminSaturday(actorId: string): Promise<AdminSaturdayResponse> {
  return botRequest<AdminSaturdayResponse>('/internal/admin/saturday', { actorId });
}

export async function putAdminSaturday(actorId: string, body: unknown): Promise<AdminSaturdayResponse> {
  return botRequest<AdminSaturdayResponse>('/internal/admin/saturday', {
    method: 'PUT',
    actorId,
    body,
  });
}

export async function fetchAdminEnigmas(actorId: string): Promise<AdminEnigmasListResponse> {
  return botRequest<AdminEnigmasListResponse>('/internal/admin/enigmas', { actorId });
}

export async function fetchAdminEnigmaById(actorId: string, id: number): Promise<BankEnigmaRecord> {
  return botRequest<BankEnigmaRecord>(`/internal/admin/enigmas/${id}`, { actorId });
}

export async function createAdminEnigma(actorId: string, body: unknown): Promise<BankEnigmaRecord> {
  return botRequest<BankEnigmaRecord>('/internal/admin/enigmas', {
    method: 'POST',
    actorId,
    body,
  });
}

export async function updateAdminEnigma(actorId: string, id: number, body: unknown): Promise<BankEnigmaRecord> {
  return botRequest<BankEnigmaRecord>(`/internal/admin/enigmas/${id}`, {
    method: 'PUT',
    actorId,
    body,
  });
}

export async function deleteAdminEnigma(actorId: string, id: number): Promise<{ deleted: boolean; id: number }> {
  return botRequest<{ deleted: boolean; id: number }>(`/internal/admin/enigmas/${id}`, {
    method: 'DELETE',
    actorId,
  });
}

export async function postAdminResetCooldown(actorId: string, discordId: string) {
  return botRequest<{ ok: boolean; discordId: string }>('/internal/admin/actions/reset-cooldown', {
    method: 'POST',
    actorId,
    body: { discordId },
  });
}

export async function postAdminEndSeason(actorId: string) {
  return botRequest<Record<string, unknown>>('/internal/admin/actions/end-season', {
    method: 'POST',
    actorId,
    body: {},
  });
}

export interface AdminSeasonTarget {
  modeId: string;
  variantId: string;
  mapId: string;
}

/** Rules of a launch: a builtin preset id or a customised config (validated by the bot). */
export type AdminSeasonRules = BuiltinSeasonPresetId | SeasonConfig;

/** Immediate launch: legacy `presetId` or `seasonConfig`, exactly one of them. */
export type AdminSeasonStartInput = AdminSeasonTarget & ({ presetId: string; seasonConfig?: never } | { seasonConfig: AdminSeasonRules; presetId?: never });

export interface AdminSeasonScheduleInput extends AdminSeasonTarget {
  seasonConfig: AdminSeasonRules;
  /** Paris wall time `YYYY-MM-DDTHH:mm` or an ISO 8601 instant with zone, minute precision. */
  startsAt: string;
}

export async function fetchAdminSeasonOptions(actorId: string): Promise<AdminSeasonOptionsResponse> {
  return botRequest<AdminSeasonOptionsResponse>('/internal/admin/season/options', { actorId });
}

export async function postAdminSeasonStart(actorId: string, input: AdminSeasonStartInput): Promise<AdminSeasonStartResponse> {
  return botRequest<AdminSeasonStartResponse>('/internal/admin/season/start', {
    method: 'POST',
    actorId,
    body: input,
  });
}

export async function postAdminSeasonSchedule(actorId: string, input: AdminSeasonScheduleInput): Promise<AdminSeasonScheduleResponse> {
  return botRequest<AdminSeasonScheduleResponse>('/internal/admin/season/schedule', { method: 'POST', actorId, body: input });
}

/** `updatedAt` is the token read with the schedule: a concurrent change answers `409 SCHEDULE_STALE`. */
export async function putAdminSeasonSchedule(
  actorId: string,
  id: number,
  input: AdminSeasonScheduleInput & { updatedAt: string },
): Promise<AdminSeasonScheduleResponse> {
  return botRequest<AdminSeasonScheduleResponse>(`/internal/admin/season/schedule/${id}`, { method: 'PUT', actorId, body: input });
}

export async function deleteAdminSeasonSchedule(actorId: string, id: number): Promise<AdminSeasonScheduleResponse> {
  return botRequest<AdminSeasonScheduleResponse>(`/internal/admin/season/schedule/${id}`, { method: 'DELETE', actorId });
}

export async function postAdminSeasonScheduleAck(actorId: string, id: number): Promise<AdminSeasonScheduleResponse> {
  return botRequest<AdminSeasonScheduleResponse>(`/internal/admin/season/schedule/${id}/ack`, { method: 'POST', actorId, body: {} });
}

export async function fetchAdminSeasonSchedulePreview(
  actorId: string,
  startsAt: string,
  maxTours?: number,
): Promise<AdminSeasonSchedulePreview> {
  const query = new URLSearchParams({ startsAt });
  if (maxTours !== undefined) query.set('maxTours', String(maxTours));
  return botRequest<AdminSeasonSchedulePreview>(`/internal/admin/season/schedule/preview?${query.toString()}`, { actorId });
}

export interface AdminMediaUploadResponse {
  id: string;
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  size: number;
}

/** Forward an enigma image as a raw binary body (the bot checks magic bytes, size and RBAC). */
export async function uploadAdminMedia(actorId: string, data: ArrayBuffer): Promise<AdminMediaUploadResponse> {
  const { baseUrl, secret } = getBotConfig();
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/internal/admin/media`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secret}`,
        'X-Actor-Id': actorId,
        'Content-Type': 'application/octet-stream',
        Accept: 'application/json',
      },
      body: data,
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new BotOfflineError();
  }
  const text = await response.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const code = typeof parsed?.error === 'string' ? parsed.error : `HTTP_${response.status}`;
    const message = typeof parsed?.message === 'string' ? parsed.message : "Envoi de l'image impossible.";
    throw new BotApiError(response.status, code, message);
  }
  return parsed as unknown as AdminMediaUploadResponse;
}

/** Back-office preview of an uploaded image (MJ: all files, Concepteur: own uploads only). */
export async function fetchAdminMediaRaw(
  actorId: string,
  id: string,
): Promise<{ contentType: string; buffer: ArrayBuffer }> {
  const { baseUrl, secret } = getBotConfig();
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/internal/admin/media/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${secret}`, 'X-Actor-Id': actorId },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new BotOfflineError();
  }
  if (!response.ok) {
    throw new BotApiError(response.status, 'MEDIA_UNAVAILABLE', 'Aperçu indisponible.');
  }
  return {
    contentType: response.headers.get('content-type') || 'application/octet-stream',
    buffer: await response.arrayBuffer(),
  };
}

/** Raw base image of a registered map (MJ only, ids validated against the bot registry). */
export async function fetchAdminSeasonMapImage(
  actorId: string,
  modeId: string,
  mapId: string,
): Promise<{ contentType: string; buffer: ArrayBuffer }> {
  const { baseUrl, secret } = getBotConfig();
  let response: Response;
  try {
    response = await fetch(
      `${baseUrl}/internal/admin/season/maps/${encodeURIComponent(modeId)}/${encodeURIComponent(mapId)}/image`,
      {
        headers: { Authorization: `Bearer ${secret}`, 'X-Actor-Id': actorId },
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      },
    );
  } catch {
    throw new BotOfflineError();
  }
  if (!response.ok) {
    throw new BotApiError(response.status, 'MAP_IMAGE_ERROR', 'Aperçu de map indisponible.');
  }
  return {
    contentType: response.headers.get('content-type') || 'image/png',
    buffer: await response.arrayBuffer(),
  };
}

export async function fetchAdminQuizQuestions(actorId: string): Promise<AdminQuizQuestionsResponse> {
  return botRequest<AdminQuizQuestionsResponse>('/internal/admin/quiz-questions', { actorId });
}

export async function createAdminQuizQuestion(actorId: string, body: unknown): Promise<QuizQuestionRecord> {
  return botRequest<QuizQuestionRecord>('/internal/admin/quiz-questions', {
    method: 'POST',
    actorId,
    body,
  });
}

export async function importAdminQuizQuestions(
  actorId: string,
  body: unknown,
): Promise<{ importedCount: number; questions: QuizQuestionRecord[] }> {
  return botRequest<{ importedCount: number; questions: QuizQuestionRecord[] }>('/internal/admin/quiz-questions/import', {
    method: 'POST',
    actorId,
    body,
  });
}

export async function updateAdminQuizQuestion(
  actorId: string,
  id: number,
  body: unknown,
): Promise<QuizQuestionRecord> {
  return botRequest<QuizQuestionRecord>(`/internal/admin/quiz-questions/${id}`, {
    method: 'PUT',
    actorId,
    body,
  });
}

export async function deleteAdminQuizQuestion(
  actorId: string,
  id: number,
): Promise<{ deleted: boolean; id: number }> {
  return botRequest<{ deleted: boolean; id: number }>(`/internal/admin/quiz-questions/${id}`, {
    method: 'DELETE',
    actorId,
  });
}

export async function fetchPlaySession(token: string): Promise<PlaySessionResponse> {
  return botRequest<PlaySessionResponse>(`/internal/play/${encodeURIComponent(token)}`);
}

/**
 * Clip of a blind test stage behind a magic link, as a stream (never buffered here: AUD-PERF-01).
 * The bot verifies the token, the per-link rate limit (429) and the stage gate (403 STAGE_LOCKED);
 * its JSON error is propagated as a BotApiError. Headers must arrive within the usual 8 s; the body
 * then has 60 s to flow through to the player before the transfer is cut.
 */
export async function fetchBlindTestAudioStream(
  token: string,
  stage: number,
): Promise<{ contentType: string; contentLength: string | null; body: ReadableStream<Uint8Array> }> {
  const { baseUrl, secret } = getBotConfig();
  const headersDeadline = new AbortController();
  const headersTimer = setTimeout(() => headersDeadline.abort(), 8000);
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/internal/play/${encodeURIComponent(token)}/blind-test/audio/${stage}`, {
      headers: { Authorization: `Bearer ${secret}` },
      cache: 'no-store',
      signal: AbortSignal.any([headersDeadline.signal, AbortSignal.timeout(60_000)]),
    });
  } catch {
    throw new BotOfflineError();
  } finally {
    clearTimeout(headersTimer);
  }
  if (!response.ok) {
    const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    throw botApiErrorFrom(response.status, parsed, 'Extrait indisponible.');
  }
  if (!response.body) throw new BotApiError(502, 'MEDIA_UNAVAILABLE', 'Extrait indisponible.');
  return {
    contentType: response.headers.get('content-type') || 'application/octet-stream',
    contentLength: response.headers.get('content-length'),
    body: response.body,
  };
}

export async function postPlayAction(token: string, body: unknown) {
  return botRequest<Record<string, unknown>>(`/internal/play/${encodeURIComponent(token)}/action`, {
    method: 'POST',
    body,
  });
}
