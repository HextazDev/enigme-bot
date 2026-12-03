import { GameRuleError, JsonObject } from '../domain/types';
import { EnigmaFormat, isEnigmaUiMode } from './format-interface';
import { blindTestFormat } from './formats/blind-test';
import { motusFormat } from './formats/motus';
import { texteFormat } from './formats/texte';

function assertValidFormat(format: unknown): asserts format is EnigmaFormat<JsonObject> {
  if (!format || typeof format !== 'object') {
    throw new TypeError("Le format d'énigme doit être un objet.");
  }
  const candidate = format as Record<string, unknown>;
  if (typeof candidate.id !== 'string' || !candidate.id.trim()) {
    throw new TypeError("Le format d'énigme doit déclarer un identifiant non vide.");
  }
  if (typeof candidate.label !== 'string' || !candidate.label.trim()) {
    throw new TypeError(`Le format "${candidate.id}" doit déclarer un label non vide.`);
  }
  if (!isEnigmaUiMode(candidate.uiMode)) {
    throw new TypeError(`Le format "${candidate.id}" doit déclarer un uiMode canonique ('discord' ou 'web').`);
  }
  for (const method of ['validatePayload', 'publish', 'close'] as const) {
    if (typeof candidate[method] !== 'function') {
      throw new TypeError(`Le format "${candidate.id}" doit implémenter ${method}().`);
    }
  }
  if (candidate.validateAnswer !== undefined && typeof candidate.validateAnswer !== 'function') {
    throw new TypeError(`Le format "${candidate.id}" : validateAnswer doit être une fonction.`);
  }
  if (candidate.evaluateGuess !== undefined && typeof candidate.evaluateGuess !== 'function') {
    throw new TypeError(`Le format "${candidate.id}" : evaluateGuess doit être une fonction.`);
  }
  for (const optional of ['extractMirror', 'mediaPlan', 'mediaReferences'] as const) {
    if (candidate[optional] !== undefined && typeof candidate[optional] !== 'function') {
      throw new TypeError(`Le format "${candidate.id}" : ${optional} doit être une fonction.`);
    }
  }
}

export class EnigmaFormatRegistry {
  private readonly formats = new Map<string, EnigmaFormat<JsonObject>>();

  register<TPayload extends JsonObject>(format: EnigmaFormat<TPayload>): void {
    assertValidFormat(format);
    if (this.formats.has(format.id)) {
      throw new Error(`Format d'énigme déjà enregistré : ${format.id}`);
    }
    this.formats.set(format.id, format as unknown as EnigmaFormat<JsonObject>);
  }

  unregister(formatId: string): boolean {
    return this.formats.delete(formatId);
  }

  get(formatId: string): EnigmaFormat<JsonObject> | null {
    return this.formats.get(formatId) ?? null;
  }

  require(formatId: string): EnigmaFormat<JsonObject> {
    const format = this.formats.get(formatId);
    if (!format) {
      throw new GameRuleError('FORMAT', `Format d'énigme inconnu : ${formatId}`);
    }
    return format;
  }

  list(): EnigmaFormat<JsonObject>[] {
    return [...this.formats.values()];
  }
}

const defaultRegistry = new EnigmaFormatRegistry();
defaultRegistry.register(texteFormat);
defaultRegistry.register(motusFormat);
defaultRegistry.register(blindTestFormat);
console.log(`[REGISTRY] ${defaultRegistry.list().length} format(s) d'énigme enregistré(s) : ${defaultRegistry.list().map(f => f.id).join(', ')}`);

export function registerEnigmaFormat<TPayload extends JsonObject>(format: EnigmaFormat<TPayload>): void {
  defaultRegistry.register(format);
}

export function unregisterEnigmaFormat(formatId: string): boolean {
  return defaultRegistry.unregister(formatId);
}

export function getEnigmaFormat(formatId: string): EnigmaFormat<JsonObject> | null {
  return defaultRegistry.get(formatId);
}

export function requireEnigmaFormat(formatId: string): EnigmaFormat<JsonObject> {
  return defaultRegistry.require(formatId);
}

export function listEnigmaFormats(): EnigmaFormat<JsonObject>[] {
  return defaultRegistry.list();
}
