'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BlindTestPlayState } from '@/lib/types';
import { BrandMark } from '../BrandLogo';
import { CheckIcon } from '../Icons';

const ACCENT = '#B48CFF';

function formatCloseHour(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

function bonusDieTitle(die: string | null): string | null {
  if (die === 'gold') return "Dé d'or";
  if (die === 'silver') return "Dé d'argent";
  if (die === 'bronze') return 'Dé de bronze';
  if (die === 'chocolat') return 'Dé en chocolat';
  return null;
}

/**
 * Blind test player (#51). Each clip is fetched as a blob through the magic-link proxy and played from an
 * object URL: no byte-range requests (iOS Safari), no clip URL to share, and the server refuses (403) any
 * stage the player has not unlocked yet.
 */
export function BlindTestGameClient({
  token,
  initialState,
  discordUrl,
}: {
  token: string;
  initialState: BlindTestPlayState;
  discordUrl?: string;
}) {
  const [state, setState] = useState<BlindTestPlayState>(initialState);
  const [answer, setAnswer] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [loadingStage, setLoadingStage] = useState<number | null>(null);
  const [playingStage, setPlayingStage] = useState<number | null>(null);
  // Synchronous guard: `submitting` is only visible on the next render, too late for a double tap.
  const inFlight = useRef(false);
  const clipUrls = useRef(new Map<number, string>());
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const urls = clipUrls.current;
    return () => {
      audio.current?.pause();
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const playStage = useCallback(async (stage: number) => {
    setMessage('');
    let url = clipUrls.current.get(stage);
    if (!url) {
      setLoadingStage(stage);
      try {
        const res = await fetch(`/api/play/${encodeURIComponent(token)}/blind-test/audio/${stage}`, { cache: 'no-store' });
        if (!res.ok) {
          const data = (await res.json().catch(() => null)) as { message?: string } | null;
          setMessage(data?.message || 'Extrait indisponible pour le moment.');
          return;
        }
        url = URL.createObjectURL(await res.blob());
        clipUrls.current.set(stage, url);
      } catch {
        setMessage('Connexion au bot impossible. Réessaie dans un instant.');
        return;
      } finally {
        setLoadingStage(null);
      }
    }
    audio.current?.pause();
    const player = new Audio(url);
    audio.current = player;
    player.onended = () => setPlayingStage(null);
    setPlayingStage(stage);
    try {
      await player.play();
    } catch {
      setPlayingStage(null);
      setMessage('Lecture impossible : vérifie que le son de ton appareil est activé.');
    }
  }, [token]);

  const send = useCallback(async (body: { action: 'guess'; answer: string } | { action: 'skip' }) => {
    if (inFlight.current || state.completed || state.currentStage === null) return;
    inFlight.current = true;
    setSubmitting(true);
    setMessage('');
    try {
      // The stage being answered: the bot refuses (STALE) an action aimed at a stage already played.
      const res = await fetch(`/api/play/${encodeURIComponent(token)}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, stage: state.currentStage }),
      });
      const data = (await res.json()) as { result?: BlindTestPlayState; error?: string; message?: string };
      if (data.error === 'STALE') {
        // Played from another tab: reload the real state rather than guess it.
        window.location.reload();
        return;
      }
      if (!res.ok || !data.result) {
        setMessage(data.message || 'Action refusée.');
        return;
      }
      const previousStage = state.currentStage;
      setState(data.result);
      setAnswer('');
      if (!data.result.completed && data.result.currentStage !== previousStage) {
        setMessage(body.action === 'skip' ? 'Palier suivant débloqué.' : 'Raté ! Le palier suivant est débloqué.');
      }
    } catch {
      setMessage('Connexion au bot impossible. Réessaie dans un instant.');
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }, [state.completed, state.currentStage, token]);

  const closeLabel = formatCloseHour(state.closeHour);
  const current = state.currentStage ? state.stages[state.currentStage - 1] : null;
  const next = state.currentStage ? state.stages[state.currentStage] : null;
  const ile = state.gameMode === 'ile_defis';

  const header = (
    <header className="border-b border-[#1A202C]">
      <div className="mx-auto flex max-w-[1200px] items-center justify-between gap-4 px-5 py-3.5 sm:px-8">
        <div className="flex items-center gap-3">
          <BrandMark size={30} />
          <div>
            <div className="font-display text-[24px] font-bold leading-none tracking-[0.03em]">BLIND TEST</div>
            <div className="text-[12px] text-[#8A94A8]">{state.titre}</div>
          </div>
        </div>
        {state.completed ? (
          <span
            className={`inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold ${
              state.solved ? 'bg-[#3DD68C]/12 text-[#3DD68C]' : 'bg-[#FFB547]/12 text-[#FFB547]'
            }`}
          >
            {state.solved ? <CheckIcon size={13} /> : null}
            {state.solved ? 'Validé' : 'Terminé'}
          </span>
        ) : (
          <span className="text-[12px] text-[#8A94A8]">Clôture à {closeLabel}</span>
        )}
      </div>
    </header>
  );

  const stageTrack = (
    <ol className="m-0 flex list-none gap-2 p-0" aria-label="Paliers du Blind Test">
      {state.stages.map(stage => {
        const active = stage.stage === state.currentStage;
        const tone = stage.correct
          ? { border: '#3DD68C', text: '#3DD68C' }
          : active
            ? { border: ACCENT, text: ACCENT }
            : stage.unlocked
              ? { border: '#2E3849', text: '#A3ADBF' }
              : { border: '#1A202C', text: '#4A5468' };
        return (
          <li
            key={stage.stage}
            className="flex min-w-[92px] flex-1 flex-col gap-0.5 rounded-xl border bg-[#11161F] px-3 py-2"
            style={{ borderColor: tone.border }}
            aria-current={active ? 'step' : undefined}
          >
            <span className="font-display text-[22px] font-bold leading-none" style={{ color: tone.text }}>
              {stage.durationSeconds} s
            </span>
            <span className="text-[12px] text-[#8A94A8]">
              {ile ? 'Dé bonus' : `${stage.reward} pièce${stage.reward > 1 ? 's' : ''}`}
            </span>
            <span className="truncate text-[12px] text-[#6B7488]">
              {stage.correct ? 'Trouvé !' : stage.skipped ? 'Passé' : stage.guess ? `« ${stage.guess} »` : stage.unlocked ? 'En cours' : 'Verrouillé'}
            </span>
          </li>
        );
      })}
    </ol>
  );

  if (state.completed) {
    const dieTitle = bonusDieTitle(state.bonusDie);
    const solvedSeconds = state.solvedStage ? state.stages[state.solvedStage - 1]?.durationSeconds : null;
    return (
      <div className="flex min-h-screen flex-col bg-[#0A0D14] text-[#E8ECF4]">
        {header}
        <main className="mx-auto flex w-full max-w-[820px] flex-1 flex-col justify-center gap-6 px-5 py-10 sm:px-8">
          <div className="lbl" style={{ color: ACCENT }}>
            {state.solved && solvedSeconds ? `Trouvé à ${solvedSeconds} s` : 'Paliers épuisés'}
          </div>
          <div className="card-surface flex flex-col gap-1 p-6">
            <div className="text-[13px] text-[#8A94A8]">La réponse était</div>
            <div className="font-display text-[40px] font-bold leading-tight sm:text-[56px]">{state.answer}</div>
          </div>
          <h1 className="font-display m-0 text-[44px] font-bold uppercase leading-[0.92] sm:text-[72px]">
            {state.solved ? `Bien joué, ${state.player.username}.` : `Bien tenté, ${state.player.username}.`}
          </h1>
          <p className="m-0 text-[15px] leading-relaxed text-[#A3ADBF] sm:text-[17px]">
            {state.rewardPieces > 0 ? `+${state.rewardPieces} pièce${state.rewardPieces > 1 ? 's' : ''}` : null}
            {state.rewardPieces > 0 && dieTitle ? ' · ' : null}
            {dieTitle ? `${dieTitle} pour ton prochain lancer` : null}
            {state.rewardPieces > 0 || dieTitle ? '. ' : null}
            La réponse reste secrète pour les autres joueurs jusqu’à {closeLabel}.
          </p>
          {stageTrack}
          <div className="flex flex-wrap gap-3">
            {discordUrl ? (
              <a
                href={discordUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-[50px] items-center rounded-xl px-5.5 text-[15px] font-semibold text-[#120A1F] no-underline hover:opacity-90"
                style={{ backgroundColor: ACCENT }}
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
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#0A0D14] text-[#E8ECF4]">
      {header}
      <main className="mx-auto flex w-full max-w-[820px] flex-1 flex-col gap-6 px-5 py-8 sm:px-8 sm:py-12">
        {stageTrack}

        {current ? (
          <section className="card-live flex flex-col items-center gap-5 p-7 text-center">
            <div className="lbl" style={{ color: ACCENT }}>
              Palier {current.stage}/{state.stages.length} · {ile ? 'dé bonus' : `${current.reward} pièces`}
            </div>
            <button
              type="button"
              onClick={() => void playStage(current.stage)}
              disabled={loadingStage !== null}
              className="grid h-28 w-28 place-items-center rounded-full text-[#120A1F] transition hover:opacity-90 disabled:opacity-60"
              style={{ backgroundColor: ACCENT }}
              aria-label={`Écouter l’extrait de ${current.durationSeconds} secondes`}
            >
              <span className="font-display text-[30px] font-bold leading-none">
                {loadingStage === current.stage ? '…' : playingStage === current.stage ? '♪' : '▶'}
              </span>
            </button>
            <div className="text-[15px] text-[#A3ADBF]">
              Écoute l’extrait de <strong className="text-[#E8ECF4]">{current.durationSeconds} s</strong>, autant de fois que tu veux.
            </div>
            {state.stages.some(s => s.stage < current.stage) ? (
              <div className="flex flex-wrap justify-center gap-2">
                {state.stages.filter(s => s.stage < current.stage).map(s => (
                  <button
                    key={s.stage}
                    type="button"
                    onClick={() => void playStage(s.stage)}
                    disabled={loadingStage !== null}
                    className="h-9 rounded-lg border border-[#2E3849] px-3 text-[13px] text-[#A3ADBF] hover:text-[#E8ECF4]"
                  >
                    Réécouter {s.durationSeconds} s
                  </button>
                ))}
              </div>
            ) : null}

            <form
              className="flex w-full max-w-[520px] flex-col gap-3"
              onSubmit={event => {
                event.preventDefault();
                if (answer.trim()) void send({ action: 'guess', answer });
              }}
            >
              <label htmlFor="blind-answer" className="sr-only">Ta réponse</label>
              <input
                id="blind-answer"
                value={answer}
                onChange={event => setAnswer(event.target.value)}
                maxLength={200}
                autoComplete="off"
                placeholder="Titre de la chanson…"
                className="h-[52px] rounded-xl border border-[#2E3849] bg-[#11161F] px-4 text-[16px] text-[#E8ECF4] outline-none focus:border-[#B48CFF]"
              />
              <div className="flex flex-wrap gap-3">
                <button
                  type="submit"
                  disabled={submitting || !answer.trim()}
                  className="inline-flex h-[50px] flex-1 items-center justify-center rounded-xl text-[15px] font-semibold text-[#120A1F] disabled:opacity-50"
                  style={{ backgroundColor: ACCENT }}
                >
                  Valider
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void send({ action: 'skip' })}
                  className="inline-flex h-[50px] items-center justify-center rounded-xl border border-[#2E3849] bg-[#171D29] px-4 text-[14px] font-semibold text-[#A3ADBF] hover:text-[#E8ECF4] disabled:opacity-50"
                >
                  {next ? `Je sèche → ${next.durationSeconds} s` : 'Je sèche'}
                </button>
              </div>
            </form>
            <p className="m-0 min-h-[20px] text-[14px] text-[#FFB547]" role="status" aria-live="polite">{message}</p>
            <p className="m-0 text-[12px] text-[#6B7488]">
              Une réponse par palier. Une réponse fausse débloque l’extrait suivant
              {state.participationReward > 0 && !ile ? `, et finir sans trouver après au moins une vraie réponse rapporte ${state.participationReward} pièce${state.participationReward > 1 ? 's' : ''}` : ''}.
            </p>
          </section>
        ) : null}
      </main>
    </div>
  );
}
