import crypto from 'node:crypto';
import { Client } from 'discord.js';
import config = require('../config');

export type WebRole = 'mj' | 'concepteur' | 'none';

export interface RoleLookupClient {
  guilds?: Pick<Client['guilds'], 'cache' | 'fetch'>;
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/** Constant-time Bearer token comparison (hashes both sides to avoid length-timing side channels). */
export function verifyBearerSecret(authorizationHeader: string | undefined, expectedSecret: string): boolean {
  if (!authorizationHeader || !expectedSecret) return false;
  const prefix = 'Bearer ';
  if (!authorizationHeader.startsWith(prefix)) return false;
  const presented = authorizationHeader.slice(prefix.length).trim();
  if (!presented) return false;
  return crypto.timingSafeEqual(sha256Buffer(presented), sha256Buffer(expectedSecret));
}

/** Resolve the authoritative back-office role of a Discord user on the configured guild (fail-closed). */
export async function resolveActorRole(
  client: RoleLookupClient | null | undefined,
  discordId: string | undefined,
): Promise<WebRole> {
  const id = discordId?.trim();
  if (!id) return 'none';
  if (config.mjUserId && id === config.mjUserId) return 'mj';
  const concepteurRoleId = config.roleConcepteurEnigmeId?.trim();
  const guildId = config.guildId?.trim();
  if (!concepteurRoleId || !guildId || !client?.guilds) return 'none';
  try {
    const guild = client.guilds.cache?.get(guildId) ?? await client.guilds.fetch(guildId);
    if (!guild?.members?.fetch) return 'none';
    const member = await guild.members.fetch(id);
    if (member?.roles?.cache?.has(concepteurRoleId)) return 'concepteur';
    return 'none';
  } catch (error) {
    console.warn(`[WARN] Résolution de rôle Discord impossible pour ${id} :`, error);
    return 'none';
  }
}
