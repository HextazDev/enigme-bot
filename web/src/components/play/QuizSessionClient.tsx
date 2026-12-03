'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { QuizAnswerFeedback, QuizPlayState } from '@/lib/types';

const CHOICE_LETTERS = ['A', 'B', 'C', 'D'] as const;

function formatSec(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1).replace('.', ',')}s`;
}

function duelOutcomeText(duel: NonNullable<QuizPlayState['duel']>): string {
  switch (duel.outcome) {
    case 'won': return `🏆 Victoire ! Tu remportes le pot de ${duel.pot} pièces.`;
    case 'lost': return `Défaite : ton adversaire remporte le pot de ${duel.pot} pièces.`;
    case 'tie': return `Égalité parfaite : tu récupères ta mise de ${duel.stake} pièces.`;
    case 'cancelled': return `Duel annulé : ta mise de ${duel.stake} pièces t’a été rendue.`;
    default: return duel.rivalDone
      ? 'Verdict en cours…'
      : 'En attente de la manche de ton adversaire : le verdict tombera sur Discord dès qu’il aura joué (au plus tard à la fin du tour).';
  }
}

function formatRewardLabel(reward: { pieces: number; etoiles: number }): string {
  const parts: string[] = [];
  if (reward.pieces > 0) parts.push(`${reward.pieces} pièce${reward.pieces > 1 ? 's' : ''}`);
  if (reward.etoiles > 0) parts.push(`${reward.etoiles} Étoile${reward.etoiles > 1 ? 's' : ''}`);
  return parts.length ? parts.join(' + ') : '0 pièce';
}

export function QuizSessionClient({
  token,
  initialState,
}: {
  token: string;
  initialState: QuizPlayState;
}) {
  const [state, setState] = useState<QuizPlayState>(initialState);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastFeedback, setLastFeedback] = useState<{
    feedback: QuizAnswerFeedback;
    correctChoiceLabel: string | null;
  } | null>(null);
  const [remainingMs, setRemainingMs] = useState<number>(initialState.remainingMs ?? initialState.timePerQuestionSec * 1000);

  // Track offset between client wall clock and bot serverTime so countdown stays synced.
  const serverOffsetMsRef = useRef<number>(Date.now() - Date.parse(initialState.serverTime));
  const timedOutIndexRef = useRef<number | null>(null);
  const timeoutRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timeoutRetryRef.current) clearTimeout(timeoutRetryRef.current);
  }, []);

  /** `roundTripMs`: measured request duration; the bot stamped `serverTime` roughly half-way through it. */
  const syncState = useCallback((next: QuizPlayState, roundTripMs = 0) => {
    const parsedServer = Date.parse(next.serverTime);
    if (Number.isFinite(parsedServer)) {
      serverOffsetMsRef.current = Date.now() - (parsedServer + roundTripMs / 2);
    }
    setState(next);
    if (next.phase === 'playing' && next.deadlineAt) {
      const serverNow = Date.now() - serverOffsetMsRef.current;
      setRemainingMs(Math.max(0, Date.parse(next.deadlineAt) - serverNow));
    } else {
      setRemainingMs(0);
    }
  }, []);

  const submitAnswer = useCallback(async (choiceIndex: number | null) => {
    if (busy || state.phase !== 'playing' || !state.currentQuestion) return;
    const activeQuestion = state.currentQuestion;
    setBusy(true);
    setErrorMsg(null);
    const sentAt = Date.now();
    try {
      const res = await fetch(`/api/play/${encodeURIComponent(token)}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'answer',
          questionIndex: activeQuestion.index,
          choiceIndex,
        }),
      });
      const data = (await res.json()) as {
        message?: string;
        result?: { feedback?: QuizAnswerFeedback; state?: QuizPlayState };
      };
      if (!res.ok || !data.result?.state) {
        throw new Error(data.message || 'Impossible de valider ta réponse.');
      }
      if (data.result.feedback) {
        const correctIdx = data.result.feedback.correctIndex;
        setLastFeedback({
          feedback: data.result.feedback,
          correctChoiceLabel: activeQuestion.choices[correctIdx] ?? null,
        });
      }
      syncState(data.result.state, Date.now() - sentAt);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Erreur réseau. Réessaie.');
      if (choiceIndex === null) {
        // The automatic timeout submission failed (network): re-arm it after a short pause instead of freezing at 0 s.
        if (timeoutRetryRef.current) clearTimeout(timeoutRetryRef.current);
        timeoutRetryRef.current = setTimeout(() => {
          timeoutRetryRef.current = null;
          timedOutIndexRef.current = null;
        }, 2000);
      }
    } finally {
      setBusy(false);
    }
  }, [busy, state, syncState, token]);

  async function handleStart() {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    const sentAt = Date.now();
    try {
      const res = await fetch(`/api/play/${encodeURIComponent(token)}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start' }),
      });
      const data = (await res.json()) as { message?: string; result?: QuizPlayState };
      if (!res.ok || !data.result) {
        throw new Error(data.message || 'Impossible de démarrer le quiz.');
      }
      syncState(data.result, Date.now() - sentAt);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Erreur réseau.');
    } finally {
      setBusy(false);
    }
  }

  // Live countdown ticker while playing
  useEffect(() => {
    if (state.phase !== 'playing' || !state.deadlineAt || !state.currentQuestion) return;
    const qIndex = state.currentQuestion.index;
    const deadlineMs = Date.parse(state.deadlineAt);

    const tick = () => {
      const serverNow = Date.now() - serverOffsetMsRef.current;
      const left = Math.max(0, deadlineMs - serverNow);
      setRemainingMs(left);
      if (left <= 0 && !busy && timedOutIndexRef.current !== qIndex) {
        timedOutIndexRef.current = qIndex;
        void submitAnswer(null);
      }
    };

    tick();
    const timer = setInterval(tick, 100);
    return () => clearInterval(timer);
  }, [state.phase, state.deadlineAt, state.currentQuestion, busy, submitAnswer]);

  // Keyboard shortcuts 1..4 while playing
  useEffect(() => {
    if (state.phase !== 'playing' || busy) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const idx = ['1', '2', '3', '4'].indexOf(event.key);
      if (idx >= 0) {
        event.preventDefault();
        void submitAnswer(idx);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state.phase, busy, submitAnswer]);

  const duel = state.contextType === 'board_duel' ? state.duel ?? null : null;

  if (state.phase === 'ready') {
    const superSamedi = state.rankingRewards.some(r => r.etoiles > 0);
    return (
      <div className="mx-auto flex w-full max-w-[780px] flex-1 flex-col justify-center gap-5 px-5 py-10 sm:px-8">
        <div className="card-live flex flex-col gap-5 p-6 sm:p-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="lbl text-[#45C8FF]">
              {duel ? 'Duel 1v1 · Plateau' : superSamedi ? 'Super Samedi · Grand Quiz FFA' : 'Grand Quiz du samedi · Tous contre tous'}
            </span>
            <span className="rounded-full border border-[#2E3849] bg-[#171D29] px-3 py-1 text-[12px] font-semibold text-[#C9D0DC]">
              {state.theme ?? 'Thème aléatoire'}
            </span>
          </div>

          <h1 className="font-display m-0 text-[44px] font-bold leading-[0.94] sm:text-[56px]">
            {duel ? 'PRÊT POUR LE DUEL ?' : 'PRÊT POUR LE GRAND QUIZ ?'}
          </h1>

          <p className="m-0 text-[15px] leading-relaxed text-[#A3ADBF]">
            {duel
              ? 'Ton adversaire reçoit exactement les mêmes questions. Le plus de bonnes réponses l’emporte, puis le temps cumulé départage. '
              : 'Tous les joueurs reçoivent exactement les mêmes questions dans le même ordre. '}
            Le chrono de chaque question est vérifié côté serveur dès son affichage : ne lance la manche que quand tu es prêt.
          </p>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-[#232B3A] bg-[#0D1119] p-4">
              <div className="lbl">Questions</div>
              <div className="font-display mt-1 text-[34px] font-bold leading-none text-[#E8ECF4]">
                {state.totalQuestions}
              </div>
            </div>
            <div className="rounded-xl border border-[#232B3A] bg-[#0D1119] p-4">
              <div className="lbl">Chrono / question</div>
              <div className="font-display mt-1 text-[34px] font-bold leading-none text-[#45C8FF]">
                {state.timePerQuestionSec}s
              </div>
            </div>
            <div className="col-span-2 rounded-xl border border-[#232B3A] bg-[#0D1119] p-4 sm:col-span-1">
              <div className="lbl">{duel ? 'Pot du duel' : '1re place'}</div>
              <div className="font-display mt-1 text-[24px] font-bold leading-tight text-[#F4C152]">
                {duel ? `${duel.pot} pièces` : formatRewardLabel(state.rankingRewards[0])}
              </div>
            </div>
          </div>

          {duel ? (
            <div className="rounded-xl border border-[#1A202C] bg-[#0D1119] px-4 py-3 text-[13px] text-[#A3ADBF]">
              Mise de <strong className="text-[#E8ECF4]">{duel.stake} pièces</strong> chacun, déjà en séquestre. Égalité parfaite : chacun
              récupère sa mise. Sans manche jouée avant la fin du tour, ton adversaire gagne par forfait.
            </div>
          ) : (
            <div className="rounded-xl border border-[#1A202C] bg-[#0D1119] px-4 py-3 text-[13px] text-[#A3ADBF]">
              Podium : <strong className="text-[#F4C152]">1er</strong> {formatRewardLabel(state.rankingRewards[0])} ·{' '}
              <strong className="text-[#D5DBE6]">2e</strong> {formatRewardLabel(state.rankingRewards[1])} ·{' '}
              <strong className="text-[#E0A273]">3e</strong> {formatRewardLabel(state.rankingRewards[2])}
              {state.piecesPerCorrectAnswer > 0
                ? ` · +${state.piecesPerCorrectAnswer} pièce${state.piecesPerCorrectAnswer > 1 ? 's' : ''} / bonne réponse`
                : ''}
            </div>
          )}

          {errorMsg ? (
            <div className="rounded-xl border border-[#6A3030] bg-[#160E10] px-4 py-3 text-[13px] text-[#FF8A8A]">
              {errorMsg}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={handleStart}
              className="h-12 rounded-xl bg-[#45C8FF] px-6 text-[15px] font-bold text-[#04121A] hover:opacity-90 disabled:opacity-50"
            >
              {busy ? 'Lancement…' : 'Commencer la manche'}
            </button>
            <Link
              href="/"
              className="inline-flex h-12 items-center rounded-xl border border-[#2E3849] bg-[#171D29] px-5 text-[14px] font-semibold text-[#E8ECF4] no-underline hover:bg-[#1E2635]"
            >
              Retour au portail
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (state.phase === 'completed' && state.summary) {
    const standing = state.provisionalStanding;
    return (
      <div className="mx-auto flex w-full max-w-[820px] flex-1 flex-col justify-center gap-5 px-5 py-10 sm:px-8">
        <div className="card-gold flex flex-col gap-5 p-6 sm:p-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="lbl text-[#F4C152]">{duel ? 'Manche terminée · Duel 1v1' : 'Manche terminée · Grand Quiz'}</span>
            <span className="rounded-full bg-[#3DD68C]/15 px-3 py-1 text-[12px] font-semibold text-[#3DD68C]">
              Score enregistré
            </span>
          </div>

          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="font-display m-0 text-[52px] font-bold leading-none sm:text-[68px]">
                {state.summary.score}/{state.summary.totalQuestions}
              </h1>
              <div className="mt-1.5 font-mono-code text-[15px] text-[#A3ADBF]">
                Temps total : <strong className="text-[#E8ECF4]">{formatSec(state.summary.totalTimeMs)}</strong>
              </div>
            </div>

            {standing ? (
              <div className="rounded-2xl border border-[#F4C152]/35 bg-[#0D1119] px-5 py-3.5 text-right">
                <div className="lbl text-[#C9A14A]">Rang provisoire</div>
                <div className="font-display mt-1 text-[38px] font-bold leading-none text-[#F4C152]">
                  #{standing.rank}
                  <span className="text-[20px] text-[#8A94A8]">/{standing.totalCompleted}</span>
                </div>
                {standing.tied ? (
                  <div className="mt-0.5 text-[11px] font-semibold text-[#FFB547]">Ex-æquo</div>
                ) : null}
              </div>
            ) : null}
          </div>

          <p className="m-0 text-[14px] leading-relaxed text-[#A3ADBF]">
            {duel ? duelOutcomeText(duel) : 'Le classement définitif et la distribution des récompenses auront lieu à la clôture sur Discord.'}
          </p>

          <div className="flex flex-col gap-2">
            <div className="lbl">Détail de tes réponses</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {state.summary.answers.map(ans => (
                <div
                  key={ans.questionIndex}
                  className={`flex items-center justify-between rounded-xl border px-4 py-2.5 text-[13px] ${
                    ans.isCorrect
                      ? 'border-[#3DD68C]/35 bg-[#3DD68C]/8 text-[#3DD68C]'
                      : 'border-[#6A3030] bg-[#160E10] text-[#FF8A8A]'
                  }`}
                >
                  <span className="font-semibold">
                    Q{ans.questionIndex + 1} · {ans.isCorrect ? 'Bonne réponse' : ans.expired ? 'Temps écoulé' : 'Raté'}
                  </span>
                  <span className="font-mono-code text-[12px] text-[#C9D0DC]">{formatSec(ans.timeMs)}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap gap-3 pt-2">
            <Link
              href="/"
              className="inline-flex h-11 items-center rounded-xl bg-[#45C8FF] px-5 text-[14px] font-semibold text-[#04121A] no-underline hover:opacity-90"
            >
              Voir le portail & classement
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const q = state.currentQuestion;
  if (!q) return null;

  const totalTimerMs = state.timePerQuestionSec * 1000;
  const pct = Math.max(0, Math.min(100, (remainingMs / totalTimerMs) * 100));
  const urgent = remainingMs <= 4000;

  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-1 flex-col justify-center gap-4 px-5 py-8 sm:px-8">
      {/* Previous question instant correction strip */}
      {lastFeedback ? (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-[13px] ${
            lastFeedback.feedback.isCorrect
              ? 'border-[#3DD68C]/40 bg-[#3DD68C]/10 text-[#3DD68C]'
              : 'border-[#6A3030] bg-[#160E10] text-[#FF8A8A]'
          }`}
        >
          <span>
            <strong>Q{lastFeedback.feedback.questionIndex + 1}</strong> :{' '}
            {lastFeedback.feedback.isCorrect
              ? 'Bonne réponse !'
              : lastFeedback.feedback.expired
                ? 'Temps écoulé.'
                : 'Mauvaise réponse.'}
            {!lastFeedback.feedback.isCorrect && lastFeedback.correctChoiceLabel
              ? ` Réponse attendue : ${CHOICE_LETTERS[lastFeedback.feedback.correctIndex]} — ${lastFeedback.correctChoiceLabel}`
              : ''}
          </span>
          <span className="font-mono-code text-[12px] opacity-85">
            {formatSec(lastFeedback.feedback.timeMs)}
          </span>
        </div>
      ) : null}

      <div className="card-surface flex flex-col gap-5 p-6 sm:p-8">
        {/* Header progress + timer */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="rounded-lg bg-[#45C8FF]/15 px-2.5 py-1 font-mono-code text-[13px] font-bold text-[#45C8FF]">
              Q{q.index + 1}/{q.total}
            </span>
            <span className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#8A94A8]">
              {q.theme}
            </span>
          </div>
          <div className="flex items-center gap-4">
            <span className="font-mono-code text-[13px] text-[#A3ADBF]">
              Score : <strong className="text-[#E8ECF4]">{state.currentScore}</strong>
            </span>
            <span
              className={`font-mono-code text-[20px] font-bold tabular-nums ${
                urgent ? 'text-[#FF6B6B]' : 'text-[#45C8FF]'
              }`}
            >
              {formatSec(remainingMs)}
            </span>
          </div>
        </div>

        {/* Countdown bar */}
        <div className="h-2 w-full overflow-hidden rounded-full bg-[#171D29]">
          <div
            className={`h-full transition-[width] duration-100 ${
              urgent ? 'bg-[#FF6B6B]' : 'bg-[#45C8FF]'
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>

        {/* Question text */}
        <h2 className="m-0 text-[22px] font-bold leading-snug text-[#E8ECF4] sm:text-[26px]">
          {q.question}
        </h2>

        {errorMsg ? (
          <div className="rounded-xl border border-[#6A3030] bg-[#160E10] px-4 py-3 text-[13px] text-[#FF8A8A]">
            {errorMsg}
          </div>
        ) : null}

        {/* 4 choices */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {q.choices.map((choice, idx) => (
            <button
              key={idx}
              type="button"
              disabled={busy}
              onClick={() => void submitAnswer(idx)}
              className="group flex min-h-[64px] items-center gap-3.5 rounded-xl border border-[#2E3849] bg-[#11161F] px-4 py-3.5 text-left text-[15px] font-semibold text-[#E8ECF4] transition-colors hover:border-[#45C8FF] hover:bg-[#172130] disabled:opacity-50"
            >
              <span className="font-mono-code grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-[#2E3849] bg-[#0A0D14] text-[13px] font-bold text-[#45C8FF] group-hover:border-[#45C8FF]">
                {CHOICE_LETTERS[idx]}
              </span>
              <span className="leading-snug">{choice}</span>
            </button>
          ))}
        </div>

        <div className="text-[12px] text-[#6B7488]">
          Raccourcis clavier : touches <kbd className="font-mono-code text-[#A3ADBF]">1</kbd> à{' '}
          <kbd className="font-mono-code text-[#A3ADBF]">4</kbd>. Le chrono continue même en cas de rafraîchissement.
        </div>
      </div>
    </div>
  );
}
