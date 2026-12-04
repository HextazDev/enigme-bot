import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

import { projectRoot } from './runtime/paths';
const envLocalPath = path.join(projectRoot, '.env.local');
const envPath = path.join(projectRoot, '.env');

if (process.env.NODE_ENV !== 'test' && fs.existsSync(envLocalPath)) {
    dotenv.config({ path: envLocalPath });
}
if (process.env.NODE_ENV !== 'test') dotenv.config({ path: envPath });

const config = {
    validateConfig,
    token: process.env.DISCORD_TOKEN,
    clientId: process.env.CLIENT_ID || process.env.DISCORD_CLIENT_ID,
    guildId: process.env.GUILD_ID || process.env.DISCORD_GUILD_ID,
    enigmaChannelId: process.env.ENIGMA_CHANNEL_ID,
    boardChannelId: process.env.BOARD_CHANNEL_ID,
    mjUserId: process.env.MJ_USER_ID,
    roleEnigmeId: process.env.ROLE_ENIGME_ID,
    roleConcepteurEnigmeId: process.env.ROLE_CONCEPTEUR_ENIGME_ID || '',
    alertChannelId: process.env.ALERT_CHANNEL_ID || '',
    seuilStockAlerte: process.env.SEUIL_STOCK_ALERTE?.trim()
      ? Number(process.env.SEUIL_STOCK_ALERTE.trim())
      : 3,
    // Optional Discord role given to the season winner (configured per instance).
    winnerRoleId: process.env.WINNER_ROLE_ID || '',
    kumaPushUrl: process.env.KUMA_PUSH_URL || null,
    kumaPushIntervalSec: Number(process.env.KUMA_PUSH_INTERVAL_SEC || '60'),
    kumaMaxFailures: Number(process.env.KUMA_MAX_FAILURES || '3'),
    // Dev bot only: registers /dev (cron steps, virtual clock). Never set in production.
    devMode: process.env.DEV_MODE === '1',
    // Internal HTTP API for the companion WebApp (disabled unless BOT_API_PORT and BOT_API_SECRET are set).
    botApiPort: process.env.BOT_API_PORT?.trim() ? Number(process.env.BOT_API_PORT.trim()) : null,
    botApiHost: process.env.BOT_API_HOST?.trim() || '127.0.0.1',
    botApiSecret: process.env.BOT_API_SECRET?.trim() || '',
    webPublicUrl: process.env.WEB_PUBLIC_URL?.trim() || '',
    // Max size of an uploaded enigma image (bytes, default 5 MB).
    mediaMaxImageBytes: process.env.MEDIA_MAX_IMAGE_BYTES?.trim()
      ? Number(process.env.MEDIA_MAX_IMAGE_BYTES.trim())
      : 5 * 1024 * 1024,
    // Max size of an uploaded blind test clip (bytes, default 10 MB).
    mediaMaxAudioBytes: process.env.MEDIA_MAX_AUDIO_BYTES?.trim()
      ? Number(process.env.MEDIA_MAX_AUDIO_BYTES.trim())
      : 10 * 1024 * 1024,
};

function validateConfig(): void {
  for (const key of ['token', 'clientId', 'guildId', 'enigmaChannelId', 'boardChannelId', 'mjUserId'] as const) {
    if (!config[key]) throw new Error(`Configuration manquante : ${key}`);
  }
  if (!Number.isInteger(config.seuilStockAlerte) || config.seuilStockAlerte < 0) {
    throw new Error('Configuration invalide : SEUIL_STOCK_ALERTE doit être un entier >= 0');
  }
  if (!Number.isInteger(config.kumaPushIntervalSec) || config.kumaPushIntervalSec <= 0 || !Number.isInteger(config.kumaMaxFailures) || config.kumaMaxFailures <= 0) throw new Error('Configuration de surveillance invalide');
  if (config.kumaPushUrl) {
    try { new URL(config.kumaPushUrl); }
    catch { throw new Error('Configuration de surveillance invalide : KUMA_PUSH_URL'); }
  }
  if (config.botApiPort !== null) {
    if (!Number.isInteger(config.botApiPort) || config.botApiPort < 1 || config.botApiPort > 65535) {
      throw new Error('Configuration invalide : BOT_API_PORT doit être un port valide (1-65535)');
    }
    if (config.botApiSecret.length < 16) {
      throw new Error('Configuration invalide : BOT_API_SECRET doit contenir au moins 16 caractères lorsque BOT_API_PORT est défini');
    }
  }
  if (!Number.isSafeInteger(config.mediaMaxImageBytes) || config.mediaMaxImageBytes <= 0) {
    throw new Error('Configuration invalide : MEDIA_MAX_IMAGE_BYTES doit être un entier > 0');
  }
  if (!Number.isSafeInteger(config.mediaMaxAudioBytes) || config.mediaMaxAudioBytes <= 0) {
    throw new Error('Configuration invalide : MEDIA_MAX_AUDIO_BYTES doit être un entier > 0');
  }
  if (config.webPublicUrl) {
    try {
      const parsed = new URL(config.webPublicUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('protocol');
      }
    } catch {
      throw new Error('Configuration invalide : WEB_PUBLIC_URL doit être une URL http(s) valide');
    }
  }
}
export = config;
