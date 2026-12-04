'use client';

import { useState } from 'react';

export const BLIND_TEST_STAGES = 3;
const DEFAULT_DURATIONS = [1, 3, 5];
const DEFAULT_REWARDS = [10, 7, 4];
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const AUDIO_ACCEPT = 'audio/mpeg,audio/mp3,audio/wav,audio/x-wav,.mp3,.wav';
/** Same overrun tolerance as the bot (BLIND_TEST_DURATION_TOLERANCE_MS), which refuses the save beyond it. */
const DURATION_TOLERANCE_SECONDS = 0.5;

/** "1,5 s" under a minute, "3:42" beyond. */
export function formatClipSeconds(seconds: number): string {
  if (seconds < 60) return `${(Math.round(seconds * 10) / 10).toLocaleString('fr-FR')} s`;
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export interface BlindTestDraft {
  clips: (string | null)[];
  durations: number[];
  rewards: number[];
  participation: number;
}

function numbers(raw: unknown, fallback: number[]): number[] {
  return Array.isArray(raw) && raw.length === BLIND_TEST_STAGES && raw.every(v => typeof v === 'number')
    ? raw.map(Number)
    : [...fallback];
}

export function blindTestDraftFromPayload(payload: Record<string, unknown> | undefined): BlindTestDraft {
  const clips = Array.isArray(payload?.clips) ? payload.clips : [];
  return {
    clips: Array.from({ length: BLIND_TEST_STAGES }, (_, i) => (typeof clips[i] === 'string' && ID_RE.test(clips[i]) ? clips[i] : null)),
    durations: numbers(payload?.durations, DEFAULT_DURATIONS),
    rewards: numbers(payload?.rewardsByStage, DEFAULT_REWARDS),
    participation: typeof payload?.participationReward === 'number' ? payload.participationReward : 0,
  };
}

/** Build the blind test payload, or explain what is missing (the bot re-validates everything). */
export function blindTestPayloadFromDraft(draft: BlindTestDraft):
  | { ok: true; payload: { clips: string[]; durations: number[]; rewardsByStage: number[]; participationReward: number } }
  | { ok: false; error: string } {
  const clips = draft.clips.filter((id): id is string => id !== null);
  if (clips.length !== BLIND_TEST_STAGES) return { ok: false, error: 'Ajoute les trois extraits audio (un par palier).' };
  if (new Set(clips).size !== clips.length) return { ok: false, error: 'Chaque palier doit avoir son propre extrait.' };
  for (let i = 1; i < draft.durations.length; i += 1) {
    if (draft.durations[i]! <= draft.durations[i - 1]!) return { ok: false, error: 'Les durées des paliers doivent être croissantes.' };
  }
  return {
    ok: true,
    payload: { clips, durations: draft.durations, rewardsByStage: draft.rewards, participationReward: draft.participation },
  };
}

function AudioSlot({
  label,
  value,
  stageSeconds,
  readOnly,
  onChange,
}: {
  label: string;
  value: string | null;
  stageSeconds: number;
  readOnly: boolean;
  onChange: (id: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Length read by the browser from the clip metadata (comfort only: the bot measures and enforces it).
  const [measured, setMeasured] = useState<{ id: string; seconds: number } | null>(null);
  const seconds = measured && measured.id === value ? measured.seconds : null;
  const tooLong = seconds !== null && seconds > stageSeconds + DURATION_TOLERANCE_SECONDS;

  async function upload(file: File) {
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/api/admin/media', { method: 'POST', body: form });
      const data = (await res.json()) as { id?: string; mime?: string; message?: string };
      if (!res.ok || !data.id) throw new Error(data.message || 'Envoi impossible.');
      if (!data.mime?.startsWith('audio/')) throw new Error('Ce fichier n’est pas un extrait audio (MP3 ou WAV).');
      onChange(data.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Envoi impossible.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-[#1A202C] bg-[#0D1119] p-3">
      <span className="text-[13px] font-semibold text-[#E8ECF4]">{label}</span>
      {value ? (
        // Pre-listening through the authenticated back-office proxy (never cached).
        <audio
          controls
          preload="metadata"
          src={`/api/admin/media/${value}`}
          className="w-full"
          onLoadedMetadata={e => {
            const length = e.currentTarget.duration;
            if (Number.isFinite(length)) setMeasured({ id: value, seconds: length });
          }}
        >
          <track kind="captions" />
        </audio>
      ) : (
        <div className="grid h-[54px] place-items-center rounded-lg border border-dashed border-[#2E3849] text-[12px] text-[#5C667A]">
          {busy ? 'Envoi…' : 'Aucun extrait'}
        </div>
      )}
      {!readOnly ? (
        <div className="flex flex-wrap items-center gap-2">
          <label className="cursor-pointer rounded-lg border border-[#2E3849] px-3 py-1.5 text-[12px] font-semibold text-[#E8ECF4] hover:bg-[#1E2635]">
            {value ? 'Remplacer' : 'Choisir un fichier'}
            <input
              type="file"
              accept={AUDIO_ACCEPT}
              disabled={busy}
              className="sr-only"
              onChange={e => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void upload(file);
              }}
            />
          </label>
          {value ? (
            <button type="button" onClick={() => onChange(null)} className="text-[12px] font-semibold text-[#8A94A8] hover:text-[#FF8A8A]">
              Retirer
            </button>
          ) : null}
        </div>
      ) : null}
      {seconds !== null ? (
        tooLong ? (
          <div role="alert" className="text-[12px] text-[#FF8A8A]">
            Cet extrait dure {formatClipSeconds(seconds)} pour un palier de {stageSeconds} s : recoupe-le, sinon
            l’enregistrement sera refusé.
          </div>
        ) : (
          <div className="text-[12px] text-[#8A94A8]">Durée réelle : {formatClipSeconds(seconds)}</div>
        )
      ) : null}
      {error ? <div role="alert" className="text-[12px] text-[#FF8A8A]">{error}</div> : null}
    </div>
  );
}

const inputClass =
  'h-10 rounded-lg border border-[#2E3849] bg-[#0A0D14] px-3 text-[13px] text-[#E8ECF4] focus:border-[#B48CFF] focus:outline-none';

/** Back-office fields of a blind test: three clips (pre-listened in place), durations, barème. */
export function BlindTestFields({
  value,
  onChange,
  readOnly,
  maxSizeLabel,
}: {
  value: BlindTestDraft;
  onChange: (next: BlindTestDraft) => void;
  readOnly: boolean;
  maxSizeLabel: string;
}) {
  const setAt = (key: 'clips' | 'durations' | 'rewards', index: number, item: string | number | null) => {
    const next = [...value[key]] as (string | number | null)[];
    next[index] = item;
    onChange({ ...value, [key]: next });
  };
  const clamp = (raw: string, min: number, max: number) => Math.max(min, Math.min(max, Math.trunc(Number(raw)) || min));

  return (
    <div className="flex flex-col gap-4">
      <div className="text-[12px] leading-relaxed text-[#A3ADBF]">
        Un extrait par palier, déjà découpé à la bonne durée : MP3 ou WAV, {maxSizeLabel} maximum. Un extrait qui
        dépasse la durée de son palier de plus de 0,5 s est refusé à l’enregistrement. Les tags (titre, artiste) sont
        retirés à l’envoi et les joueurs ne reçoivent jamais le nom du fichier.
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {value.clips.map((clip, idx) => (
          <div key={idx} className="flex flex-col gap-2">
            <AudioSlot
              label={`Palier ${idx + 1} · ${value.durations[idx]} s`}
              value={clip}
              stageSeconds={value.durations[idx]!}
              readOnly={readOnly}
              onChange={id => setAt('clips', idx, id)}
            />
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-[11px] font-semibold text-[#8A94A8]">
                Durée (s)
                <input
                  type="number"
                  min={1}
                  max={60}
                  disabled={readOnly}
                  value={value.durations[idx]}
                  onChange={e => setAt('durations', idx, clamp(e.target.value, 1, 60))}
                  className={inputClass}
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] font-semibold text-[#8A94A8]">
                Pièces
                <input
                  type="number"
                  min={0}
                  max={1000}
                  disabled={readOnly}
                  value={value.rewards[idx]}
                  onChange={e => setAt('rewards', idx, clamp(e.target.value, 0, 1000))}
                  className={inputClass}
                />
              </label>
            </div>
          </div>
        ))}
      </div>
      <label className="flex max-w-[320px] flex-col gap-1.5 text-[13px] font-semibold text-[#A3ADBF]">
        Pièces de participation (finir sans trouver)
        <input
          type="number"
          min={0}
          max={100}
          disabled={readOnly}
          value={value.participation}
          onChange={e => onChange({ ...value, participation: clamp(e.target.value, 0, 100) })}
          className={inputClass}
        />
        <span className="text-[11px] font-normal text-[#8A94A8]">Il faut avoir tenté au moins une réponse (passer ne compte pas).</span>
      </label>
    </div>
  );
}
