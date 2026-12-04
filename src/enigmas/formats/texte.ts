import { isMarioBonusDie, marioBonusDieLabel } from '../../domain/dice';
import { formatHour, hintHours, rewardBrackets } from '../../domain/schedule';
import { GameRuleError } from '../../domain/types';
import {
  ENIGMA_MEDIA_ID_RE,
  EnigmaCloseContext,
  EnigmaFormat,
  EnigmaMediaPlan,
  EnigmaMediaReference,
  EnigmaMediaStage,
  EnigmaPublishContext,
  GuessEvaluation,
} from '../format-interface';

/** Optional visual layout of a texte enigma (one per enigma). Ids are opaque media UUIDs. */
export type TexteMedia =
  | { layout: 'image'; imageId: string }
  | { layout: 'silhouette'; silhouetteId: string; originalId: string; revealOriginalAtClose: boolean }
  | { layout: 'quatre'; imageIds: string[]; progressive: boolean };

type TexteBasePayload = {
  enonce: string;
  indices: [string | null, string | null, string | null];
  autoValidate: boolean;
};

/** JSON payload of a texte enigma; `media` is present only for visual enigmas (absent = plain text). */
export type TexteEnigmaPayload = TexteBasePayload | (TexteBasePayload & { media: TexteMedia });

export function texteMedia(payload: TexteEnigmaPayload): TexteMedia | null {
  return 'media' in payload ? payload.media : null;
}

export const MAX_TEXTE_ENONCE_LENGTH = 1500;
export const MIN_QUATRE_IMAGES = 2;
export const MAX_QUATRE_IMAGES = 4;

const PAYLOAD_KEYS = new Set(['enonce', 'indices', 'autoValidate', 'media']);
const MEDIA_KEYS: Record<TexteMedia['layout'], readonly string[]> = {
  image: ['layout', 'imageId'],
  silhouette: ['layout', 'silhouetteId', 'originalId', 'revealOriginalAtClose'],
  quatre: ['layout', 'imageIds', 'progressive'],
};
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

function mediaError(message: string): GameRuleError {
  return new GameRuleError('PAYLOAD', `Média joint invalide : ${message}`);
}

function mediaId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !ENIGMA_MEDIA_ID_RE.test(value)) {
    throw mediaError(`${label} doit être un identifiant de média valide.`);
  }
  return value;
}

function mediaFlag(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw mediaError(`${label} doit être un booléen.`);
  return value;
}

function validateTexteMedia(raw: unknown): TexteMedia {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw mediaError('objet JSON attendu.');
  const obj = raw as Record<string, unknown>;
  const layout = obj.layout;
  if (layout !== 'image' && layout !== 'silhouette' && layout !== 'quatre') {
    throw mediaError(`disposition inconnue : ${String(layout)}`);
  }
  const allowed = MEDIA_KEYS[layout];
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw mediaError(`clé inconnue : ${key}`);
  }
  if (layout === 'image') return { layout, imageId: mediaId(obj.imageId, 'imageId') };
  if (layout === 'silhouette') {
    const silhouetteId = mediaId(obj.silhouetteId, 'silhouetteId');
    const originalId = mediaId(obj.originalId, 'originalId');
    if (silhouetteId === originalId) throw mediaError("la silhouette et l'image originale doivent être deux fichiers distincts.");
    return { layout, silhouetteId, originalId, revealOriginalAtClose: mediaFlag(obj.revealOriginalAtClose, 'revealOriginalAtClose') };
  }
  if (!Array.isArray(obj.imageIds) || obj.imageIds.length < MIN_QUATRE_IMAGES || obj.imageIds.length > MAX_QUATRE_IMAGES) {
    throw mediaError(`imageIds doit contenir entre ${MIN_QUATRE_IMAGES} et ${MAX_QUATRE_IMAGES} images.`);
  }
  const imageIds = obj.imageIds.map((id, idx) => mediaId(id, `imageIds[${idx}]`));
  if (new Set(imageIds).size !== imageIds.length) throw mediaError('une même image ne peut pas apparaître deux fois.');
  return { layout, imageIds, progressive: mediaFlag(obj.progressive, 'progressive') };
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

  const base: TexteBasePayload = { enonce, indices, autoValidate: obj.autoValidate };
  if (obj.media === undefined || obj.media === null) return base;
  return { ...base, media: validateTexteMedia(obj.media) };
}

const HINT_STAGES: Partial<Record<EnigmaMediaStage, 1 | 2 | 3>> = { hint1: 1, hint2: 2, hint3: 3 };

/**
 * Pure media schedule of a texte enigma:
 * - image: the image at publication;
 * - silhouette: the silhouette at publication, the original at close when enabled;
 * - quatre: a 2x2 grid; progressive reveals 1 image at publication and one more per hint
 *   (hints past the image count reveal nothing), otherwise the full grid at publication.
 */
function texteMediaPlan(payload: TexteEnigmaPayload, stage: EnigmaMediaStage): EnigmaMediaPlan | null {
  const media = texteMedia(payload);
  if (!media) return null;
  if (media.layout === 'image') {
    return stage === 'publish' ? { kind: 'files', images: [{ id: media.imageId, name: 'enigme' }] } : null;
  }
  if (media.layout === 'silhouette') {
    if (stage === 'publish') return { kind: 'files', images: [{ id: media.silhouetteId, name: 'enigme' }] };
    if (stage === 'close' && media.revealOriginalAtClose) return { kind: 'files', images: [{ id: media.originalId, name: 'reponse' }] };
    return null;
  }
  const count = media.imageIds.length;
  if (stage === 'publish') {
    return { kind: 'grid', imageIds: [...media.imageIds], revealed: media.progressive ? 1 : count, name: 'grille-enigme' };
  }
  const hint = HINT_STAGES[stage];
  if (!hint || !media.progressive) return null;
  const revealed = 1 + hint;
  if (revealed > count) return null;
  return { kind: 'grid', imageIds: [...media.imageIds], revealed, name: `grille-indice-${hint}` };
}

function texteMediaReferences(payload: TexteEnigmaPayload): EnigmaMediaReference[] {
  const media = texteMedia(payload);
  if (!media) return [];
  if (media.layout === 'image') return [{ id: media.imageId, requiresDecoding: false, kind: 'image' }];
  if (media.layout === 'silhouette') {
    return [
      { id: media.silhouetteId, requiresDecoding: false, kind: 'image' },
      { id: media.originalId, requiresDecoding: false, kind: 'image' },
    ];
  }
  return media.imageIds.map(id => ({ id, requiresDecoding: true, kind: 'image' }));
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
  mediaPlan: texteMediaPlan,
  mediaReferences: texteMediaReferences,
  extractMirror: (payload: TexteEnigmaPayload) => ({
    text: payload.enonce,
    hints: [...payload.indices] as [string | null, string | null, string | null],
  }),
});
