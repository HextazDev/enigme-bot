'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { AdminSaturdayResponse } from '@/lib/types';
import { formatHourFr } from '@/lib/format';

interface RewardTriplet {
  pieces: number;
  etoiles: number;
}

interface YoshiConfigState {
  mode: 'bets' | 'event_ranking';
  freeBet: number;
  maxBet: number;
  rankingRewards: [RewardTriplet, RewardTriplet, RewardTriplet];
}

interface QuizConfigState {
  questionCount: number;
  timePerQuestionSec: number;
  theme: string | null;
  rankingRewards: [RewardTriplet, RewardTriplet, RewardTriplet];
  piecesPerCorrectAnswer: number;
}

function parseRewards(rawRewards: unknown): [RewardTriplet, RewardTriplet, RewardTriplet] {
  const list = Array.isArray(rawRewards) ? rawRewards : [];
  const rewardAt = (idx: number, defPieces: number): RewardTriplet => {
    const entry = list[idx] as Record<string, unknown> | undefined;
    return {
      pieces: typeof entry?.pieces === 'number' ? entry.pieces : defPieces,
      etoiles: typeof entry?.etoiles === 'number' ? entry.etoiles : 0,
    };
  };
  return [rewardAt(0, 15), rewardAt(1, 8), rewardAt(2, 4)];
}

function parseYoshiConfig(raw: Record<string, unknown> | undefined): YoshiConfigState {
  const mode = raw?.mode === 'event_ranking' ? 'event_ranking' : 'bets';
  const freeBet = typeof raw?.freeBet === 'number' ? raw.freeBet : 3;
  const maxBet = typeof raw?.maxBet === 'number' ? raw.maxBet : 30;
  return {
    mode,
    freeBet,
    maxBet,
    rankingRewards: parseRewards(raw?.rankingRewards),
  };
}

function parseQuizConfig(raw: Record<string, unknown> | undefined): QuizConfigState {
  const questionCount = typeof raw?.questionCount === 'number' ? raw.questionCount : 5;
  const timePerQuestionSec = typeof raw?.timePerQuestionSec === 'number' ? raw.timePerQuestionSec : 15;
  const theme = typeof raw?.theme === 'string' && raw.theme.trim() ? raw.theme.trim() : null;
  const piecesPerCorrectAnswer = typeof raw?.piecesPerCorrectAnswer === 'number' ? raw.piecesPerCorrectAnswer : 0;
  return {
    questionCount,
    timePerQuestionSec,
    theme,
    rankingRewards: parseRewards(raw?.rankingRewards),
    piecesPerCorrectAnswer,
  };
}

