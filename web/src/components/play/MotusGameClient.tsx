'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { MotusLetterStatus, MotusPlayState } from '@/lib/types';
import { BrandMark } from '../BrandLogo';
import { CheckIcon } from '../Icons';
import { PlayerAvatar } from '../PlayerAvatar';

const KEYBOARD_ROWS = ['AZERTYUIOP', 'QSDFGHJKLM', 'WXCVBN'] as const;

const STATUS_RANK: Record<MotusLetterStatus, number> = {
  absent: 1,
  present: 2,
  correct: 3,
};

function formatCloseHour(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

function formatParisTime(iso: string | null): string | null {
  if (!iso) return null;
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Europe/Paris',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return null;
  }
}

function bonusDieDisplay(die: string | null): { title: string; range: string } | null {
  if (die === 'gold') return { title: "DÉ D'OR", range: '1 à 10, pour ton prochain lancer' };
  if (die === 'silver') return { title: "DÉ D'ARGENT", range: '1 à 6, pour ton prochain lancer' };
  if (die === 'bronze') return { title: 'DÉ DE BRONZE', range: '1 à 3, pour ton prochain lancer' };
  if (die === 'chocolat') return { title: 'DÉ EN CHOCOLAT', range: 'Bonus île aux défis' };
  return null;
}

function normalizeTypedKey(key: string): string | null {
  if (key.length !== 1) return null;
  const cleaned = key
    .replace(/œ/gi, 'OE')
    .replace(/æ/gi, 'AE')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  if (/^[A-Z]$/.test(cleaned)) return cleaned;
  return null;
}

function tileSizeClasses(wordLength: number): { cell: string; ring: string; font: string } {
  if (wordLength <= 6) {
    return {
      cell: 'h-[48px] w-[48px] sm:h-[62px] sm:w-[62px] rounded-[10px] sm:rounded-[12px]',
      ring: 'h-[38px] w-[38px] sm:h-[50px] sm:w-[50px]',
      font: 'text-[28px] sm:text-[36px]',
    };
  }
  if (wordLength <= 8) {
    return {
      cell: 'h-[40px] w-[40px] sm:h-[54px] sm:w-[54px] rounded-[8px] sm:rounded-[10px]',
      ring: 'h-[32px] w-[32px] sm:h-[44px] sm:w-[44px]',
      font: 'text-[24px] sm:text-[32px]',
    };
  }
  return {
    cell: 'h-[30px] w-[30px] sm:h-[44px] sm:w-[44px] rounded-[6px] sm:rounded-[9px]',
    ring: 'h-[24px] w-[24px] sm:h-[36px] sm:w-[36px]',
    font: 'text-[18px] sm:text-[26px]',
  };
}

