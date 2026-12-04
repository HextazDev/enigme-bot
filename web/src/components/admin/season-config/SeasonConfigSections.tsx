'use client';

import type { AdminConfigResponse, DuelRules, HomestretchRules, SeasonConfig } from '@/lib/types';

/*
 * Rule sections shared by « Configuration de saison » and the « Nouvelle saison » wizard (#85). Controlled
 * components: every edit returns a new config tagged `preset: 'custom'`, the parent owns state and saving.
 */

// Mirrors of src/domain/season-config.ts (web/ never imports the bot): HOMESTRETCH_MAX_TURNS, the
// lastPlaceBonus.pieces bound and homestretchThreshold(). Keep them in step; the bot validates on save anyway.
const HOMESTRETCH_MAX_TURNS = 10;
const HOMESTRETCH_MAX_BONUS_PIECES = 1000;
// Mirrors of DUEL_MAX_STAKE and DUEL_QUIZ_MIN/MAX_QUESTIONS.
const DUEL_MAX_STAKE = 1000;
const DUEL_QUIZ_MIN_QUESTIONS = 3;
const DUEL_QUIZ_MAX_QUESTIONS = 15;
const DUEL_FIELDS: ReadonlyArray<readonly [keyof DuelRules, string, string, number, number, string]> = [
  ['defaultStake', 'Mise d’une case Duel', 'Plafonnée au solde du moins riche des deux', 1, DUEL_MAX_STAKE, 'pièces'],
  ['homestretchStake', 'Mise en Dernière Ligne Droite', 'Remplace la mise des cases Duel pendant la Dernière Ligne Droite', 1, DUEL_MAX_STAKE, 'pièces'],
  ['quizQuestionCount', 'Questions du Quiz 1v1', 'Repli en duel de dés si la banque QCM est trop petite', DUEL_QUIZ_MIN_QUESTIONS, DUEL_QUIZ_MAX_QUESTIONS, 'quest.'],
];

export type SeasonConfigCatalog = Pick<AdminConfigResponse, 'items' | 'eventSpaceEffects'>;

interface SectionProps {
  config: SeasonConfig;
  onChange: (next: SeasonConfig) => void;
}

/** Clone, mutate, tag as customised. */
function edited(config: SeasonConfig, mutate: (next: SeasonConfig) => void): SeasonConfig {
  const next = structuredClone(config);
  mutate(next);
  next.preset = 'custom';
  return next;
}

/** First turn of the Dernière Ligne Droite, capped to the season length; null when disabled (`turns: 0`). */
function homestretchThreshold(turns: number, maxTours: number): number | null {
  const capped = Math.min(turns, maxTours);
  return capped <= 0 ? null : Math.max(1, maxTours - capped + 1);
}

