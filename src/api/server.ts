import http, { IncomingMessage, Server, ServerResponse } from 'node:http';
import { Client } from 'discord.js';
import { gameNow } from '../utils/clock';
import { resolveActorRole, verifyBearerSecret } from './auth';
import { HttpApiError, readJsonBody, readRawBody, sendBinary, sendError, sendJson, sendStream } from './http';
import { maxUploadBytes } from '../services/media';
import {
  handleAdminCreateEnigma,
  handleAdminCreateQuizQuestion,
  handleAdminDeleteEnigma,
  handleAdminGetMedia,
  handleAdminUploadMedia,
  handleAdminDeleteQuizQuestion,
  handleAdminEndSeason,
  handleAdminGetConfig,
  handleAdminGetEnigma,
  handleAdminGetSaturday,
  handleAdminImportQuizQuestions,
  handleAdminListEnigmas,
  handleAdminListQuizQuestions,
  handleAdminPutConfig,
  handleAdminPutSaturday,
  handleAdminResetCooldown,
  handleAdminSupervision,
  handleAdminUpdateEnigma,
  handleAdminUpdateQuizQuestion,
} from './routes/admin';
import {
  handleAdminScheduleAcknowledge,
  handleAdminScheduleCancel,
  handleAdminScheduleCreate,
  handleAdminSchedulePreview,
  handleAdminScheduleUpdate,
  handleAdminSeasonMapImage,
  handleAdminSeasonOptions,
  handleAdminSeasonStart,
} from './routes/admin-season';
import { handleCreateMagicToken, handleGetPlaySession, handlePostPlayAction } from './routes/play';
import './routes/play-quiz';
import { ensureMotusPlayHandlerRegistered, handleGetMotusSession, handlePostMotusGuess } from './routes/play-motus';
import { ensureBlindTestPlayHandlerRegistered, handleGetBlindTestAudio } from './routes/play-blind-test';
import {
  getPublicBoardImage,
  getPublicHallOfFame,
  getPublicHealth,
  getPublicPlayerProfile,
  getPublicSeason,
  getPublicSeasonDetail,
} from './routes/public';
import config = require('../config');

export interface InternalApiOptions {
  secret: string;
  client?: Client | null;
  now?: () => Date;
}

function headerString(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return value;
}

function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpApiError(400, 'INVALID_PATH', 'Paramètre URL invalide.');
  }
}

function parsePositiveInt(raw: string, label: string): number {
  if (!/^\d+$/.test(raw)) throw new HttpApiError(400, 'INVALID_ID', `${label} invalide.`);
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpApiError(400, 'INVALID_ID', `${label} invalide.`);
  return n;
}

async function resolveAdminActor(req: IncomingMessage, client: Client | null | undefined) {
  const actorId = headerString(req, 'x-actor-id')?.trim();
  if (!actorId) {
    throw new HttpApiError(403, 'FORBIDDEN', 'En-tête X-Actor-Id requis.');
  }
  const role = await resolveActorRole(client, actorId);
  return { discordId: actorId, role };
}

/**
 * Create the internal HTTP server exposing filtered public read models,
 * RBAC-enforced MJ/Concepteur back-office endpoints, and magic-link play endpoints.
 * Protected by constant-time Bearer authentication and intended for private network traffic only.
 */
