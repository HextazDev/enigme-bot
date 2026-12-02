'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

interface PlayerChoice {
  discordId: string;
  username: string;
  estFantome: boolean;
}

export function SupervisionActions({
  players,
  seasonActive,
}: {
  players: PlayerChoice[];
  seasonActive: boolean;
}) {
  const router = useRouter();
  const [showCooldown, setShowCooldown] = useState(false);
  const [selectedPlayer, setSelectedPlayer] = useState(players[0]?.discordId ?? '');
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  async function handleResetCooldown() {
    if (!selectedPlayer) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/actions/reset-cooldown', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ discordId: selectedPlayer }),
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) throw new Error(data.message || 'Échec de la réinitialisation.');
      setFeedback({ kind: 'ok', text: 'Cooldown réinitialisé avec succès.' });
      setShowCooldown(false);
      router.refresh();
    } catch (error) {
      setFeedback({ kind: 'err', text: error instanceof Error ? error.message : 'Erreur inattendue.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleEndSeason() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/actions/end-season', { method: 'POST' });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) throw new Error(data.message || 'Impossible de clôturer la saison.');
      setFeedback({ kind: 'ok', text: 'Saison clôturée et archivée au Hall of Fame.' });
      setConfirmEnd(false);
      router.refresh();
    } catch (error) {
      setFeedback({ kind: 'err', text: error instanceof Error ? error.message : 'Erreur inattendue.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card-surface flex flex-col gap-2.5 p-5">
      <h2 className="m-0 mb-1 text-[15px] font-semibold">Actions rapides</h2>

      {feedback ? (
        <div
          className={`rounded-[10px] border px-3 py-2 text-[13px] ${
            feedback.kind === 'ok'
              ? 'border-[#3DD68C]/40 bg-[#3DD68C]/10 text-[#3DD68C]'
              : 'border-[#6A3030] bg-[#160E10] text-[#FF8A8A]'
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      <button
        type="button"
        onClick={() => setShowCooldown(v => !v)}
        disabled={players.length === 0}
        className="h-11 rounded-[10px] border border-[#2E3849] bg-[#171D29] px-3.5 text-left text-[13px] font-semibold text-[#E8ECF4] hover:bg-[#1E2635] disabled:opacity-45"
      >
        Réinitialiser le cooldown d’un joueur
      </button>

      {showCooldown ? (
        <div className="flex flex-col gap-2 rounded-xl border border-[#232B3A] bg-[#0D1119] p-3">
          <select
            value={selectedPlayer}
            onChange={e => setSelectedPlayer(e.target.value)}
            className="h-10 rounded-lg border border-[#2E3849] bg-[#0A0D14] px-3 text-[13px] text-[#E8ECF4]"
          >
            {players.map(p => (
              <option key={p.discordId} value={p.discordId}>
                {p.username} {p.estFantome ? '(Fantôme)' : ''}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleResetCooldown}
              className="h-9 flex-1 rounded-lg bg-[#45C8FF] text-[12px] font-semibold text-[#04121A] disabled:opacity-50"
            >
              Confirmer
            </button>
            <button
              type="button"
              onClick={() => setShowCooldown(false)}
              className="h-9 rounded-lg border border-[#2E3849] px-3 text-[12px] font-semibold text-[#A3ADBF]"
            >
              Annuler
            </button>
          </div>
        </div>
      ) : null}

      <Link
        href="/admin/config"
        className="flex h-11 items-center rounded-[10px] border border-[#2E3849] bg-[#171D29] px-3.5 text-[13px] font-semibold text-[#E8ECF4] no-underline hover:bg-[#1E2635]"
      >
        Changer le preset de saison
      </Link>

      {!confirmEnd ? (
        <button
          type="button"
          disabled={!seasonActive || busy}
          onClick={() => setConfirmEnd(true)}
          className="h-11 rounded-[10px] border border-[#5A2626] bg-transparent px-3.5 text-left text-[13px] font-semibold text-[#FF8A8A] hover:bg-[#160E10] disabled:opacity-40"
        >
          Terminer la saison maintenant
        </button>
      ) : (
        <div className="flex flex-col gap-2 rounded-xl border border-[#6A3030] bg-[#160E10] p-3">
          <div className="text-[12px] text-[#FF8A8A]">
            Cette action clôture la saison, attribue les étoiles bonus et archive le podium au Hall of Fame.
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleEndSeason}
              className="h-9 flex-1 rounded-lg bg-[#FF6B6B] text-[12px] font-semibold text-[#0A0D14] disabled:opacity-50"
            >
              Oui, clôturer
            </button>
            <button
              type="button"
              onClick={() => setConfirmEnd(false)}
              className="h-9 rounded-lg border border-[#2E3849] px-3 text-[12px] font-semibold text-[#E8ECF4]"
            >
              Annuler
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