export function Switch({ checked, label, onToggle }: { checked: boolean; label: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${checked ? 'bg-[#45C8FF]' : 'bg-[#232B3A]'}`}
    >
      <span
        className={`absolute top-1 h-5 w-5 rounded-full bg-[#0A0D14] transition-transform ${checked ? 'left-6' : 'left-1 bg-[#8A94A8]'}`}
      />
    </button>
  );
}

export function SeasonEconomySection({ config: cfg, onChange }: SectionProps) {
  function updateNumber(path: 'season' | 'economy', key: string, raw: string) {
    const num = Number(raw);
    if (!Number.isFinite(num)) return;
    onChange(edited(cfg, next => {
      (next[path] as Record<string, unknown>)[key] = Math.trunc(num);
    }));
  }

  function updateRewardBracket(idx: 0 | 1 | 2 | 3, raw: string) {
    const num = Number(raw);
    if (!Number.isFinite(num)) return;
    onChange(edited(cfg, next => {
      next.economy.enigmaRewards[idx] = Math.max(0, Math.trunc(num));
    }));
  }

  return (
    <div className="card-surface flex flex-col gap-1 p-5">
      <h2 className="m-0 mb-2 text-[15px] font-semibold">Saison & économie</h2>
      {[
        { label: 'Durée', desc: 'Nombre de tours de la saison', value: cfg.season.maxTours, unit: 'tours', onChange: (v: string) => updateNumber('season', 'maxTours', v) },
        { label: 'Seuil fantôme', desc: 'Tours consécutifs sans jouer', value: cfg.season.ghostAfterDays, unit: 'tours', onChange: (v: string) => updateNumber('season', 'ghostAfterDays', v) },
        { label: 'Étoiles bonus', desc: 'Tirées parmi les catégories actives', value: cfg.season.bonusStarsCount, unit: '', onChange: (v: string) => updateNumber('season', 'bonusStarsCount', v) },
        { label: 'Prix de l’Étoile', desc: 'Achat sur la case Étoile', value: cfg.economy.starPrice, unit: 'pièces', onChange: (v: string) => updateNumber('economy', 'starPrice', v) },
        { label: 'Étoile via Boo', desc: 'Vol d’une Étoile à un joueur', value: cfg.economy.booStarPrice, unit: 'pièces', onChange: (v: string) => updateNumber('economy', 'booStarPrice', v) },
        { label: 'Case bleue', desc: 'Doublable en Dernière Ligne Droite', value: cfg.economy.blueCoins, unit: 'pièces', onChange: (v: string) => updateNumber('economy', 'blueCoins', v) },
        { label: 'Case rouge', desc: 'Doublable en Dernière Ligne Droite', value: cfg.economy.redCoins, unit: 'pièces', onChange: (v: string) => updateNumber('economy', 'redCoins', v) },
        { label: 'Inventaire', desc: 'Objets portés au maximum (1–5)', value: cfg.economy.inventoryLimit, unit: 'objets', onChange: (v: string) => updateNumber('economy', 'inventoryLimit', v) },
      ].map(row => (
        <div key={row.label} className="flex items-center justify-between gap-3 border-b border-[#1A202C] py-2.5 last:border-b-0">
          <div>
            <div className="text-[14px] font-semibold">{row.label}</div>
            <div className="text-[12px] text-[#8A94A8]">{row.desc}</div>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              aria-label={row.label}
              value={row.value}
              onChange={e => row.onChange(e.target.value)}
              className="font-display h-10 w-18 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] text-center text-[20px] font-bold text-[#E8ECF4]"
            />
            <span className="w-11 text-[12px] text-[#8A94A8]">{row.unit}</span>
          </div>
        </div>
      ))}

      <div className="pt-3">
        <div className="mb-2 text-[13px] font-semibold">Récompenses d’énigme par tranche</div>
        <div className="grid grid-cols-4 gap-2">
          {(['Tranche 1', 'Tranche 2', 'Tranche 3', 'Tranche 4'] as const).map((label, i) => (
            <div key={label} className="flex flex-col items-center gap-1 rounded-[10px] border border-[#232B3A] bg-[#0D1119] p-2">
              <span className="text-[11px] text-[#8A94A8]">{label}</span>
              <input
                type="number"
                aria-label={`Récompense ${label}`}
                value={cfg.economy.enigmaRewards[i as 0 | 1 | 2 | 3]}
                onChange={e => updateRewardBracket(i as 0 | 1 | 2 | 3, e.target.value)}
                className="font-display w-full bg-transparent text-center text-[22px] font-bold text-[#E8ECF4] focus:outline-none"
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function EventsSection({ config: cfg, onChange }: SectionProps) {
  return (
    <div className="card-surface flex flex-col gap-1 p-5">
      <h2 className="m-0 mb-2 text-[15px] font-semibold">Événements</h2>
      {([
        ['hiddenBlocks', 'Blocs cachés', '4 cases secrètes tirées au lancement'],
        ['saturdayBets', 'Événement du samedi', 'Pas de dé, rotation configurable'],
        ['sundayBlackMarket', 'Marché Noir du dimanche', 'Objets rares à la boutique'],
        ['bowser', 'Cases Bowser', 'Pertes lourdes et redistributions'],
        ['coupDuSort', 'Coup du Sort', 'Échanges, loterie, duels'],
        ['miniGames', 'Mini-jeux de plateau', 'Les 3 Coffres, Stop-ou-Encore'],
        ['specialDice', 'Dés spéciaux', '15 % sur les cases bleues'],
        ['enigmaBonusDice', 'Dé bonus d’énigme', 'Or, Argent ou Bronze selon la tranche'],
      ] as const).map(([key, label, desc]) => (
        <div key={key} className="flex items-center justify-between gap-3 border-b border-[#1A202C] py-2.5 last:border-b-0">
          <div>
            <div className="text-[14px] font-semibold">{label}</div>
            <div className="text-[12px] text-[#8A94A8]">{desc}</div>
          </div>
          <Switch checked={cfg.events[key]} label={label} onToggle={() => onChange(edited(cfg, next => { next.events[key] = !next.events[key]; }))} />
        </div>
      ))}
    </div>
  );
}

export function HomestretchSection({ config: cfg, onChange }: SectionProps) {
  const threshold = homestretchThreshold(cfg.homestretch.turns, cfg.season.maxTours);
  const update = (patch: (current: HomestretchRules) => HomestretchRules) =>
    onChange(edited(cfg, next => { next.homestretch = patch(next.homestretch); }));

  return (
    <div className="card-surface flex flex-col gap-1 p-5">
      <h2 className="m-0 mb-2 text-[15px] font-semibold">Dernière Ligne Droite</h2>
      <div className="flex items-center justify-between gap-3 border-b border-[#1A202C] py-2.5">
        <div>
          <div className="text-[14px] font-semibold">Durée</div>
          <div className="text-[12px] text-[#8A94A8]">
            {threshold === null ? 'Désactivée (0 tour)' : `Tours ${threshold} à ${cfg.season.maxTours}, annonce solennelle au premier tour`}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={0}
            max={HOMESTRETCH_MAX_TURNS}
            aria-label="Durée de la Dernière Ligne Droite"
            value={cfg.homestretch.turns}
            onChange={e => {
              const n = Number(e.target.value);
              if (Number.isFinite(n)) update(h => ({ ...h, turns: Math.trunc(n) }));
            }}
            className="font-display h-10 w-18 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] text-center text-[20px] font-bold text-[#E8ECF4]"
          />
          <span className="w-11 text-[12px] text-[#8A94A8]">tours</span>
        </div>
      </div>
      {([
        ['doubleBlueRed', 'Bleues & Rouges ×2', `+${cfg.economy.blueCoins * 2} / -${cfg.economy.redCoins * 2} pièces`],
        ['blackMarketShop', 'Marché Noir en boutique', 'Objets exclusifs ajoutés aux boutiques quotidiennes'],
        ['sameSpaceDuel', 'Duel sur la même case', 'Atterrir sur la case d’un autre joueur déclenche un Duel 1v1 à mise libre'],
      ] as const).map(([key, label, desc]) => (
        <div key={key} className="flex items-center justify-between gap-3 border-b border-[#1A202C] py-2.5">
          <div>
            <div className="text-[14px] font-semibold">{label}</div>
            <div className="text-[12px] text-[#8A94A8]">{desc}</div>
          </div>
          <Switch checked={cfg.homestretch[key]} label={label} onToggle={() => update(h => ({ ...h, [key]: !h[key] }))} />
        </div>
      ))}
      <div className="flex items-center justify-between gap-3 border-b border-[#1A202C] py-2.5">
        <div>
          <div className="text-[14px] font-semibold">Coup de pouce du dernier</div>
          <div className="text-[12px] text-[#8A94A8]">Une seule fois, au(x) dernier(s) actif(s) du classement</div>
        </div>
        <Switch
          checked={cfg.homestretch.lastPlaceBonus.enabled}
          label="Coup de pouce du dernier"
          onToggle={() => update(h => ({ ...h, lastPlaceBonus: { ...h.lastPlaceBonus, enabled: !h.lastPlaceBonus.enabled } }))}
        />
      </div>
      <div className="flex items-center justify-between gap-3 border-b border-[#1A202C] py-2.5">
        <div>
          <div className="text-[14px] font-semibold">Pièces offertes</div>
          <div className="text-[12px] text-[#8A94A8]">Montant du coup de pouce</div>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={0}
            max={HOMESTRETCH_MAX_BONUS_PIECES}
            aria-label="Pièces offertes"
            disabled={!cfg.homestretch.lastPlaceBonus.enabled}
            value={cfg.homestretch.lastPlaceBonus.pieces}
            onChange={e => {
              const n = Number(e.target.value);
              if (Number.isFinite(n)) update(h => ({ ...h, lastPlaceBonus: { ...h.lastPlaceBonus, pieces: Math.min(HOMESTRETCH_MAX_BONUS_PIECES, Math.max(0, Math.trunc(n))) } }));
            }}
            className="font-display h-10 w-18 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] text-center text-[20px] font-bold text-[#E8ECF4] disabled:opacity-45"
          />
          <span className="w-11 text-[12px] text-[#8A94A8]">pièces</span>
        </div>
      </div>
      <div className="flex items-center justify-between gap-3 py-2.5">
        <div>
          <div className="text-[14px] font-semibold">Objet aléatoire</div>
          <div className="text-[12px] text-[#8A94A8]">En plus des pièces, si l’inventaire a de la place</div>
        </div>
        <Switch
          checked={cfg.homestretch.lastPlaceBonus.giveRandomItem}
          label="Objet aléatoire du coup de pouce"
          onToggle={() => update(h => ({ ...h, lastPlaceBonus: { ...h.lastPlaceBonus, giveRandomItem: !h.lastPlaceBonus.giveRandomItem } }))}
        />
      </div>
    </div>
  );
}

export function EventSpaceSection({ config: cfg, onChange, effects }: SectionProps & { effects: SeasonConfigCatalog['eventSpaceEffects'] }) {
  const threshold = homestretchThreshold(cfg.homestretch.turns, cfg.season.maxTours);

  function toggle(id: string) {
    onChange(edited(cfg, next => {
      const enabled = new Set(next.eventSpace.enabledEffects);
      if (enabled.has(id)) enabled.delete(id);
      else enabled.add(id);
      // Catalog order, as the bot normalizes it.
      next.eventSpace = { enabledEffects: effects.map(e => e.id).filter(effectId => enabled.has(effectId)) };
    }));
  }

  return (
    <div className="card-surface flex flex-col gap-1 p-5">
      <h2 className="m-0 mb-1 text-[15px] font-semibold">Case Événement</h2>
      <p className="m-0 mb-2 text-[12px] text-[#8A94A8]">
        Roulette tirant un effet parmi ceux cochés (sur les plateaux qui ont cette case). Si aucun effet n’est actif, la case est neutre.
      </p>
      {([
        ['always', 'Pool standard', 'Actif toute la saison'],
        ['homestretch', 'Pool Dernière Ligne Droite', threshold === null
          ? 'Dernière Ligne Droite désactivée : ces effets ne sortiront pas'
          : `Ajoutés à la roulette à partir du tour ${threshold}`],
      ] as const).map(([tier, title, desc]) => (
        <div key={tier} className="flex flex-col">
          <div className="mt-2 text-[12px] font-semibold uppercase tracking-wide text-[#45C8FF]">{title}</div>
          <div className="mb-1 text-[12px] text-[#8A94A8]">{desc}</div>
          {effects.filter(e => e.tier === tier).map(effect => (
            <div key={effect.id} className="flex items-center justify-between gap-3 border-b border-[#1A202C] py-2 last:border-b-0">
              <div>
                <div className="text-[14px] font-semibold">{effect.label}</div>
                <div className="text-[12px] text-[#8A94A8]">
                  {effect.category === 'positive' ? 'Positif' : effect.category === 'negative' ? 'Négatif' : 'Chaotique'}
                </div>
              </div>
              <Switch
                checked={cfg.eventSpace.enabledEffects.includes(effect.id)}
                label={`${title} : ${effect.label}`}
                onToggle={() => toggle(effect.id)}
              />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function DuelSection({ config: cfg, onChange }: SectionProps) {
  return (
    <div className="card-surface flex flex-col gap-1 p-5">
      <h2 className="m-0 mb-2 text-[15px] font-semibold">Duels 1v1</h2>
      {DUEL_FIELDS.map(([key, label, desc, min, max, unit], index) => (
        <div key={key} className={`flex items-center justify-between gap-3 py-2.5 ${index < DUEL_FIELDS.length - 1 ? 'border-b border-[#1A202C]' : ''}`}>
          <div>
            <div className="text-[14px] font-semibold">{label}</div>
            <div className="text-[12px] text-[#8A94A8]">{desc}</div>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={min}
              max={max}
              aria-label={label}
              value={cfg.duel[key]}
              onChange={e => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) onChange(edited(cfg, next => { next.duel = { ...next.duel, [key]: Math.min(max, Math.max(min, Math.trunc(n))) }; }));
              }}
              className="font-display h-10 w-18 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] text-center text-[20px] font-bold text-[#E8ECF4]"
            />
            <span className="w-11 text-[12px] text-[#8A94A8]">{unit}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

export function ItemsSection({ config: cfg, onChange, items }: SectionProps & { items: SeasonConfigCatalog['items'] }) {
  const shopItems = items.filter(i => !i.dropOnly);
  const enabledCount = shopItems.filter(i => (cfg.items[i.key]?.enabled ?? true)).length;

  function updateItem(key: string, patch: { enabled?: boolean; price?: number }) {
    onChange(edited(cfg, next => {
      const current = next.items[key] ?? { enabled: true };
      next.items[key] = { ...current, ...patch };
    }));
  }

  return (
    <div className="card-surface overflow-hidden">
      <div className="flex items-center justify-between border-b border-[#232B3A] px-5 py-4">
        <h2 className="m-0 text-[15px] font-semibold">Objets</h2>
        <span className="text-[12px] text-[#8A94A8]">
          {enabledCount} actifs sur {shopItems.length}
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr className="text-left">
              <th className="lbl px-5 py-2.5">Objet</th>
              <th className="lbl px-2 py-2.5">Canal</th>
              <th className="lbl px-2 py-2.5 text-right">Prix</th>
              <th className="lbl px-5 py-2.5 text-right">Actif</th>
            </tr>
          </thead>
          <tbody>
            {shopItems.map(item => {
              const rule = cfg.items[item.key] ?? { enabled: true };
              const price = rule.price ?? item.price;
              const isSunday = rule.sundayOnly ?? item.sundayOnly;
              return (
                <tr key={item.key} className="border-t border-[#1A202C]">
                  <td className="px-5 py-2.5">
                    <div className="text-[13px] font-semibold">{item.name}</div>
                    <div className="text-[11px] text-[#8A94A8]">{item.description}</div>
                  </td>
                  <td className="px-2 py-2.5">
                    <span
                      className={`inline-flex h-6 items-center rounded-md px-2 text-[11px] font-semibold ${
                        isSunday ? 'bg-[#B48CFF]/15 text-[#B48CFF]' : 'bg-[#171D29] text-[#A3ADBF]'
                      }`}
                    >
                      {isSunday ? 'Marché Noir' : 'Boutique'}
                    </span>
                  </td>
                  <td className="px-2 py-2.5 text-right">
                    <input
                      type="number"
                      aria-label={`Prix de ${item.name}`}
                      value={price}
                      onChange={e => {
                        const n = Number(e.target.value);
                        if (Number.isFinite(n)) updateItem(item.key, { price: Math.max(0, Math.trunc(n)) });
                      }}
                      className="font-display h-8 w-14 rounded-lg border border-[#2E3849] bg-[#0A0D14] text-center text-[17px] font-bold text-[#E8ECF4]"
                    />
                  </td>
                  <td className="px-5 py-2.5 text-right">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rule.enabled}
                      aria-label={`Activer ${item.name}`}
                      onClick={() => updateItem(item.key, { enabled: !rule.enabled })}
                      className={`relative h-6 w-11 rounded-full transition-colors ${rule.enabled ? 'bg-[#45C8FF]' : 'bg-[#232B3A]'}`}
                    >
                      <span
                        className={`absolute top-0.5 h-5 w-5 rounded-full transition-transform ${
                          rule.enabled ? 'left-5.5 bg-[#0A0D14]' : 'left-0.5 bg-[#8A94A8]'
                        }`}
                      />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Full rules editor (no planning): used as is by the wizard; Config composes the sections with its planning card. */
export function SeasonRulesEditor({ config, onChange, catalog }: SectionProps & { catalog: SeasonConfigCatalog }) {
  return (
    <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
      <div className="flex flex-col gap-5">
        <SeasonEconomySection config={config} onChange={onChange} />
        <EventsSection config={config} onChange={onChange} />
        <HomestretchSection config={config} onChange={onChange} />
      </div>
      <div className="flex flex-col gap-5">
        <ItemsSection config={config} onChange={onChange} items={catalog.items} />
        <EventSpaceSection config={config} onChange={onChange} effects={catalog.eventSpaceEffects} />
        <DuelSection config={config} onChange={onChange} />
      </div>
    </div>
  );
}