export function createInternalApiServer(options: InternalApiOptions): Server {
  const { secret, client = null, now = gameNow } = options;

  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      if (!verifyBearerSecret(headerString(req, 'authorization'), secret)) {
        sendJson(res, 401, { error: 'UNAUTHORIZED', message: 'Authentification interne invalide.' });
        return;
      }

      const method = (req.method || 'GET').toUpperCase();
      const parsed = new URL(req.url || '/', 'http://localhost');
      const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
      const currentNow = now();

      // Health
      if (method === 'GET' && pathname === '/internal/health') {
        sendJson(res, 200, await getPublicHealth(client, currentNow));
        return;
      }

      // Public read-only endpoints (strictly zero spoil)
      if (method === 'GET' && pathname === '/internal/public/season') {
        sendJson(res, 200, await getPublicSeason(client, currentNow));
        return;
      }
      if (method === 'GET' && pathname === '/internal/public/board-image') {
        const img = await getPublicBoardImage(client);
        sendBinary(res, 200, img.contentType, img.data);
        return;
      }
      if (method === 'GET' && pathname === '/internal/public/hall-of-fame') {
        sendJson(res, 200, await getPublicHallOfFame(client));
        return;
      }
      const seasonDetailMatch = /^\/internal\/public\/seasons\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && seasonDetailMatch) {
        const seasonNumber = parsePositiveInt(decodeSegment(seasonDetailMatch[1]!), 'Numéro de saison');
        sendJson(res, 200, await getPublicSeasonDetail(client, seasonNumber));
        return;
      }
      const playerMatch = /^\/internal\/public\/players\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && playerMatch) {
        const discordId = decodeSegment(playerMatch[1]!);
        sendJson(res, 200, await getPublicPlayerProfile(client, discordId));
        return;
      }

      // Auth / RBAC role resolution
      const authRoleMatch = /^\/internal\/auth\/role\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && authRoleMatch) {
        const discordId = decodeSegment(authRoleMatch[1]!);
        const role = await resolveActorRole(client, discordId);
        sendJson(res, 200, { discordId, role });
        return;
      }

      // Back-Office endpoints (MJ & Concepteur RBAC enforced server-side)
      if (pathname === '/internal/admin/supervision' && method === 'GET') {
        const actor = await resolveAdminActor(req, client);
        sendJson(res, 200, await handleAdminSupervision(actor, client, currentNow));
        return;
      }
      if (pathname === '/internal/admin/config') {
        const actor = await resolveAdminActor(req, client);
        if (method === 'GET') {
          sendJson(res, 200, await handleAdminGetConfig(actor));
          return;
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          sendJson(res, 200, await handleAdminPutConfig(actor, body, client));
          return;
        }
      }
      if (pathname === '/internal/admin/saturday') {
        const actor = await resolveAdminActor(req, client);
        if (method === 'GET') {
          sendJson(res, 200, await handleAdminGetSaturday(actor));
          return;
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          sendJson(res, 200, await handleAdminPutSaturday(actor, body));
          return;
        }
      }
      if (pathname === '/internal/admin/enigmas') {
        const actor = await resolveAdminActor(req, client);
        if (method === 'GET') {
          sendJson(res, 200, await handleAdminListEnigmas(actor, parsed.searchParams, currentNow));
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          sendJson(res, 201, await handleAdminCreateEnigma(actor, body));
          return;
        }
      }
      const enigmaIdMatch = /^\/internal\/admin\/enigmas\/([^/]+)$/.exec(pathname);
      if (enigmaIdMatch) {
        const actor = await resolveAdminActor(req, client);
        const id = parsePositiveInt(decodeSegment(enigmaIdMatch[1]!), "Identifiant d'énigme");
        if (method === 'GET') {
          sendJson(res, 200, await handleAdminGetEnigma(actor, id));
          return;
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          sendJson(res, 200, await handleAdminUpdateEnigma(actor, id, body));
          return;
        }
        if (method === 'DELETE') {
          sendJson(res, 200, await handleAdminDeleteEnigma(actor, id));
          return;
        }
      }
      if (pathname === '/internal/admin/media' && method === 'POST') {
        // RBAC before reading the body: unauthorized callers never get to stream an upload.
        const actor = await resolveAdminActor(req, client);
        if (actor.role !== 'mj' && actor.role !== 'concepteur') {
          throw new HttpApiError(403, 'FORBIDDEN', 'Accès réservé au Maître du Jeu ou aux Concepteurs.');
        }
        const data = await readRawBody(req, maxUploadBytes());
        sendJson(res, 201, await handleAdminUploadMedia(actor, data));
        return;
      }
      const mediaIdMatch = /^\/internal\/admin\/media\/([^/]+)$/.exec(pathname);
      if (mediaIdMatch && method === 'GET') {
        const actor = await resolveAdminActor(req, client);
        const media = await handleAdminGetMedia(actor, decodeSegment(mediaIdMatch[1]!));
        sendBinary(res, 200, media.contentType, media.data);
        return;
      }
      if (pathname === '/internal/admin/quiz-questions') {
        const actor = await resolveAdminActor(req, client);
        if (method === 'GET') {
          sendJson(res, 200, await handleAdminListQuizQuestions(actor, parsed.searchParams, currentNow));
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          sendJson(res, 201, await handleAdminCreateQuizQuestion(actor, body, currentNow));
          return;
        }
      }
      if (pathname === '/internal/admin/quiz-questions/import' && method === 'POST') {
        const actor = await resolveAdminActor(req, client);
        const body = await readJsonBody(req, 128 * 1024);
        sendJson(res, 201, await handleAdminImportQuizQuestions(actor, body, currentNow));
        return;
      }
      const quizQuestionIdMatch = /^\/internal\/admin\/quiz-questions\/([^/]+)$/.exec(pathname);
      if (quizQuestionIdMatch) {
        const actor = await resolveAdminActor(req, client);
        const id = parsePositiveInt(decodeSegment(quizQuestionIdMatch[1]!), 'Identifiant de question QCM');
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          sendJson(res, 200, await handleAdminUpdateQuizQuestion(actor, id, body));
          return;
        }
        if (method === 'DELETE') {
          sendJson(res, 200, await handleAdminDeleteQuizQuestion(actor, id));
          return;
        }
      }
      if (pathname === '/internal/admin/actions/reset-cooldown' && method === 'POST') {
        const actor = await resolveAdminActor(req, client);
        const body = await readJsonBody(req);
        sendJson(res, 200, await handleAdminResetCooldown(actor, body));
        return;
      }
      if (pathname === '/internal/admin/season/options' && method === 'GET') {
        const actor = await resolveAdminActor(req, client);
        sendJson(res, 200, await handleAdminSeasonOptions(actor, currentNow));
        return;
      }
      if (pathname === '/internal/admin/season/start' && method === 'POST') {
        const actor = await resolveAdminActor(req, client);
        const body = await readJsonBody(req);
        sendJson(res, 200, await handleAdminSeasonStart(actor, body, client, currentNow));
        return;
      }
      if (pathname === '/internal/admin/season/schedule' && method === 'POST') {
        const actor = await resolveAdminActor(req, client);
        const body = await readJsonBody(req);
        sendJson(res, 201, await handleAdminScheduleCreate(actor, body, client, currentNow));
        return;
      }
      if (pathname === '/internal/admin/season/schedule/preview' && method === 'GET') {
        const actor = await resolveAdminActor(req, client);
        sendJson(res, 200, await handleAdminSchedulePreview(actor, parsed.searchParams, currentNow));
        return;
      }
      const scheduleAckMatch = /^\/internal\/admin\/season\/schedule\/([^/]+)\/ack$/.exec(pathname);
      if (scheduleAckMatch && method === 'POST') {
        const actor = await resolveAdminActor(req, client);
        const id = parsePositiveInt(decodeSegment(scheduleAckMatch[1]!), 'Identifiant de programmation');
        const body = await readJsonBody(req);
        sendJson(res, 200, await handleAdminScheduleAcknowledge(actor, id, body, currentNow));
        return;
      }
      const scheduleIdMatch = /^\/internal\/admin\/season\/schedule\/([^/]+)$/.exec(pathname);
      if (scheduleIdMatch && (method === 'PUT' || method === 'DELETE')) {
        const actor = await resolveAdminActor(req, client);
        const id = parsePositiveInt(decodeSegment(scheduleIdMatch[1]!), 'Identifiant de programmation');
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          sendJson(res, 200, await handleAdminScheduleUpdate(actor, id, body, client, currentNow));
        } else {
          sendJson(res, 200, await handleAdminScheduleCancel(actor, id, client, currentNow));
        }
        return;
      }
      const seasonMapImageMatch = /^\/internal\/admin\/season\/maps\/([^/]+)\/([^/]+)\/image$/.exec(pathname);
      if (seasonMapImageMatch && method === 'GET') {
        const actor = await resolveAdminActor(req, client);
        const img = await handleAdminSeasonMapImage(actor, decodeSegment(seasonMapImageMatch[1]!), decodeSegment(seasonMapImageMatch[2]!));
        sendBinary(res, 200, img.contentType, img.data);
        return;
      }
      if (pathname === '/internal/admin/actions/end-season' && method === 'POST') {
        const actor = await resolveAdminActor(req, client);
        sendJson(res, 200, await handleAdminEndSeason(actor, client, currentNow));
        return;
      }

      // Magic-link play endpoints
      ensureMotusPlayHandlerRegistered();
      ensureBlindTestPlayHandlerRegistered();
      if (pathname === '/internal/play/tokens' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 201, await handleCreateMagicToken(body, currentNow));
        return;
      }
      const playMotusGuessMatch = /^\/internal\/play\/([^/]+)\/motus\/guess$/.exec(pathname);
      if (playMotusGuessMatch && method === 'POST') {
        const rawToken = decodeSegment(playMotusGuessMatch[1]!);
        const body = await readJsonBody(req);
        sendJson(res, 200, await handlePostMotusGuess(rawToken, body, currentNow, { client }));
        return;
      }
      const playMotusGetMatch = /^\/internal\/play\/([^/]+)\/motus$/.exec(pathname);
      if (playMotusGetMatch && method === 'GET') {
        const rawToken = decodeSegment(playMotusGetMatch[1]!);
        sendJson(res, 200, await handleGetMotusSession(rawToken, currentNow, { client }));
        return;
      }
      const playBlindAudioMatch = /^\/internal\/play\/([^/]+)\/blind-test\/audio\/([^/]+)$/.exec(pathname);
      if (playBlindAudioMatch && method === 'GET') {
        const clip = await handleGetBlindTestAudio(decodeSegment(playBlindAudioMatch[1]!), decodeSegment(playBlindAudioMatch[2]!), currentNow);
        // No file name (the original never existed server-side anyway) and no referrer: nothing hints at the track.
        await sendStream(res, 200, clip.mime, clip.size, clip.stream, { 'Content-Disposition': 'inline', 'Referrer-Policy': 'no-referrer' });
        return;
      }
      const playActionMatch = /^\/internal\/play\/([^/]+)\/action$/.exec(pathname);
      if (playActionMatch && method === 'POST') {
        const rawToken = decodeSegment(playActionMatch[1]!);
        const body = await readJsonBody(req);
        sendJson(res, 200, await handlePostPlayAction(rawToken, body, currentNow, { client }));
        return;
      }
      const playGetMatch = /^\/internal\/play\/([^/]+)$/.exec(pathname);
      if (playGetMatch && method === 'GET') {
        const rawToken = decodeSegment(playGetMatch[1]!);
        sendJson(res, 200, await handleGetPlaySession(rawToken, currentNow, { client }));
        return;
      }

      sendJson(res, 404, { error: 'NOT_FOUND', message: 'Route interne introuvable.' });
    } catch (error) {
      sendError(res, error);
    }
  });

  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  return server;
}

let runningServer: Server | null = null;

/** Start the internal HTTP server when BOT_API_PORT and BOT_API_SECRET are configured. */
export async function startInternalApi(client: Client): Promise<Server | null> {
  if (!config.botApiPort || !config.botApiSecret) {
    return null;
  }
  if (runningServer) return runningServer;
  const server = createInternalApiServer({
    secret: config.botApiSecret,
    client,
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.botApiPort!, config.botApiHost, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  runningServer = server;
  console.log(`[HEALTH] API interne démarrée sur http://${config.botApiHost}:${config.botApiPort}`);
  return server;
}

/** Stop the internal HTTP server gracefully during bot shutdown (closes idle keep-alive sockets immediately). */
export async function stopInternalApi(): Promise<void> {
  const server = runningServer;
  if (!server) return;
  runningServer = null;
  await new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeIdleConnections?.();
  });
}