export function MotusGameClient({
  token,
  initialState,
  discordUrl,
}: {
  token: string;
  initialState: MotusPlayState;
  discordUrl?: string;
}) {
  const [state, setState] = useState<MotusPlayState>(initialState);
  const initialDraft = initialState.revealFirstLetter && initialState.firstLetter ? initialState.firstLetter : '';
  const [current, setCurrent] = useState<string>(initialDraft);
  const [message, setMessage] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [showGridInResult, setShowGridInResult] = useState<boolean>(false);

  const lockedPrefix = state.revealFirstLetter && state.firstLetter ? state.firstLetter : '';
  const minLength = lockedPrefix.length;

  const keyStates = useMemo(() => {
    const map: Record<string, MotusLetterStatus> = {};
    for (const attempt of state.attempts) {
      for (let i = 0; i < attempt.word.length; i += 1) {
        const ch = attempt.word[i]!;
        const st = attempt.statuses[i]!;
        const prev = map[ch];
        if (!prev || STATUS_RANK[st] > STATUS_RANK[prev]) {
          map[ch] = st;
        }
      }
    }
    return map;
  }, [state.attempts]);

  const submitGuess = useCallback(async () => {
    if (submitting || state.completed) return;
    if (current.length < state.wordLength) {
      setMessage(`Il faut ${state.wordLength} lettres.`);
      return;
    }
    setSubmitting(true);
    setMessage('');
    try {
      const res = await fetch(`/api/play/${encodeURIComponent(token)}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word: current }),
      });
      const data = (await res.json()) as {
        result?: MotusPlayState;
        message?: string;
      };
      if (!res.ok) {
        setMessage(data.message || 'Proposition refusée.');
        return;
      }
      if (data.result) {
        const next = data.result;
        setState(next);
        setCurrent(next.revealFirstLetter && next.firstLetter ? next.firstLetter : '');
      }
    } catch {
      setMessage('Connexion au bot impossible. Réessaie dans un instant.');
    } finally {
      setSubmitting(false);
    }
  }, [submitting, state.completed, state.wordLength, current, token]);

  const handleKey = useCallback(
    (key: string) => {
      if (state.completed || submitting) return;
      if (key === 'DEL') {
        setCurrent(prev => (prev.length > minLength ? prev.slice(0, -1) : prev));
        setMessage('');
        return;
      }
      if (key === 'OK') {
        void submitGuess();
        return;
      }
      setCurrent(prev => {
        if (prev.length >= state.wordLength) return prev;
        return prev + key;
      });
      setMessage('');
    },
    [state.completed, submitting, minLength, state.wordLength, submitGuess],
  );

  useEffect(() => {
    if (state.completed) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Backspace') {
        e.preventDefault();
        handleKey('DEL');
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        handleKey('OK');
        return;
      }
      const letter = normalizeTypedKey(e.key);
      if (letter) {
        e.preventDefault();
        handleKey(letter);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state.completed, handleKey]);

  const closeLabel = formatCloseHour(state.closeHour);
  const sizes = tileSizeClasses(state.wordLength);
  const attemptIndex = Math.min(state.attempts.length + (state.completed ? 0 : 1), state.maxAttempts);
  const currentAttemptReward =
    state.rewardsByAttempt[Math.min(state.attempts.length, state.rewardsByAttempt.length - 1)] ?? 0;
  const currentDieMeta = bonusDieDisplay(state.currentBracketBonusDie);
  const wonDieMeta = bonusDieDisplay(state.bonusDie);
  const completedTime = formatParisTime(state.completedAt);

  // =========================================================================
  // RESULT SCREEN (Matches Motus-resultat.dc.html & Motus-resultat-desktop.dc.html)
  // =========================================================================
  if (state.completed) {
    const wordLetters = (state.secretWord ?? '').split('');
    const resultTileClass =
      state.wordLength <= 7
        ? 'h-[52px] w-[44px] sm:h-[82px] sm:w-[70px] rounded-[10px] sm:rounded-[14px] text-[30px] sm:text-[46px]'
        : 'h-[42px] w-[32px] sm:h-[64px] sm:w-[54px] rounded-[8px] sm:rounded-[12px] text-[22px] sm:text-[36px]';

    return (
      <div className="flex min-h-screen flex-col bg-[#0A0D14] text-[#E8ECF4]">
        <header className="border-b border-[#1A202C]">
          <div className="mx-auto flex max-w-[1200px] items-center justify-between gap-4 px-5 py-3.5 sm:px-8">
            <div className="flex items-center gap-3">
              <BrandMark size={30} />
              <div>
                <div className="font-display text-[24px] font-bold leading-none tracking-[0.03em]">MOTUS</div>
                <div className="text-[12px] text-[#8A94A8]">{state.titre}</div>
              </div>
            </div>
            <span
              className={`inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold ${
                state.solved
                  ? 'bg-[#3DD68C]/12 text-[#3DD68C]'
                  : 'bg-[#FFB547]/12 text-[#FFB547]'
              }`}
            >
              {state.solved ? <CheckIcon size={13} /> : null}
              {state.solved ? 'Validé' : 'Terminé'}
            </span>
          </div>
        </header>

        <main className="mx-auto flex w-full max-w-[1200px] flex-1 flex-wrap items-center gap-10 px-5 py-8 sm:px-8 sm:py-12">
          <section className="flex min-w-0 flex-[3_1_520px] flex-col items-center gap-5 text-center sm:items-start sm:text-left">
            <div className="lbl">
              {state.solved
                ? `Trouvé en ${state.attempts.length} essai${state.attempts.length > 1 ? 's' : ''}`
                : `Essais épuisés (${state.attempts.length}/${state.maxAttempts})`}
              {completedTime ? ` · ${completedTime}` : ''}
            </div>

            {wordLetters.length > 0 ? (
              <div
                className="flex flex-wrap justify-center gap-1.5 sm:justify-start sm:gap-2"
                aria-label={`Le mot était ${state.secretWord}`}
              >
                {wordLetters.map((ch, idx) => (
                  <div
                    key={idx}
                    className={`font-display grid place-items-center font-bold ${resultTileClass} ${
                      state.solved
                        ? 'bg-[#45C8FF] text-[#04121A]'
                        : 'border border-[#2E3849] bg-[#171D29] text-[#E8ECF4]'
                    }`}
                  >
                    {ch}
                  </div>
                ))}
              </div>
            ) : null}

            <div className="flex gap-1.5" aria-hidden="true">
              {Array.from({ length: state.maxAttempts }, (_, i) => {
                const isWinningStep = state.solved && i === state.attempts.length - 1;
                const isUsed = i < state.attempts.length;
                return (
                  <span
                    key={i}
                    className="h-2 w-7 rounded-full sm:w-9"
                    style={{
                      backgroundColor: isWinningStep ? '#45C8FF' : isUsed ? '#2E3849' : '#1A202C',
                    }}
                  />
                );
              })}
            </div>

            <h1 className="font-display m-0 text-[52px] font-bold leading-[0.92] uppercase sm:text-[82px]">
              {state.solved
                ? `BIEN JOUÉ, ${state.player.username}.`
                : `BIEN TENTÉ, ${state.player.username}.`}
            </h1>

            <p className="m-0 max-w-[520px] text-[15px] leading-relaxed text-[#A3ADBF] sm:text-[17px]">
              {state.solved && state.winnerRank
                ? `Tu es le ${state.winnerRank === 1 ? '1er' : `${state.winnerRank}e`} à trouver aujourd’hui. Le mot reste secret pour les autres jusqu’à ${closeLabel}.`
                : `Le mot reste secret pour les autres joueurs jusqu’à la clôture à ${closeLabel}.`}
            </p>

            <div className="flex flex-wrap justify-center gap-3 sm:justify-start">
              {discordUrl ? (
                <a
                  href={discordUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-[50px] items-center rounded-xl bg-[#45C8FF] px-5.5 text-[15px] font-semibold text-[#04121A] no-underline hover:opacity-90"
                >
                  Retourner sur Discord
                </a>
              ) : null}
              <Link
                href="/"
                className="inline-flex h-[50px] items-center rounded-xl border border-[#2E3849] bg-[#171D29] px-5.5 text-[15px] font-semibold text-[#E8ECF4] no-underline hover:bg-[#1E2635]"
              >
                Voir le classement
              </Link>
              <button
                type="button"
                onClick={() => setShowGridInResult(v => !v)}
                className="inline-flex h-[50px] items-center rounded-xl border border-[#232B3A] bg-transparent px-4 text-[14px] font-semibold text-[#A3ADBF] hover:border-[#2E3849] hover:text-[#E8ECF4]"
              >
                {showGridInResult ? 'Masquer mes essais' : 'Voir mes essais'}
              </button>
            </div>

            {showGridInResult ? (
              <div className="mt-2 flex flex-col gap-1.5 rounded-2xl border border-[#232B3A] bg-[#11161F] p-4">
                {state.attempts.map((row, rIdx) => (
                  <div key={rIdx} className="flex gap-1.5">
                    {row.word.split('').map((ch, cIdx) => {
                      const st = row.statuses[cIdx];
                      return (
                        <div
                          key={cIdx}
                          className={`font-display grid h-9 w-9 place-items-center rounded-lg text-[20px] font-bold ${
                            st === 'correct'
                              ? 'bg-[#45C8FF] text-[#04121A]'
                              : st === 'present'
                                ? 'bg-[#171D29] text-[#E8ECF4]'
                                : 'bg-[#141A24] text-[#6B7488]'
                          }`}
                        >
                          <span
                            className={
                              st === 'present'
                                ? 'grid h-7 w-7 place-items-center rounded-full border-2 border-[#FFB547]'
                                : ''
                            }
                          >
                            {ch}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            ) : null}
          </section>

          <aside className="flex w-full min-w-0 flex-[2_1_320px] flex-col gap-3.5">
            {state.gameMode !== 'ile_defis' ? (
              <div className="card-surface flex items-center justify-between gap-4 p-5 sm:p-6">
                <div>
                  <div className="lbl">Récompense</div>
                  <div className="mt-1 text-[13px] text-[#A3ADBF]">
                    {state.solved
                      ? `essai ${state.attempts.length}/${state.maxAttempts}`
                      : 'participation'}
                  </div>
                </div>
                <div className="font-display text-[56px] font-bold leading-none">
                  +{state.rewardPieces}
                  <span className="ml-1.5 text-[20px] text-[#A3ADBF]">
                    pièce{state.rewardPieces > 1 ? 's' : ''}
                  </span>
                </div>
              </div>
            ) : null}

            {state.solved && wonDieMeta ? (
              <div className="card-gold flex items-center gap-4 p-5 sm:p-6">
                <svg
                  width="44"
                  height="44"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="#F4C152"
                  strokeWidth="1.8"
                  aria-hidden="true"
                  className="shrink-0"
                >
                  <rect x="3" y="3" width="18" height="18" rx="4" />
                  <circle cx="8.5" cy="8.5" r="1.3" fill="#F4C152" />
                  <circle cx="15.5" cy="15.5" r="1.3" fill="#F4C152" />
                  <circle cx="12" cy="12" r="1.3" fill="#F4C152" />
                </svg>
                <div>
                  <div className="lbl text-[#C9A14A]">Bonus</div>
                  <div className="font-display text-[32px] font-bold leading-none text-[#F4C152]">
                    {wonDieMeta.title}
                  </div>
                  <div className="mt-1 text-[13px] text-[#A3ADBF]">{wonDieMeta.range}</div>
                </div>
              </div>
            ) : null}

            <div className="text-[13px] text-[#8A94A8]">
              Ce lien est maintenant clos. Il ne peut plus servir.
            </div>
          </aside>
        </main>
      </div>
    );
  }

  // =========================================================================
  // ACTIVE GAME SCREEN (Matches Motus-mobile.dc.html & Motus-desktop.dc.html)
  // =========================================================================
  return (
    <div className="flex min-h-screen flex-col bg-[#0A0D14] text-[#E8ECF4]">
      <header className="border-b border-[#1A202C]">
        <div className="mx-auto flex max-w-[1200px] items-center justify-between gap-3 px-4 py-3 sm:px-8 sm:py-3.5">
          <div className="flex items-center gap-2.5 sm:gap-3">
            <BrandMark size={28} />
            <div>
              <div className="font-display text-[22px] font-bold leading-none tracking-[0.03em] sm:text-[26px]">
                MOTUS
              </div>
              <div className="text-[11px] text-[#8A94A8] sm:text-[12px]">{state.titre}</div>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <span className="hidden items-center gap-1.5 text-[13px] text-[#A3ADBF] sm:inline-flex">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v5l3 2" />
              </svg>
              Lien valable jusqu’à <span className="font-mono-code text-[#E8ECF4]">{closeLabel}</span>
            </span>

            <div className="flex h-9 items-center gap-2 rounded-full border border-[#232B3A] bg-[#11161F] pr-3 pl-1">
              <PlayerAvatar
                username={state.player.username}
                avatarUrl={state.player.avatarUrl}
                size={28}
              />
              <span className="text-[13px] font-semibold sm:text-[14px]">{state.player.username}</span>
            </div>
          </div>
        </div>
      </header>

      {/* Mobile status bar */}
      <div className="flex items-center justify-between px-4 py-2.5 text-[12px] text-[#A3ADBF] sm:hidden">
        <span>
          Essai <strong className="text-[#E8ECF4]">{attemptIndex}</strong> sur {state.maxAttempts}
        </span>
        <span className="inline-flex items-center gap-1.5">
          Valable jusqu’à <span className="font-mono-code text-[#E8ECF4]">{closeLabel}</span>
        </span>
      </div>

      <main className="mx-auto flex w-full max-w-[1200px] flex-1 flex-col items-center justify-between gap-4 px-2 py-2 sm:flex-row sm:items-start sm:gap-10 sm:px-8 sm:py-8">
        {/* Grid + Keyboard column */}
        <section className="flex w-full min-w-0 flex-1 flex-col items-center gap-3.5 sm:gap-5">
          <div
            role="grid"
            aria-label={`Grille Motus, ${state.wordLength} lettres, ${state.maxAttempts} essais`}
            className="flex flex-col gap-1.5 sm:gap-2"
          >
            {Array.from({ length: state.maxAttempts }, (_, r) => {
              const submitted = state.attempts[r];
              const isActiveRow = r === state.attempts.length && !state.completed;

              return (
                <div
                  key={r}
                  role="row"
                  className="grid gap-1.5 sm:gap-2"
                  style={{ gridTemplateColumns: `repeat(${state.wordLength}, auto)` }}
                >
                  {Array.from({ length: state.wordLength }, (_, c) => {
                    if (submitted) {
                      const ch = submitted.word[c] ?? '';
                      const st = submitted.statuses[c] ?? 'absent';
                      const aria = `${ch}, ${st === 'correct' ? 'bien placée' : st === 'present' ? 'mal placée' : 'absente'}`;
                      return (
                        <div
                          key={c}
                          role="gridcell"
                          aria-label={aria}
                          className={`font-display grid place-items-center font-bold ${sizes.cell} ${sizes.font} ${
                            st === 'correct'
                              ? 'bg-[#45C8FF] text-[#04121A]'
                              : st === 'present'
                                ? 'bg-[#171D29] text-[#E8ECF4]'
                                : 'bg-[#141A24] text-[#6B7488]'
                          }`}
                        >
                          <span
                            className={
                              st === 'present'
                                ? `grid place-items-center rounded-full border-[3px] border-[#FFB547] ${sizes.ring}`
                                : ''
                            }
                          >
                            {ch}
                          </span>
                        </div>
                      );
                    }

                    if (isActiveRow) {
                      const ch = current[c] ?? '';
                      const isCursor = c === current.length;
                      const isLockedFirst = c === 0 && Boolean(lockedPrefix);
                      return (
                        <div
                          key={c}
                          role="gridcell"
                          aria-label={ch || 'vide'}
                          className={`font-display grid place-items-center border-2 font-bold ${sizes.cell} ${sizes.font} ${
                            isCursor ? 'border-[#45C8FF]' : 'border-[#2E3849]'
                          } ${
                            isLockedFirst
                              ? 'bg-[#0E1B25] text-[#45C8FF]'
                              : ch
                                ? 'text-[#E8ECF4]'
                                : 'text-[#4A5468]'
                          }`}
                        >
                          {ch || '·'}
                        </div>
                      );
                    }

                    return (
                      <div
                        key={c}
                        role="gridcell"
                        aria-label="vide"
                        className={`font-display grid place-items-center border border-[#1F2633] font-bold ${sizes.cell} ${sizes.font}`}
                      />
                    );
                  })}
                </div>
              );
            })}
          </div>

          {message ? (
            <div
              role="status"
              className="rounded-xl border border-[#5A4318] bg-[#17130B] px-4 py-2 text-center text-[13px] font-medium text-[#FFB547] sm:text-[14px]"
            >
              {message}
            </div>
          ) : null}

          {/* Mobile compact legend */}
          <div className="flex justify-center gap-4 text-[11px] text-[#A3ADBF] sm:hidden">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-[3px] bg-[#45C8FF]" />
              Bien placée
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-full border-2 border-[#FFB547]" />
              Mal placée
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-[3px] bg-[#232B3A]" />
              Absente
            </span>
          </div>

          {/* Virtual AZERTY keyboard */}
          <div className="flex w-full max-w-[580px] flex-col gap-1.5 rounded-2xl border border-[#1A202C] bg-[#0D1119] p-2 sm:gap-2 sm:p-3.5">
            {KEYBOARD_ROWS.map((rowStr, ri) => (
              <div key={ri} className="flex justify-center gap-1 sm:gap-1.5">
                {ri === 2 ? (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleKey('OK')}
                    aria-label="Valider le mot"
                    className="h-12 flex-[1.7] rounded-lg bg-[#45C8FF] px-2 text-[13px] font-semibold text-[#04121A] transition-opacity hover:opacity-90 disabled:opacity-50 sm:h-[52px] sm:flex-none sm:w-[98px] sm:rounded-[10px] sm:text-[14px]"
                  >
                    {submitting ? '…' : 'Valider'}
                  </button>
                ) : null}

                {rowStr.split('').map(ch => {
                  const st = keyStates[ch];
                  const tone =
                    st === 'correct'
                      ? 'bg-[#45C8FF] text-[#04121A]'
                      : st === 'present'
                        ? 'bg-[#2A2416] text-[#FFB547] ring-2 ring-inset ring-[#FFB547]'
                        : st === 'absent'
                          ? 'bg-[#10141C] text-[#4A5468]'
                          : 'bg-[#1E2533] text-[#E8ECF4] hover:bg-[#273042]';
                  return (
                    <button
                      key={ch}
                      type="button"
                      disabled={submitting}
                      onClick={() => handleKey(ch)}
                      aria-label={ch}
                      className={`h-12 flex-1 rounded-lg text-[15px] font-semibold transition-colors disabled:opacity-60 sm:h-[52px] sm:flex-none sm:w-[46px] sm:rounded-[10px] sm:text-[16px] ${tone}`}
                    >
                      {ch}
                    </button>
                  );
                })}

                {ri === 2 ? (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleKey('DEL')}
                    aria-label="Effacer une lettre"
                    className="h-12 flex-[1.4] rounded-lg bg-[#1E2533] px-2 text-[16px] font-semibold text-[#E8ECF4] hover:bg-[#273042] disabled:opacity-50 sm:h-[52px] sm:flex-none sm:w-[74px] sm:rounded-[10px]"
                  >
                    ⌫
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </section>

        {/* Desktop info sidebar */}
        <aside className="hidden w-[300px] shrink-0 flex-col gap-4 lg:flex">
          <div className="card-surface flex flex-col gap-1.5 p-5">
            <div className="lbl">Essai</div>
            <div className="font-display text-[56px] font-bold leading-none">
              {attemptIndex}
              <span className="text-[26px] text-[#8A94A8]">/{state.maxAttempts}</span>
            </div>
          </div>

          <div className="card-surface flex flex-col gap-3 p-5">
            <div className="lbl">Lecture de la grille</div>
            <span className="flex items-center gap-2.5 text-[14px]">
              <span className="h-[18px] w-[18px] rounded-[4px] bg-[#45C8FF]" />
              Lettre bien placée
            </span>
            <span className="flex items-center gap-2.5 text-[14px]">
              <span className="h-[18px] w-[18px] rounded-full border-[3px] border-[#FFB547]" />
              Lettre présente, mal placée
            </span>
            <span className="flex items-center gap-2.5 text-[14px]">
              <span className="h-[18px] w-[18px] rounded-[4px] bg-[#232B3A]" />
              Absente du mot
            </span>
          </div>

          <div className="card-surface flex flex-col gap-2 p-5">
            <div className="lbl">Récompense si trouvé maintenant</div>
            {state.gameMode === 'ile_defis' ? (
              <div className="font-display text-[32px] font-bold leading-none text-[#F4C152]">
                {currentDieMeta?.title ?? 'Dé bonus'}
              </div>
            ) : (
              <div className="font-display text-[36px] font-bold leading-none">
                +{currentAttemptReward} pièce{currentAttemptReward > 1 ? 's' : ''}
              </div>
            )}
            {state.bonusDiceEnabled && currentDieMeta ? (
              <div className="text-[13px] leading-snug text-[#A3ADBF]">
                {state.gameMode === 'ile_defis'
                  ? `Tranche ${state.currentBracketTranche}`
                  : `+ ${currentDieMeta.title} (${state.currentBracketTranche})`}
              </div>
            ) : null}
          </div>

          <div className="text-[12px] leading-relaxed text-[#8A94A8]">
            Chaque essai est vérifié par le bot : le mot secret n’est jamais envoyé à ton navigateur.
          </div>
        </aside>
      </main>
    </div>
  );
}
