'use client';

import { useState } from 'react';

export type MediaLayout = 'none' | 'image' | 'silhouette' | 'quatre';

export interface MediaDraft {
  layout: MediaLayout;
  imageId: string | null;
  silhouetteId: string | null;
  originalId: string | null;
  revealOriginalAtClose: boolean;
  imageIds: [string | null, string | null, string | null, string | null];
  progressive: boolean;
}

export type TexteMediaPayload =
  | { layout: 'image'; imageId: string }
  | { layout: 'silhouette'; silhouetteId: string; originalId: string; revealOriginalAtClose: boolean }
  | { layout: 'quatre'; imageIds: string[]; progressive: boolean };

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const asId = (value: unknown): string | null => (typeof value === 'string' && ID_RE.test(value) ? value : null);

export function mediaDraftFromPayload(raw: unknown): MediaDraft {
  const draft: MediaDraft = {
    layout: 'none',
    imageId: null,
    silhouetteId: null,
    originalId: null,
    revealOriginalAtClose: true,
    imageIds: [null, null, null, null],
    progressive: true,
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return draft;
  const media = raw as Record<string, unknown>;
  if (media.layout === 'image') return { ...draft, layout: 'image', imageId: asId(media.imageId) };
  if (media.layout === 'silhouette') {
    return {
      ...draft,
      layout: 'silhouette',
      silhouetteId: asId(media.silhouetteId),
      originalId: asId(media.originalId),
      revealOriginalAtClose: media.revealOriginalAtClose !== false,
    };
  }
  if (media.layout === 'quatre' && Array.isArray(media.imageIds)) {
    const ids = media.imageIds.map(asId);
    return {
      ...draft,
      layout: 'quatre',
      imageIds: [ids[0] ?? null, ids[1] ?? null, ids[2] ?? null, ids[3] ?? null],
      progressive: media.progressive !== false,
    };
  }
  return draft;
}

/** Build `payload.media` from the draft, or explain what is missing. */
export function mediaPayloadFromDraft(
  draft: MediaDraft,
): { ok: true; media: TexteMediaPayload | null } | { ok: false; error: string } {
  if (draft.layout === 'none') return { ok: true, media: null };
  if (draft.layout === 'image') {
    return draft.imageId ? { ok: true, media: { layout: 'image', imageId: draft.imageId } } : { ok: false, error: 'Ajoute l’image à publier.' };
  }
  if (draft.layout === 'silhouette') {
    if (!draft.silhouetteId || !draft.originalId) {
      return { ok: false, error: 'Ajoute la silhouette et l’image originale.' };
    }
    return {
      ok: true,
      media: {
        layout: 'silhouette',
        silhouetteId: draft.silhouetteId,
        originalId: draft.originalId,
        revealOriginalAtClose: draft.revealOriginalAtClose,
      },
    };
  }
  const imageIds = draft.imageIds.filter((id): id is string => id !== null);
  if (imageIds.length < 2) return { ok: false, error: 'La grille « 4 images » demande au moins 2 images.' };
  return { ok: true, media: { layout: 'quatre', imageIds, progressive: draft.progressive } };
}

const LAYOUTS: { id: MediaLayout; label: string }[] = [
  { id: 'none', label: 'Aucun' },
  { id: 'image', label: 'Image' },
  { id: 'silhouette', label: 'Silhouette' },
  { id: 'quatre', label: '4 images' },
];

const ANY_IMAGE = 'image/png,image/jpeg,image/webp';
const GRID_IMAGE = 'image/png,image/jpeg';

function UploadSlot({
  label,
  hint,
  value,
  accept,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  value: string | null;
  accept: string;
  disabled: boolean;
  onChange: (id: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/api/admin/media', { method: 'POST', body: form });
      const data = (await res.json()) as { id?: string; message?: string };
      if (!res.ok || !data.id) throw new Error(data.message || 'Envoi impossible.');
      onChange(data.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Envoi impossible.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-[#1A202C] bg-[#0D1119] p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-semibold text-[#E8ECF4]">{label}</span>
        <span className="text-[11px] text-[#8A94A8]">{hint}</span>
      </div>
      <div className="grid aspect-square place-items-center overflow-hidden rounded-lg border border-[#2E3849] bg-[#0A0D14]">
        {value ? (
          <img src={`/api/admin/media/${value}`} alt={label} className="h-full w-full object-contain" />
        ) : (
          <span className="text-[12px] text-[#5C667A]">{busy ? 'Envoi…' : 'Aucun fichier'}</span>
        )}
      </div>
      {!disabled ? (
        <div className="flex flex-wrap items-center gap-2">
          <label className="cursor-pointer rounded-lg border border-[#2E3849] px-3 py-1.5 text-[12px] font-semibold text-[#E8ECF4] hover:bg-[#1E2635]">
            {value ? 'Remplacer' : 'Choisir un fichier'}
            <input
              type="file"
              accept={accept}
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
            <button
              type="button"
              onClick={() => onChange(null)}
              className="text-[12px] font-semibold text-[#8A94A8] hover:text-[#FF8A8A]"
            >
              Retirer
            </button>
          ) : null}
        </div>
      ) : null}
      {error ? <div role="alert" className="text-[12px] text-[#FF8A8A]">{error}</div> : null}
    </div>
  );
}

export function EnigmaMediaField({
  value,
  onChange,
  readOnly,
  hintLabels,
  maxSizeLabel,
}: {
  value: MediaDraft;
  onChange: (next: MediaDraft) => void;
  readOnly: boolean;
  hintLabels: [string, string, string];
  maxSizeLabel: string;
}) {
  const set = (patch: Partial<MediaDraft>) => onChange({ ...value, ...patch });
  const setGridImage = (index: number, id: string | null) => {
    const next = [...value.imageIds] as MediaDraft['imageIds'];
    next[index] = id;
    set({ imageIds: next });
  };
  const gridWhen = (index: number) => {
    if (!value.progressive || index === 0) return 'publiée à 17:00';
    return `révélée à l’${hintLabels[index - 1]}`;
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-[13px] font-semibold text-[#A3ADBF]">Média joint</span>
        <span className="text-[11px] text-[#8A94A8]">Images PNG, JPG ou WebP · {maxSizeLabel} max</span>
      </div>
      <div role="radiogroup" aria-label="Type de média" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {LAYOUTS.map(l => (
          <button
            key={l.id}
            type="button"
            role="radio"
            aria-checked={value.layout === l.id}
            disabled={readOnly}
            onClick={() => set({ layout: l.id })}
            className={`h-10 rounded-lg border text-[13px] font-semibold ${
              value.layout === l.id
                ? 'border-[#45C8FF] bg-[rgba(69,200,255,.08)] text-[#E8ECF4]'
                : 'border-[#2E3849] text-[#A3ADBF] hover:bg-[#1E2635]'
            }`}
          >
            {l.label}
          </button>
        ))}
      </div>

      {value.layout === 'image' ? (
        <div className="max-w-[260px]">
          <UploadSlot
            label="Image"
            hint="publiée à 17:00"
            value={value.imageId}
            accept={ANY_IMAGE}
            disabled={readOnly}
            onChange={id => set({ imageId: id })}
          />
        </div>
      ) : null}

      {value.layout === 'silhouette' ? (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <UploadSlot
              label="Ta silhouette"
              hint="publiée à 17:00"
              value={value.silhouetteId}
              accept={ANY_IMAGE}
              disabled={readOnly}
              onChange={id => set({ silhouetteId: id })}
            />
            <UploadSlot
              label="Image originale"
              hint="secrète"
              value={value.originalId}
              accept={ANY_IMAGE}
              disabled={readOnly}
              onChange={id => set({ originalId: id })}
            />
          </div>
          <label className="flex cursor-pointer items-center gap-3 text-[13px] text-[#E8ECF4]">
            <input
              type="checkbox"
              disabled={readOnly}
              checked={value.revealOriginalAtClose}
              onChange={e => set({ revealOriginalAtClose: e.target.checked })}
              className="h-5 w-5 accent-[#45C8FF]"
            />
            Révéler l’image originale à la clôture, avec la réponse
          </label>
        </>
      ) : null}

      {value.layout === 'quatre' ? (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {value.imageIds.map((id, idx) => (
              <UploadSlot
                key={idx}
                label={`Image ${idx + 1}`}
                hint={gridWhen(idx)}
                value={id}
                accept={GRID_IMAGE}
                disabled={readOnly}
                onChange={next => setGridImage(idx, next)}
              />
            ))}
          </div>
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-[#1A202C] bg-[#0D1119] px-4 py-3">
            <div>
              <div className="text-[14px] font-semibold">Révélation progressive</div>
              <div className="text-[12px] text-[#8A94A8]">
                {value.progressive
                  ? 'Une image à 17:00, puis une de plus à chaque indice (texte d’indice facultatif).'
                  : 'La grille complète est publiée à 17:00.'}
              </div>
            </div>
            <input
              type="checkbox"
              role="switch"
              disabled={readOnly}
              checked={value.progressive}
              onChange={e => set({ progressive: e.target.checked })}
              className="h-5 w-5 accent-[#45C8FF]"
            />
          </label>
          <div className="text-[11px] text-[#8A94A8]">2 à 4 images, PNG ou JPG (la grille est générée par le bot).</div>
        </>
      ) : null}

      {value.layout !== 'none' ? (
        <div className="text-[11px] text-[#8A94A8]">
          Fichiers renommés en identifiant opaque, métadonnées retirées à l’envoi.
        </div>
      ) : null}
    </div>
  );
}
