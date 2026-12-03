'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { BankEnigmaRecord, EnigmaStatus, WebRole } from '@/lib/types';
import { BrandMark } from '../BrandLogo';
import { ChevronLeftIcon, CloseIcon, LockIcon } from '../Icons';
import { EnigmaMediaField, mediaDraftFromPayload, mediaPayloadFromDraft } from './EnigmaMediaField';
import { BlindTestFields, blindTestDraftFromPayload, blindTestPayloadFromDraft } from './BlindTestFields';

const DEFAULT_MOTUS_REWARDS = [10, 10, 7, 7, 4, 2];

function defaultRewardsFor(maxAttempts: number): number[] {
  if (maxAttempts === 6) return [...DEFAULT_MOTUS_REWARDS];
  return Array.from({ length: maxAttempts }, (_, i) => {
    const ratio = maxAttempts <= 1 ? 0 : i / (maxAttempts - 1);
    return Math.max(1, Math.round(10 - ratio * 8));
  });
}

function normalizeMotusPreview(raw: string): string {
  return raw
    .trim()
    .replace(/œ/gi, 'OE')
    .replace(/æ/gi, 'AE')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
}

export function EnigmaEditorClient({
  role,
  existing,
  defaultDate,
  maxImageSizeLabel,
  maxAudioSizeLabel,
}: {
  role: WebRole;
  existing?: BankEnigmaRecord;
  defaultDate?: string;
  /** Upload limit label computed server-side from MEDIA_MAX_IMAGE_BYTES (e.g. "5 Mo"). */
  maxImageSizeLabel: string;
  /** Upload limit label of blind test clips (MEDIA_MAX_AUDIO_BYTES, e.g. "10 Mo"). */
  maxAudioSizeLabel: string;
}) {
  const router = useRouter();
  const isMj = role === 'mj';
  const isEdit = Boolean(existing);
  const readOnly = existing ? (existing.statut === 'active' || existing.statut === 'terminee') : false;

  const [enigmaType, setEnigmaType] = useState<'texte' | 'motus' | 'blind_test'>(
    existing?.type === 'motus' || existing?.type === 'blind_test' ? existing.type : 'texte',
  );
  const [blindDraft, setBlindDraft] = useState(() => blindTestDraftFromPayload(
    existing?.type === 'blind_test' ? (existing.payload as Record<string, unknown>) : undefined,
  ));

  // Texte fields
  const initialIndices = existing?.payload?.indices ?? [null, null, null];
  const [titre, setTitre] = useState(existing?.titre ?? '');
  const [enonce, setEnonce] = useState(typeof existing?.payload?.enonce === 'string' ? existing.payload.enonce : '');
  const [indice1, setIndice1] = useState(initialIndices[0] ?? '');
  const [indice2, setIndice2] = useState(initialIndices[1] ?? '');
  const [indice3, setIndice3] = useState(initialIndices[2] ?? '');
  const [autoValidate, setAutoValidate] = useState(Boolean(existing?.payload?.autoValidate ?? true));
  const [mediaDraft, setMediaDraft] = useState(() => mediaDraftFromPayload(existing?.payload?.media));
  const [reponsePrincipale, setReponsePrincipale] = useState(existing?.reponse_principale ?? '');
  const [synonyms, setSynonyms] = useState<string[]>(existing?.synonymes_acceptes ?? []);
  const [synInput, setSynInput] = useState('');

  // Motus fields
  const initialMaxAttempts =
    typeof existing?.payload?.maxAttempts === 'number' && existing.payload.maxAttempts >= 2 && existing.payload.maxAttempts <= 10
      ? existing.payload.maxAttempts
      : 6;
  const initialRewards =
    Array.isArray(existing?.payload?.rewardsByAttempt) && existing.payload.rewardsByAttempt.length === initialMaxAttempts
      ? existing.payload.rewardsByAttempt.map(Number)
      : defaultRewardsFor(initialMaxAttempts);
  const [motusMaxAttempts, setMotusMaxAttempts] = useState<number>(initialMaxAttempts);
  const [motusRevealFirst, setMotusRevealFirst] = useState<boolean>(
    typeof existing?.payload?.revealFirstLetter === 'boolean' ? existing.payload.revealFirstLetter : true,
  );
  const [motusRewards, setMotusRewards] = useState<number[]>(initialRewards);
  const [motusParticipation, setMotusParticipation] = useState<number>(
    typeof existing?.payload?.participationReward === 'number' ? existing.payload.participationReward : 1,
  );

  const [statut, setStatut] = useState<EnigmaStatus>(
    existing?.statut ?? (isMj && defaultDate ? 'planifiee' : 'brouillon'),
  );
  const [dateProgrammee, setDateProgrammee] = useState(existing?.date_programmee ?? (isMj ? (defaultDate ?? '') : ''));
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isMotus = enigmaType === 'motus';
  const isBlind = enigmaType === 'blind_test';
  const normalizedMotusWord = normalizeMotusPreview(reponsePrincipale);

  function addSynonym() {
    const clean = synInput.trim();
    if (!clean) return;
    if (!synonyms.includes(clean)) setSynonyms(prev => [...prev, clean]);
    setSynInput('');
  }

  function handleChangeMaxAttempts(nextValue: number) {
    const clamped = Math.max(2, Math.min(10, Math.trunc(nextValue) || 6));
    setMotusMaxAttempts(clamped);
    setMotusRewards(prev => {
      if (prev.length === clamped) return prev;
      const defaults = defaultRewardsFor(clamped);
      return Array.from({ length: clamped }, (_, i) => (i < prev.length ? prev[i]! : defaults[i]!));
    });
  }

  async function submitWithStatus(targetStatus: EnigmaStatus) {
    setBusy(true);
    setErrorMsg(null);
    const effectiveStatus = isMj ? targetStatus : (targetStatus === 'en_stock' ? 'en_stock' : 'brouillon');
    const media = isMotus || isBlind ? { ok: true as const, media: null } : mediaPayloadFromDraft(mediaDraft);
    if (!media.ok) {
      setErrorMsg(media.error);
      setBusy(false);
      return;
    }
    const blind = isBlind ? blindTestPayloadFromDraft(blindDraft) : null;
    if (blind && !blind.ok) {
      setErrorMsg(blind.error);
      setBusy(false);
      return;
    }
    const body = blind?.ok
      ? {
          titre,
          type: 'blind_test',
          payload: blind.payload,
          reponse_principale: reponsePrincipale,
          synonymes_acceptes: synonyms,
          statut: effectiveStatus,
          date_programmee: isMj && effectiveStatus === 'planifiee' ? (dateProgrammee || null) : null,
        }
      : isMotus
      ? {
          titre,
          type: 'motus',
          payload: {
            maxAttempts: motusMaxAttempts,
            revealFirstLetter: motusRevealFirst,
            rewardsByAttempt: motusRewards,
            participationReward: motusParticipation,
          },
          reponse_principale: reponsePrincipale,
          synonymes_acceptes: [],
          statut: effectiveStatus,
          date_programmee: isMj && effectiveStatus === 'planifiee' ? (dateProgrammee || null) : null,
        }
      : {
          titre,
          type: 'texte',
          payload: {
            enonce,
            indices: [indice1.trim() || null, indice2.trim() || null, indice3.trim() || null],
            autoValidate,
            ...(media.media ? { media: media.media } : {}),
          },
          reponse_principale: reponsePrincipale,
          synonymes_acceptes: synonyms,
          statut: effectiveStatus,
          date_programmee: isMj && effectiveStatus === 'planifiee' ? (dateProgrammee || null) : null,
        };

    try {
      const url = isEdit ? `/api/admin/enigmas/${existing!.id}` : '/api/admin/enigmas';
      const method = isEdit ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) throw new Error(data.message || 'Impossible d’enregistrer l’énigme.');
      router.push(isMj ? '/admin/enigmes' : '/admin/concepteur');
      router.refresh();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Erreur inattendue.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!existing) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/admin/enigmas/${existing.id}`, { method: 'DELETE' });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) throw new Error(data.message || 'Suppression impossible.');
      router.push(isMj ? '/admin/enigmes' : '/admin/concepteur');
      router.refresh();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Erreur inattendue.');
    } finally {
      setBusy(false);
    }
  }

  const backHref = isMj ? '/admin/enigmes' : '/admin/concepteur';

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link
            href={backHref}
            aria-label="Retour"
            className="grid h-10 w-10 place-items-center rounded-[10px] border border-[#2E3849] bg-[#171D29] text-[#E8ECF4] no-underline hover:bg-[#1E2635]"
          >
            <ChevronLeftIcon size={18} />
          </Link>
          <div>
            <div className="lbl">{isMj ? 'Banque d’énigmes' : 'Mes propositions'}</div>
            <h1 className="font-display m-0 mt-0.5 text-[40px] font-bold leading-none">
              {isEdit ? 'MODIFIER L’ÉNIGME' : 'NOUVELLE ÉNIGME'}
            </h1>
          </div>
        </div>

        {!readOnly ? (
          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => submitWithStatus('brouillon')}
              className="h-11 rounded-[10px] border border-[#2E3849] bg-[#171D29] px-4 text-[14px] font-semibold text-[#E8ECF4] hover:bg-[#1E2635] disabled:opacity-50"
            >
              Enregistrer en brouillon
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => submitWithStatus(isMj ? statut : 'en_stock')}
              className="h-11 rounded-[10px] bg-[#45C8FF] px-5 text-[14px] font-semibold text-[#04121A] hover:opacity-90 disabled:opacity-50"
            >
              {isMj && statut === 'planifiee' ? 'Programmer' : 'Mettre en stock'}
            </button>
          </div>
        ) : null}
      </div>

      {/* Format selector pills (Texte, Motus & Blind Test active; Quiz badged Bientôt) */}
      <div role="tablist" aria-label="Type d'énigme" className="flex flex-wrap gap-2">
        {[
          { id: 'texte' as const, label: 'Texte', color: '#A3ADBF' },
          { id: 'motus' as const, label: 'Motus', color: '#45C8FF' },
          { id: 'blind_test' as const, label: 'Blind Test', color: '#B48CFF' },
        ].map(f => {
          const active = enigmaType === f.id;
          return (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={active}
              disabled={readOnly}
              onClick={() => setEnigmaType(f.id)}
              className={`inline-flex h-9 items-center gap-2 rounded-[10px] px-3.5 text-[13px] font-semibold transition-colors disabled:opacity-60 ${
                active
                  ? 'bg-[#E8ECF4] text-[#0A0D14]'
                  : 'border border-[#2E3849] bg-[#11161F] text-[#A3ADBF] hover:border-[#45C8FF] hover:text-[#E8ECF4]'
              }`}
            >
              <span className="h-2 w-2 rounded-[2px]" style={{ backgroundColor: f.color }} />
              {f.label}
            </button>
          );
        })}
        {[
          { label: 'Quiz', color: '#4FE0B0' },
        ].map(f => (
          <span
            key={f.label}
            className="inline-flex h-9 items-center gap-2 rounded-[10px] border border-dashed border-[#2E3849] px-3.5 text-[13px] font-semibold text-[#8A94A8]"
            title="Disponible dans une prochaine mise à jour"
          >
            <span className="h-2 w-2 rounded-[2px]" style={{ backgroundColor: f.color }} />
            {f.label}
            <span className="text-[10px] uppercase tracking-wider text-[#6B7488]">Bientôt</span>
          </span>
        ))}
      </div>

      {readOnly ? (
        <div className="card-warn px-4 py-3 text-[13px] text-[#FFB547]">
          Cette énigme est déjà active ou terminée : consultation en lecture seule.
        </div>
      ) : null}

      {errorMsg ? (
        <div className="card-danger px-4 py-3 text-[13px] text-[#FF8A8A]">{errorMsg}</div>
      ) : null}

      <div className="flex flex-col items-start gap-5 lg:flex-row">
        {/* Main editor column */}
        <div className="flex w-full min-w-0 flex-1 flex-col gap-4">
          <div className="card-surface flex flex-col gap-4 p-5 sm:p-6">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="enigma-titre" className="text-[13px] font-semibold text-[#A3ADBF]">
                Titre interne
              </label>
              <input
                id="enigma-titre"
                value={titre}
                disabled={readOnly}
                onChange={e => setTitre(e.target.value)}
                placeholder={isMotus ? 'Ex : Motus de la semaine' : isBlind ? 'Ex : Génériques des années 90' : 'Ex : Le gardien de la côte'}
                className="h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3.5 text-[14px] text-[#E8ECF4] focus:border-[#45C8FF] focus:outline-none"
              />
            </div>

            {isBlind ? (
              <BlindTestFields value={blindDraft} onChange={setBlindDraft} readOnly={readOnly} maxSizeLabel={maxAudioSizeLabel} />
            ) : isMotus ? (
              <div className="flex flex-col gap-4">
                {/* Motus secret word (danger-accented card feel inside main flow) */}
                <div className="card-danger flex flex-col gap-3 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="motus-word"
                      className="inline-flex items-center gap-2 text-[13px] font-semibold text-[#FF8A8A]"
                    >
                      <LockIcon size={14} />
                      Mot secret à trouver (4 à 12 lettres)
                    </label>
                    <span className="font-mono-code text-[12px] text-[#A3ADBF]">
                      {normalizedMotusWord.length} lettre{normalizedMotusWord.length > 1 ? 's' : ''}
                    </span>
                  </div>
                  <input
                    id="motus-word"
                    disabled={readOnly}
                    value={reponsePrincipale}
                    onChange={e => setReponsePrincipale(e.target.value)}
                    placeholder="Ex : MOUETTE"
                    className="font-mono-code h-11 rounded-[10px] border border-[#4A2525] bg-[#0A0D14] px-3.5 text-[16px] font-bold tracking-[0.25em] text-[#E8ECF4] uppercase focus:border-[#FF8A8A] focus:outline-none"
                  />

                  {normalizedMotusWord.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5 pt-1" aria-label="Aperçu de la première ligne">
                      {normalizedMotusWord.split('').map((ch, idx) => {
                        const revealed = idx === 0 && motusRevealFirst;
                        return (
                          <div
                            key={idx}
                            className={`font-display grid h-11 w-11 place-items-center rounded-[10px] text-[24px] font-bold ${
                              revealed
                                ? 'bg-[#45C8FF] text-[#04121A]'
                                : 'border border-[#2E3849] bg-[#0A0D14] text-[#4A5468]'
                            }`}
                          >
                            {revealed ? ch : '·'}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}

                  <div className="text-[12px] text-[#A3ADBF]">
                    Accents et majuscules normalisés automatiquement. Jamais envoyé au portail ni au navigateur avant la fin de partie.
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="motus-max-attempts" className="text-[13px] font-semibold text-[#A3ADBF]">
                      Nombre max d’essais (2 à 10)
                    </label>
                    <input
                      id="motus-max-attempts"
                      type="number"
                      min={2}
                      max={10}
                      disabled={readOnly}
                      value={motusMaxAttempts}
                      onChange={e => handleChangeMaxAttempts(Number(e.target.value))}
                      className="h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3.5 text-[14px] text-[#E8ECF4] focus:border-[#45C8FF] focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="motus-participation" className="text-[13px] font-semibold text-[#A3ADBF]">
                      Pièces de participation (si non trouvé)
                    </label>
                    <input
                      id="motus-participation"
                      type="number"
                      min={0}
                      max={100}
                      disabled={readOnly}
                      value={motusParticipation}
                      onChange={e => setMotusParticipation(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
                      className="h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3.5 text-[14px] text-[#E8ECF4] focus:border-[#45C8FF] focus:outline-none"
                    />
                  </div>
                </div>

                <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-[#1A202C] bg-[#0D1119] px-4 py-3">
                  <div>
                    <div className="text-[14px] font-semibold">Révéler la première lettre</div>
                    <div className="text-[12px] text-[#8A94A8]">
                      Pré-remplit la 1re case de la grille et impose les mots commençant par cette lettre.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    disabled={readOnly}
                    checked={motusRevealFirst}
                    onChange={e => setMotusRevealFirst(e.target.checked)}
                    className="h-5 w-5 accent-[#45C8FF]"
                  />
                </label>

                <div className="flex flex-col gap-2 rounded-xl border border-[#1A202C] bg-[#0D1119] p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-semibold text-[#E8ECF4]">
                      Barème de pièces par essai gagnant
                    </span>
                    {!readOnly ? (
                      <button
                        type="button"
                        onClick={() => setMotusRewards(defaultRewardsFor(motusMaxAttempts))}
                        className="text-[12px] font-semibold text-[#45C8FF] hover:underline"
                      >
                        Réinitialiser
                      </button>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                    {motusRewards.map((coins, idx) => (
                      <div key={idx} className="flex flex-col gap-1">
                        <label htmlFor={`motus-r-${idx}`} className="text-[11px] font-semibold text-[#8A94A8]">
                          Essai {idx + 1}
                        </label>
                        <input
                          id={`motus-r-${idx}`}
                          type="number"
                          min={0}
                          max={1000}
                          disabled={readOnly}
                          value={coins}
                          onChange={e => {
                            const val = Math.max(0, Math.min(1000, Number(e.target.value) || 0));
                            setMotusRewards(prev => prev.map((v, i) => (i === idx ? val : v)));
                          }}
                          className="h-10 rounded-lg border border-[#2E3849] bg-[#0A0D14] px-3 text-[13px] text-[#E8ECF4] focus:border-[#45C8FF] focus:outline-none"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="enigma-enonce" className="text-[13px] font-semibold text-[#A3ADBF]">
                    Énoncé publié à 17:00
                  </label>
                  <textarea
                    id="enigma-enonce"
                    rows={4}
                    disabled={readOnly}
                    value={enonce}
                    onChange={e => setEnonce(e.target.value)}
                    placeholder="Je veille toute la nuit sans jamais fermer l'œil..."
                    className="rounded-[10px] border border-[#2E3849] bg-[#0A0D14] p-3.5 text-[14px] leading-relaxed text-[#E8ECF4] focus:border-[#45C8FF] focus:outline-none"
                  />
                  <div className="text-right text-[11px] text-[#8A94A8]">{enonce.length} / 1500</div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {[
                    { id: 'h1', label: 'Indice 1 · +1 h', value: indice1, set: setIndice1 },
                    { id: 'h2', label: 'Indice 2 · +2 h', value: indice2, set: setIndice2 },
                    { id: 'h3', label: 'Indice 3 · +3 h', value: indice3, set: setIndice3 },
                  ].map(h => (
                    <div key={h.id} className="flex flex-col gap-1.5">
                      <label htmlFor={h.id} className="text-[12px] font-semibold text-[#A3ADBF]">
                        {h.label}
                      </label>
                      <input
                        id={h.id}
                        value={h.value}
                        disabled={readOnly}
                        onChange={e => h.set(e.target.value)}
                        placeholder="Facultatif"
                        className="h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3 text-[13px] text-[#E8ECF4] focus:border-[#45C8FF] focus:outline-none"
                      />
                    </div>
                  ))}
                </div>

                <EnigmaMediaField
                  value={mediaDraft}
                  onChange={setMediaDraft}
                  readOnly={readOnly}
                  hintLabels={['indice 1', 'indice 2', 'indice 3']}
                  maxSizeLabel={maxImageSizeLabel}
                />

                <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-[#1A202C] bg-[#0D1119] px-4 py-3">
                  <div>
                    <div className="text-[14px] font-semibold">Auto-validation des réponses</div>
                    <div className="text-[12px] text-[#8A94A8]">
                      Valide automatiquement sur normalisation (accents, casse, articles, synonymes).
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    disabled={readOnly}
                    checked={autoValidate}
                    onChange={e => setAutoValidate(e.target.checked)}
                    className="h-5 w-5 accent-[#45C8FF]"
                  />
                </label>
              </>
            )}
          </div>

          {/* Secret answer card (Texte only; Motus has its dedicated secret word block above) */}
          {!isMotus ? (
            <div className="card-danger flex flex-col gap-4 p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-[14px] font-semibold text-[#FF8A8A]">
                  <LockIcon size={15} />
                  Réponse secrète
                </span>
                <span className="text-[12px] text-[#A3ADBF]">Jamais envoyée au portail ni aux joueurs</span>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="enigma-answer" className="text-[13px] font-semibold text-[#A3ADBF]">
                  Réponse principale
                </label>
                <input
                  id="enigma-answer"
                  disabled={readOnly}
                  value={reponsePrincipale}
                  onChange={e => setReponsePrincipale(e.target.value)}
                  placeholder="Ex : Le phare"
                  className="h-11 rounded-[10px] border border-[#4A2525] bg-[#0A0D14] px-3.5 text-[14px] text-[#E8ECF4] focus:border-[#FF8A8A] focus:outline-none"
                />
              </div>

              <div className="flex flex-col gap-2">
                <label htmlFor="enigma-syn" className="text-[13px] font-semibold text-[#A3ADBF]">
                  Synonymes acceptés
                </label>
                <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-[#4A2525] bg-[#0A0D14] p-2">
                  {synonyms.map(s => (
                    <span
                      key={s}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#171D29] px-2.5 py-1 text-[12px] font-semibold text-[#E8ECF4]"
                    >
                      {s}
                      {!readOnly ? (
                        <button
                          type="button"
                          aria-label={`Retirer ${s}`}
                          onClick={() => setSynonyms(prev => prev.filter(item => item !== s))}
                          className="text-[#8A94A8] hover:text-[#FF8A8A]"
                        >
                          <CloseIcon size={12} />
                        </button>
                      ) : null}
                    </span>
                  ))}
                  {!readOnly ? (
                    <input
                      id="enigma-syn"
                      value={synInput}
                      onChange={e => setSynInput(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ',') {
                          e.preventDefault();
                          addSynonym();
                        }
                      }}
                      onBlur={addSynonym}
                      placeholder="Ajouter puis Entrée..."
                      className="min-w-[160px] flex-1 bg-transparent px-2 py-1 text-[13px] text-[#E8ECF4] focus:outline-none"
                    />
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {/* Right column: Publication + Live preview */}
        <aside className="flex w-full shrink-0 flex-col gap-4 lg:w-[340px]">
          <div className="card-surface flex flex-col gap-3 p-5">
            <h2 className="m-0 text-[15px] font-semibold">Publication</h2>
            {[
              { id: 'brouillon' as const, label: 'Brouillon', desc: 'Visible des concepteurs et du MJ', allowed: true },
              { id: 'en_stock' as const, label: 'En stock', desc: 'Prête, utilisée si une date reste vide', allowed: true },
              { id: 'planifiee' as const, label: 'Programmée', desc: 'Publiée à une date précise', allowed: isMj },
            ]
              .filter(opt => opt.allowed)
              .map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={readOnly}
                  onClick={() => setStatut(opt.id)}
                  className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition-colors ${
                    statut === opt.id
                      ? 'border-[#45C8FF] bg-[#0E1B25]'
                      : 'border-[#232B3A] bg-[#0D1119] hover:border-[#2E3849]'
                  }`}
                >
                  <span
                    className={`mt-0.5 grid h-4.5 w-4.5 shrink-0 place-items-center rounded-full border-2 ${
                      statut === opt.id ? 'border-[#45C8FF]' : 'border-[#4A5468]'
                    }`}
                  >
                    {statut === opt.id ? <span className="h-2 w-2 rounded-full bg-[#45C8FF]" /> : null}
                  </span>
                  <span>
                    <span className="block text-[14px] font-semibold text-[#E8ECF4]">{opt.label}</span>
                    <span className="block text-[12px] text-[#8A94A8]">{opt.desc}</span>
                  </span>
                </button>
              ))}

            {isMj && statut === 'planifiee' ? (
              <div className="flex flex-col gap-1.5 pt-1">
                <label htmlFor="enigma-date" className="text-[12px] font-semibold text-[#A3ADBF]">
                  Date de publication (YYYY-MM-DD)
                </label>
                <input
                  id="enigma-date"
                  type="date"
                  disabled={readOnly}
                  value={dateProgrammee}
                  onChange={e => setDateProgrammee(e.target.value)}
                  className="h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3 text-[14px] text-[#E8ECF4]"
                />
              </div>
            ) : null}
          </div>

          {/* Live Discord preview */}
          <div className="card-surface flex flex-col gap-3 p-5">
            <div className="flex items-center justify-between">
              <h2 className="m-0 text-[15px] font-semibold">Aperçu côté joueurs</h2>
              <span className="lbl">Salon énigme</span>
            </div>
            <div className="rounded-xl border border-[#1A202C] bg-[#0D1119] p-4">
              <div className="flex items-center gap-2 text-[12px]">
                <BrandMark size={20} />
                <span className="font-semibold text-[#E8ECF4]">Enigme Bot</span>
                <span className="font-mono-code text-[11px] text-[#8A94A8]">17:00</span>
              </div>
              {isBlind ? (
                <>
                  <div className="mt-2.5 text-[15px] font-semibold text-[#E8ECF4]">BLIND TEST DU JOUR</div>
                  <p className="mt-1.5 mb-0 text-[13px] leading-relaxed text-[#C9D0DC]">
                    Écoute {blindDraft.durations[0]} s d’extrait. Raté ? {blindDraft.durations[1]} s, puis {blindDraft.durations[2]} s.
                    Ouvre ton lien personnel pour jouer.
                  </p>
                  <div className="mt-3">
                    <span className="inline-flex h-9 items-center rounded-lg bg-[#B48CFF] px-3.5 text-[12px] font-semibold text-[#120A1F]">
                      Jouer au Blind Test
                    </span>
                  </div>
                  <div className="mt-3 border-t border-[#1A202C] pt-2.5 text-[11px] text-[#8A94A8]">
                    {blindDraft.rewards.join(', ')} pièces selon le palier · clôture à 21:00
                  </div>
                </>
              ) : isMotus ? (
                <>
                  <div className="mt-2.5 text-[15px] font-semibold text-[#E8ECF4]">
                    MOTUS DU JOUR
                  </div>
                  <p className="mt-1.5 mb-0 text-[13px] leading-relaxed text-[#C9D0DC]">
                    Trouve le mot secret en <strong>{motusMaxAttempts} essais max</strong> (
                    {motusRevealFirst ? '1re lettre révélée' : 'sans lettre révélée'}) sur la WebApp.
                  </p>
                  <div className="mt-3">
                    <span className="inline-flex h-9 items-center rounded-lg bg-[#45C8FF] px-3.5 text-[12px] font-semibold text-[#04121A]">
                      Jouer au Motus
                    </span>
                  </div>
                  <div className="mt-3 border-t border-[#1A202C] pt-2.5 text-[11px] text-[#8A94A8]">
                    Lien magique personnel en message éphémère · clôture à 21:00
                  </div>
                </>
              ) : (
                <>
                  <div className="mt-2.5 text-[15px] font-semibold text-[#E8ECF4]">
                    {titre.trim() || 'Titre de l’énigme'}
                  </div>
                  <p className="mt-1.5 mb-0 whitespace-pre-wrap text-[13px] leading-relaxed text-[#C9D0DC]">
                    {enonce.trim() || 'L’énoncé apparaîtra ici tel que les joueurs le liront sur Discord.'}
                  </p>
                  <div className="mt-3 border-t border-[#1A202C] pt-2.5 text-[11px] text-[#8A94A8]">
                    10 pièces avant 18:00 · <span className="font-mono-code text-[#A3ADBF]">/deviner</span> pour répondre
                  </div>
                </>
              )}
            </div>
          </div>

          {!isMj ? (
            <div className="card-surface p-4 text-[12px] leading-relaxed text-[#8A94A8]">
              <strong className="text-[#E8ECF4]">Concepteurs</strong> : tu crées et enregistres en brouillon ou en stock. Seul le MJ programme une date.
            </div>
          ) : null}

          {isEdit && !readOnly && (isMj || existing?.statut === 'brouillon') ? (
            <button
              type="button"
              disabled={busy}
              onClick={handleDelete}
              className="h-11 rounded-[10px] border border-[#5A2626] bg-transparent text-[13px] font-semibold text-[#FF8A8A] hover:bg-[#160E10] disabled:opacity-50"
            >
              Supprimer cette énigme
            </button>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
