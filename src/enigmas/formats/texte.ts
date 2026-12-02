import { isMarioBonusDie, marioBonusDieLabel } from '../../domain/dice';
import { formatHour, hintHours, rewardBrackets } from '../../domain/schedule';
import { GameRuleError, JsonObject } from '../../domain/types';
import { EnigmaCloseContext, EnigmaFormat, EnigmaPublishContext, GuessEvaluation } from '../format-interface';

export interface TexteEnigmaPayload extends JsonObject {
  enonce: string;
  indices: [string | null, string | null, string | null];
  autoValidate: boolean;
}

export const MAX_TEXTE_ENONCE_LENGTH = 1500;

const PAYLOAD_KEYS = new Set(['enonce', 'indices', 'autoValidate']);
const LEADING_ARTICLES = new Set([
  'le', 'la', 'les', 'l', 'un', 'une', 'des', 'du', 'de', 'd', 'au', 'aux',
]);

/**
 * Pure answer normalization for optional auto-validation:
 * - lowercases, expands common French ligatures (œ -> oe, æ -> ae), strips diacritics
 * - replaces punctuation/apostrophes/hyphens with spaces
 * - strips leading French articles when meaningful tokens remain
 */
export function normalizeAnswer(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

  if (!cleaned) return '';
  const tokens = cleaned.split(/\s+/);
  let start = 0;
  while (start < tokens.length - 1 && LEADING_ARTICLES.has(tokens[start]!)) {
    start += 1;
  }
  return tokens.slice(start).join(' ');
}

function validateTextePayload(raw: unknown): TexteEnigmaPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new GameRuleError('PAYLOAD', "Le payload d'une énigme texte doit être un objet JSON.");
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!PAYLOAD_KEYS.has(key)) {
      throw new GameRuleError('PAYLOAD', `Clé inconnue dans le payload texte : ${key}`);
    }
  }
  if (typeof obj.enonce !== 'string' || !obj.enonce.trim()) {
    throw new GameRuleError('PAYLOAD', "L'énoncé de l'énigme texte est obligatoire.");
  }
  const enonce = obj.enonce.trim();
  if (enonce.length > MAX_TEXTE_ENONCE_LENGTH) {
    throw new GameRuleError('PAYLOAD', `L'énoncé ne peut pas dépasser ${MAX_TEXTE_ENONCE_LENGTH} caractères.`);
  }
  if (!Array.isArray(obj.indices) || obj.indices.length !== 3) {
    throw new GameRuleError('PAYLOAD', 'Le champ indices doit être un tableau de 3 éléments.');
  }
  const indices = obj.indices.map((hint, idx): string | null => {
    if (hint === null || hint === undefined) return null;
    if (typeof hint !== 'string') {
      throw new GameRuleError('PAYLOAD', `L'indice ${idx + 1} doit être une chaîne ou null.`);
    }
    const trimmed = hint.trim();
    return trimmed ? trimmed : null;
  }) as [string | null, string | null, string | null];

  if (typeof obj.autoValidate !== 'boolean') {
    throw new GameRuleError('PAYLOAD', 'Le champ autoValidate doit être un booléen.');
  }

  return {
    enonce,
    indices,
    autoValidate: obj.autoValidate,
  };
}

function publishTexte(ctx: EnigmaPublishContext<TexteEnigmaPayload>): string {
  const [h1, h2, h3] = hintHours(ctx.planning);
  const brackets = rewardBrackets(ctx.planning);
  const rewardsLine = brackets.map(b => `${b.tranche} → ${ctx.rewards[b.index]} pièces`).join(' | ');
  return `${ctx.rolePing}🧩 **ÉNIGME DU JOUR — Tour ${ctx.tour}/${ctx.maxTours}**\n\n${ctx.payload.enonce}`
    + `\n\n💡 *Des indices seront publiés à ${formatHour(h1)}, ${formatHour(h2)} et ${formatHour(h3)}.*`
    + '\n🎲 Utilisez `/deviner [votre réponse]` pour proposer une réponse au Maître du Jeu.'
    + '\n🪙 Chaque proposition rapporte **1 pièce** de participation (max 3/jour).'
    + `\n⏰ **Récompenses :** ${rewardsLine}`;
}

function closeTexte(ctx: EnigmaCloseContext<TexteEnigmaPayload>): string {
  const publishLabel = formatHour(ctx.planning.enigma.publishHour);
  const ile = ctx.gameMode === 'ile_defis';
  let message = `⏰ **FIN DE L'ÉNIGME !** La bonne réponse était : **${ctx.reponsePrincipale}**\n\n`;
  if (ctx.gagnants.length) {
    message += '🏆 **Gagnants :**\n';
    for (const g of ctx.gagnants) {
      const tranche = String(g.tranche);
      const dieRef = typeof g.bonus_de === 'string' ? g.bonus_de : tranche;
      if (ile) {
        message += `• <@${g.discord_id}> — **${ctx.diceLabel(dieRef, ctx.planning)}** (${tranche})\n`;
      } else {
        const marioDie = isMarioBonusDie(g.bonus_de)
          ? ` + **${marioBonusDieLabel(g.bonus_de)}**`
          : '';
        message += `• <@${g.discord_id}> — **+${g.pieces} pièces**${marioDie} (${tranche})\n`;
      }
    }
  } else {
    message += "😢 *Personne n'a trouvé la réponse aujourd'hui...*\n";
  }
  message += `\n🎲 **Le plateau est maintenant ouvert !** Vous pouvez utiliser \`/jouer\` jusqu'à ${publishLabel} demain.`;
  if (ctx.roleEnigmeId) message = `<@&${ctx.roleEnigmeId}>\n${message}`;
  return message;
}

function evaluateTexteGuess(
  guess: string,
  enigma: { payload: TexteEnigmaPayload; reponse_principale: string; synonymes_acceptes: readonly string[] },
): GuessEvaluation {
  if (!enigma.payload.autoValidate) {
    return { matched: false, autoValidated: false };
  }
  const normalizedGuess = normalizeAnswer(guess);
  if (!normalizedGuess) return { matched: false, autoValidated: false };
  const candidates = [enigma.reponse_principale, ...enigma.synonymes_acceptes]
    .map(normalizeAnswer)
    .filter(Boolean);
  const matched = candidates.includes(normalizedGuess);
  return { matched, autoValidated: matched };
}

export const texteFormat: EnigmaFormat<TexteEnigmaPayload> = Object.freeze({
  id: 'texte',
  label: 'Énigme Texte',
  uiMode: 'discord',
  defaultConfig: Object.freeze({}),
  validatePayload: validateTextePayload,
  publish: publishTexte,
  close: closeTexte,
  evaluateGuess: evaluateTexteGuess,
  extractMirror: (payload: TexteEnigmaPayload) => ({
    text: payload.enonce,
    hints: [...payload.indices] as [string | null, string | null, string | null],
  }),
});