export function SaturdayClient({ initial }: { initial: AdminSaturdayResponse }) {
  const router = useRouter();
  const [rotation, setRotation] = useState<string[]>(() =>
    initial.rotation.length ? [...initial.rotation] : ['yoshi_race'],
  );
  const [yoshiCfg, setYoshiCfg] = useState<YoshiConfigState>(() =>
    parseYoshiConfig(
      initial.eventConfigs.yoshi_race
        ?? (initial.nextPlan.eventId === 'yoshi_race' ? initial.nextPlan.config : undefined),
    ),
  );
  const [quizCfg, setQuizCfg] = useState<QuizConfigState>(() =>
    parseQuizConfig(
      initial.eventConfigs.quiz_duel
        ?? (initial.nextPlan.eventId === 'quiz_duel' ? initial.nextPlan.config : undefined),
    ),
  );
  const [activeTab, setActiveTab] = useState<'yoshi_race' | 'quiz_duel'>(() =>
    initial.nextPlan.eventId === 'quiz_duel' ? 'quiz_duel' : 'yoshi_race',
  );
  const [overrideChoice, setOverrideChoice] = useState<string>(() => {
    if (initial.nextPlan.source !== 'override') return 'rotation';
    if (initial.nextPlan.eventId === 'quiz_duel') return 'quiz_duel';
    return initial.nextPlan.config?.mode === 'event_ranking' ? 'yoshi_ranking' : 'yoshi_bets';
  });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const minBet = yoshiCfg.freeBet > 0 ? yoshiCfg.freeBet : 1;
  const yoshiSuperSamedi = yoshiCfg.rankingRewards[0].etoiles > 0;
  const quizSuperSamedi = quizCfg.rankingRewards[0].etoiles > 0;

  const eventNameById = new Map(initial.registeredEvents.map(e => [e.id, e.name]));

  const matchingQuizStock = quizCfg.theme
    ? (initial.quizBank.themes.find(t => t.theme === quizCfg.theme)?.inStock ?? 0)
    : initial.quizBank.totalInStock;
  const quizStockLow = matchingQuizStock < quizCfg.questionCount;

  function addRotationStep(eventId: string) {
    if (rotation.length >= 20) return;
    setRotation(prev => [...prev, eventId]);
  }

  function removeRotationStep(idx: number) {
    if (rotation.length <= 1) return;
    setRotation(prev => prev.filter((_, i) => i !== idx));
  }

  function moveRotationStep(idx: number, delta: -1 | 1) {
    const target = idx + delta;
    if (target < 0 || target >= rotation.length) return;
    setRotation(prev => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item!);
      return next;
    });
  }

  async function handleSave() {
    setBusy(true);
    setFeedback(null);
    const body: Record<string, unknown> = {
      rotation: rotation.length ? rotation : ['yoshi_race'],
      eventConfigs: {
        ...initial.eventConfigs,
        yoshi_race: yoshiCfg,
        quiz_duel: quizCfg,
      },
    };
    if (overrideChoice === 'rotation') {
      body.clearOverride = true;
    } else if (overrideChoice === 'yoshi_bets') {
      body.override = { eventId: 'yoshi_race', config: { ...yoshiCfg, mode: 'bets' } };
    } else if (overrideChoice === 'yoshi_ranking') {
      body.override = { eventId: 'yoshi_race', config: { ...yoshiCfg, mode: 'event_ranking' } };
    } else if (overrideChoice === 'quiz_duel') {
      body.override = { eventId: 'quiz_duel', config: quizCfg };
    }

    try {
      const res = await fetch('/api/admin/saturday', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) throw new Error(data.message || 'Enregistrement impossible.');
      setFeedback({ kind: 'ok', text: 'Paramètres du samedi enregistrés (applicables au prochain samedi).' });
      router.refresh();
    } catch (error) {
      setFeedback({ kind: 'err', text: error instanceof Error ? error.message : 'Erreur inattendue.' });
    } finally {
      setBusy(false);
    }
  }

  const nextSummary = initial.nextPlan.eventId === 'quiz_duel'
    ? `Grand Quiz FFA · ${typeof initial.nextPlan.config.questionCount === 'number' ? initial.nextPlan.config.questionCount : 5} questions`
    : initial.nextPlan.config?.mode === 'event_ranking'
      ? 'Mode classement'
      : 'Mode paris';

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="lbl">
            Pas de dé le samedi · de {formatHourFr(initial.planning.bets.openHour)} à {formatHourFr(initial.planning.bets.closeHour)}
          </div>
          <h1 className="font-display m-0 mt-1.5 text-[42px] font-bold leading-none">
            ÉVÉNEMENTS DU SAMEDI
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/admin/quiz"
            className="inline-flex h-11 items-center rounded-[10px] border border-[#2E3849] bg-[#171D29] px-4 text-[13px] font-semibold text-[#E8ECF4] no-underline hover:bg-[#1E2635]"
          >
            Banque QCM ({initial.quizBank.totalInStock})
          </Link>
          <button
            type="button"
            disabled={busy}
            onClick={handleSave}
            className="h-11 rounded-[10px] bg-[#45C8FF] px-5 text-[14px] font-semibold text-[#04121A] hover:opacity-90 disabled:opacity-50"
          >
            Enregistrer
          </button>
        </div>
      </div>

      {feedback ? (
        <div
          className={`rounded-xl border px-4 py-3 text-[13px] ${
            feedback.kind === 'ok'
              ? 'border-[#3DD68C]/40 bg-[#3DD68C]/10 text-[#3DD68C]'
              : 'border-[#6A3030] bg-[#160E10] text-[#FF8A8A]'
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {/* Next Saturday status cards */}
      <section className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="card-gold flex flex-col gap-2 p-4.5">
          <div className="flex justify-between">
            <span className="lbl text-[#C9A14A]">Prochain samedi</span>
            <span className="text-[11px] font-bold text-[#F4C152]">
              {initial.isOpen ? 'EN COURS' : 'PROCHAIN'}
            </span>
          </div>
          <div className="font-display text-[26px] font-bold uppercase leading-none">
            {initial.nextPlan.eventName}
          </div>
          <div className="text-[12px] text-[#A3ADBF]">
            {nextSummary} · {initial.nextPlan.source === 'override' ? 'override MJ' : 'par rotation'}
          </div>
        </div>
        <div className="card-surface flex flex-col gap-2 p-4.5">
          <span className="lbl">État actuel</span>
          <div className="font-display text-[26px] font-bold leading-none">
            {initial.isOpen ? 'OUVERT' : initial.enabled ? 'PROGRAMMÉ' : 'DÉSACTIVÉ'}
          </div>
          <div className="text-[12px] text-[#A3ADBF]">
            {initial.modeSupportsSaturday ? 'Mode compatible avec les samedis' : 'Non actif sur ce mode de jeu'}
          </div>
        </div>
        <div className="card-surface flex flex-col gap-2 p-4.5">
          <span className="lbl">Dernier samedi clôturé</span>
          <div className="font-mono-code text-[20px] font-bold">
            {initial.nextPlan.lastCompletedDate ?? 'Aucun'}
          </div>
          <div className="text-[12px] text-[#A3ADBF]">Index de rotation : {initial.nextPlan.rotationIndex}</div>
        </div>
      </section>

      <section className="flex flex-col items-start gap-4 lg:flex-row">
        {/* Rotation + Override */}
        <div className="flex w-full flex-col gap-4 lg:w-[400px]">
          <div className="card-surface overflow-hidden">
            <div className="flex items-center justify-between border-b border-[#232B3A] px-5 py-4">
              <h2 className="m-0 text-[15px] font-semibold">Rotation automatique</h2>
              <span className="text-[12px] text-[#8A94A8]">{rotation.length}/20 étapes</span>
            </div>
            <ol className="m-0 list-none p-3">
              {rotation.map((evId, idx) => (
                <li
                  key={`${evId}-${idx}`}
                  className="flex items-center gap-2.5 border-b border-[#1A202C] px-2 py-2.5 last:border-b-0"
                >
                  <span className="font-display w-5 text-[18px] font-bold text-[#8A94A8]">{idx + 1}</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] font-semibold">{eventNameById.get(evId) ?? evId}</div>
                    <div className="font-mono-code text-[11px] text-[#8A94A8]">{evId}</div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveRotationStep(idx, -1)}
                      aria-label="Monter"
                      className="grid h-7 w-7 place-items-center rounded-md border border-[#2E3849] bg-[#0A0D14] text-[12px] text-[#A3ADBF] disabled:opacity-30"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      disabled={idx === rotation.length - 1}
                      onClick={() => moveRotationStep(idx, 1)}
                      aria-label="Descendre"
                      className="grid h-7 w-7 place-items-center rounded-md border border-[#2E3849] bg-[#0A0D14] text-[12px] text-[#A3ADBF] disabled:opacity-30"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      disabled={rotation.length <= 1}
                      onClick={() => removeRotationStep(idx)}
                      aria-label="Retirer"
                      className="grid h-7 w-7 place-items-center rounded-md border border-[#6A3030] bg-[#160E10] text-[12px] text-[#FF8A8A] disabled:opacity-30"
                    >
                      ×
                    </button>
                  </div>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap gap-2 border-t border-[#1A202C] px-4 py-3">
              {initial.registeredEvents.map(ev => (
                <button
                  key={ev.id}
                  type="button"
                  disabled={rotation.length >= 20}
                  onClick={() => addRotationStep(ev.id)}
                  className="h-8 rounded-lg border border-[#2E3849] bg-[#171D29] px-3 text-[12px] font-semibold text-[#E8ECF4] hover:bg-[#1E2635] disabled:opacity-40"
                >
                  + {ev.name}
                </button>
              ))}
            </div>
          </div>

          <div className="card-live flex flex-col gap-3 p-5">
            <h2 className="m-0 text-[15px] font-semibold">Override du prochain samedi</h2>
            <p className="m-0 text-[13px] leading-relaxed text-[#A3ADBF]">
              Remplace la rotation pour le prochain samedi uniquement. La rotation automatique reprend ensuite.
            </p>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="sat-override" className="text-[13px] font-semibold text-[#A3ADBF]">
                Événement
              </label>
              <select
                id="sat-override"
                value={overrideChoice}
                onChange={e => setOverrideChoice(e.target.value)}
                className="h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3 text-[14px] text-[#E8ECF4]"
              >
                <option value="rotation">Suivre la rotation</option>
                <option value="yoshi_bets">Course de Yoshis · paris</option>
                <option value="yoshi_ranking">Course de Yoshis · classement</option>
                <option value="quiz_duel">Grand Quiz (FFA · WebApp)</option>
              </select>
            </div>
          </div>
        </div>

        {/* Event settings tabs */}
        <div className="card-surface w-full min-w-0 flex-1 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#232B3A] px-5 py-4">
            <div className="inline-flex rounded-[10px] border border-[#232B3A] bg-[#0A0D14] p-0.5">
              <button
                type="button"
                onClick={() => setActiveTab('yoshi_race')}
                className={`h-8.5 rounded-lg px-3.5 text-[13px] font-semibold ${
                  activeTab === 'yoshi_race' ? 'bg-[#E8ECF4] text-[#0A0D14]' : 'text-[#A3ADBF]'
                }`}
              >
                Course de Yoshis
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('quiz_duel')}
                className={`h-8.5 rounded-lg px-3.5 text-[13px] font-semibold ${
                  activeTab === 'quiz_duel' ? 'bg-[#E8ECF4] text-[#0A0D14]' : 'text-[#A3ADBF]'
                }`}
              >
                Grand Quiz (FFA)
              </button>
            </div>

            {activeTab === 'yoshi_race' ? (
              <div className="inline-flex rounded-[10px] border border-[#232B3A] bg-[#0A0D14] p-0.5">
                <button
                  type="button"
                  onClick={() => setYoshiCfg(c => ({ ...c, mode: 'bets' }))}
                  className={`h-8 rounded-lg px-3 text-[12px] font-semibold ${
                    yoshiCfg.mode === 'bets' ? 'bg-[#45C8FF] text-[#04121A]' : 'text-[#A3ADBF]'
                  }`}
                >
                  Paris
                </button>
                <button
                  type="button"
                  onClick={() => setYoshiCfg(c => ({ ...c, mode: 'event_ranking' }))}
                  className={`h-8 rounded-lg px-3 text-[12px] font-semibold ${
                    yoshiCfg.mode === 'event_ranking' ? 'bg-[#45C8FF] text-[#04121A]' : 'text-[#A3ADBF]'
                  }`}
                >
                  Classement
                </button>
              </div>
            ) : (
              <span
                className={`inline-flex h-7 items-center rounded-full px-3 text-[12px] font-semibold ${
                  quizStockLow
                    ? 'bg-[#FF6B6B]/15 text-[#FF8A8A]'
                    : 'bg-[#3DD68C]/12 text-[#3DD68C]'
                }`}
              >
                Stock QCM : {matchingQuizStock} / {quizCfg.questionCount} requis
              </span>
            )}
          </div>

          {activeTab === 'yoshi_race' ? (
            <div className="flex flex-col gap-5 p-5">
              <div className={yoshiCfg.mode === 'bets' ? '' : 'opacity-50'}>
                <div className="lbl mb-2.5">Mise (mode paris)</div>
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="flex flex-col gap-1.5">
                    <label className="text-[12px] font-semibold text-[#A3ADBF]">Minimum</label>
                    <input
                      readOnly
                      value={minBet}
                      className="font-display h-11 rounded-[10px] border border-[#232B3A] bg-[#0D1119] px-3.5 text-[18px] font-bold text-[#8A94A8]"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="yoshi-max" className="text-[12px] font-semibold text-[#A3ADBF]">
                      Maximum
                    </label>
                    <input
                      id="yoshi-max"
                      type="number"
                      min={1}
                      max={1000}
                      value={yoshiCfg.maxBet}
                      onChange={e => setYoshiCfg(c => ({ ...c, maxBet: Math.max(1, Number(e.target.value) || 1) }))}
                      className="font-display h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3.5 text-[18px] font-bold text-[#E8ECF4]"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="yoshi-free" className="text-[12px] font-semibold text-[#A3ADBF]">
                      Offerte
                    </label>
                    <input
                      id="yoshi-free"
                      type="number"
                      min={0}
                      max={100}
                      value={yoshiCfg.freeBet}
                      onChange={e => setYoshiCfg(c => ({ ...c, freeBet: Math.max(0, Number(e.target.value) || 0) }))}
                      className="font-display h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3.5 text-[18px] font-bold text-[#E8ECF4]"
                    />
                  </div>
                </div>
              </div>

              <div className={yoshiCfg.mode === 'event_ranking' ? '' : 'opacity-55'}>
                <div className="lbl mb-2.5">Mode classement · podium</div>
                <div className="grid grid-cols-3 gap-2.5">
                  {(['1er', '2e', '3e'] as const).map((place, idx) => (
                    <div key={place} className="rounded-[10px] border border-[#2E3849] bg-[#0A0D14] p-2.5 text-center">
                      <div
                        className="text-[12px] font-semibold"
                        style={{ color: idx === 0 ? '#F4C152' : idx === 1 ? '#D5DBE6' : '#E0A273' }}
                      >
                        {place}
                      </div>
                      <input
                        type="number"
                        min={0}
                        max={500}
                        value={yoshiCfg.rankingRewards[idx]!.pieces}
                        onChange={e => {
                          const val = Math.max(0, Number(e.target.value) || 0);
                          setYoshiCfg(prev => {
                            const next = structuredClone(prev);
                            next.rankingRewards[idx]!.pieces = val;
                            return next;
                          });
                        }}
                        className="font-display mt-1 w-full bg-transparent text-center text-[24px] font-bold text-[#E8ECF4] focus:outline-none"
                      />
                    </div>
                  ))}
                </div>
                <label className="mt-3 flex items-center gap-2.5 text-[14px]">
                  <input
                    type="checkbox"
                    checked={yoshiSuperSamedi}
                    onChange={e => {
                      const checked = e.target.checked;
                      setYoshiCfg(prev => {
                        const next = structuredClone(prev);
                        next.rankingRewards[0].etoiles = checked ? 1 : 0;
                        return next;
                      });
                    }}
                    className="h-4.5 w-4.5 accent-[#F4C152]"
                  />
                  Super Samedi : une Étoile pour le 1er
                </label>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-5 p-5">
              {quizStockLow ? (
                <div className="rounded-xl border border-[#6A3030] bg-[#160E10] px-4 py-3 text-[13px] text-[#FF8A8A]">
                  Attention : seulement <strong>{matchingQuizStock}</strong> question(s) en stock pour ce réglage (minimum{' '}
                  <strong>{quizCfg.questionCount}</strong>). Si le stock reste insuffisant à l’ouverture, le bot basculera
                  automatiquement vers la Course de Yoshis.
                </div>
              ) : null}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="quiz-count" className="text-[12px] font-semibold text-[#A3ADBF]">
                    Questions (3 à 15)
                  </label>
                  <input
                    id="quiz-count"
                    type="number"
                    min={3}
                    max={15}
                    value={quizCfg.questionCount}
                    onChange={e => setQuizCfg(c => ({
                      ...c,
                      questionCount: Math.max(3, Math.min(15, Number(e.target.value) || 5)),
                    }))}
                    className="font-display h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3.5 text-[18px] font-bold text-[#E8ECF4]"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="quiz-time" className="text-[12px] font-semibold text-[#A3ADBF]">
                    Chrono / question (5 à 60s)
                  </label>
                  <input
                    id="quiz-time"
                    type="number"
                    min={5}
                    max={60}
                    value={quizCfg.timePerQuestionSec}
                    onChange={e => setQuizCfg(c => ({
                      ...c,
                      timePerQuestionSec: Math.max(5, Math.min(60, Number(e.target.value) || 15)),
                    }))}
                    className="font-display h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3.5 text-[18px] font-bold text-[#E8ECF4]"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="quiz-bonus" className="text-[12px] font-semibold text-[#A3ADBF]">
                    Pièces / bonne réponse
                  </label>
                  <input
                    id="quiz-bonus"
                    type="number"
                    min={0}
                    max={50}
                    value={quizCfg.piecesPerCorrectAnswer}
                    onChange={e => setQuizCfg(c => ({
                      ...c,
                      piecesPerCorrectAnswer: Math.max(0, Math.min(50, Number(e.target.value) || 0)),
                    }))}
                    className="font-display h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3.5 text-[18px] font-bold text-[#E8ECF4]"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="quiz-theme" className="text-[12px] font-semibold text-[#A3ADBF]">
                  Pack / thème de questions
                </label>
                <select
                  id="quiz-theme"
                  value={quizCfg.theme ?? ''}
                  onChange={e => setQuizCfg(c => ({ ...c, theme: e.target.value ? e.target.value : null }))}
                  className="h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3 text-[14px] text-[#E8ECF4]"
                >
                  <option value="">Tous les thèmes — tirage aléatoire ({initial.quizBank.totalInStock} en stock)</option>
                  {initial.quizBank.themes.map(t => (
                    <option key={t.theme} value={t.theme}>
                      {t.theme} ({t.inStock} en stock)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="lbl mb-2.5">Podium · récompenses (pièces)</div>
                <div className="grid grid-cols-3 gap-2.5">
                  {(['1er', '2e', '3e'] as const).map((place, idx) => (
                    <div key={place} className="rounded-[10px] border border-[#2E3849] bg-[#0A0D14] p-2.5 text-center">
                      <div
                        className="text-[12px] font-semibold"
                        style={{ color: idx === 0 ? '#F4C152' : idx === 1 ? '#D5DBE6' : '#E0A273' }}
                      >
                        {place}
                      </div>
                      <input
                        type="number"
                        min={0}
                        max={1000}
                        value={quizCfg.rankingRewards[idx]!.pieces}
                        onChange={e => {
                          const val = Math.max(0, Number(e.target.value) || 0);
                          setQuizCfg(prev => {
                            const next = structuredClone(prev);
                            next.rankingRewards[idx]!.pieces = val;
                            return next;
                          });
                        }}
                        className="font-display mt-1 w-full bg-transparent text-center text-[24px] font-bold text-[#E8ECF4] focus:outline-none"
                      />
                    </div>
                  ))}
                </div>
                <label className="mt-3 flex items-center gap-2.5 text-[14px]">
                  <input
                    type="checkbox"
                    checked={quizSuperSamedi}
                    onChange={e => {
                      const checked = e.target.checked;
                      setQuizCfg(prev => {
                        const next = structuredClone(prev);
                        next.rankingRewards[0].etoiles = checked ? 1 : 0;
                        return next;
                      });
                    }}
                    className="h-4.5 w-4.5 accent-[#F4C152]"
                  />
                  Super Samedi : une Étoile pour le 1er du Grand Quiz
                </label>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
