import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth';
import { fetchAdminEnigmas } from '@/lib/bot-api';
import { stockGaugeTone } from '@/lib/format';
import { AdminShell } from '@/components/AdminShell';
import { CheckIcon, CloseIcon, LockIcon, PlusIcon } from '@/components/Icons';
import { BotOfflineScreen } from '@/components/StatusScreens';

export const dynamic = 'force-dynamic';

export default async function ConcepteurDashboardPage() {
  const session = await getServerSession();
  if (!session || session.role === 'none') redirect('/admin/login');
  if (session.role === 'mj') redirect('/admin/enigmes');

  let data;
  try {
    data = await fetchAdminEnigmas(session.discordId);
  } catch {
    return <BotOfflineScreen />;
  }

  const mine = data.enigmas;
  const countBy = (st: string) => mine.filter(e => e.statut === st).length;
  const tone = stockGaugeTone(data.summary.available);

  return (
    <AdminShell user={session} active="concepteur">
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="lbl">Salut {session.username}</div>
            <h1 className="font-display m-0 mt-1.5 text-[44px] font-bold leading-none">MES PROPOSITIONS</h1>
          </div>
          <Link
            href="/admin/enigmes/nouvelle"
            className="inline-flex h-11 items-center gap-2 rounded-[10px] bg-[#45C8FF] px-4.5 text-[14px] font-semibold text-[#04121A] no-underline hover:opacity-90"
          >
            <PlusIcon size={16} />
            Nouvelle énigme
          </Link>
        </div>

        {/* Low stock banner */}
        {data.summary.isLow ? (
          <section className={`${tone.cardClass} flex flex-wrap items-center gap-4 px-5 py-4`}>
            <span className="h-3.5 w-3.5 shrink-0 rounded-[3px]" style={{ backgroundColor: tone.color }} />
            <div className="min-w-[240px] flex-1">
              <div className="text-[15px] font-semibold">
                La réserve est basse : {data.summary.available} énigme{data.summary.available > 1 ? 's' : ''} prête
                {data.summary.available > 1 ? 's' : ''}.
              </div>
              <div className="mt-0.5 text-[13px] text-[#A3ADBF]">
                Le MJ a besoin de nouvelles propositions pour couvrir les prochains jours de semaine.
              </div>
            </div>
            <Link href="/admin/enigmes/nouvelle" className="text-[13px] font-semibold text-[#45C8FF] no-underline">
              Proposer maintenant
            </Link>
          </section>
        ) : null}

        {/* Counters */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="card-surface p-4">
            <div className="lbl">Brouillons</div>
            <div className="font-display mt-2 text-[40px] font-bold leading-none">{countBy('brouillon')}</div>
          </div>
          <div className="card-surface p-4">
            <div className="lbl">En stock</div>
            <div className="font-display mt-2 text-[40px] font-bold leading-none">{countBy('en_stock')}</div>
          </div>
          <div className="card-surface p-4">
            <div className="lbl">Programmées</div>
            <div className="font-display mt-2 text-[40px] font-bold leading-none">{countBy('planifiee')}</div>
          </div>
          <div className="card-surface p-4">
            <div className="lbl">Publiées</div>
            <div className="font-display mt-2 text-[40px] font-bold leading-none">
              {countBy('active') + countBy('terminee')}
            </div>
          </div>
        </section>

        {/* Proposals table + permissions box */}
        <section className="flex flex-col items-start gap-4 lg:flex-row">
          <div className="card-surface w-full min-w-0 flex-1 overflow-hidden">
            <div className="border-b border-[#232B3A] px-5 py-4">
              <h2 className="m-0 text-[15px] font-semibold">Toutes mes propositions</h2>
            </div>
            {mine.length === 0 ? (
              <div className="px-5 py-10 text-center text-[14px] text-[#8A94A8]">
                Tu n’as pas encore proposé d’énigme. Clique sur « Nouvelle énigme » pour commencer.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] border-collapse">
                  <thead>
                    <tr className="text-left">
                      <th className="lbl px-5 py-2.5">Titre</th>
                      <th className="lbl px-2 py-2.5">Type</th>
                      <th className="lbl px-2 py-2.5">Statut</th>
                      <th className="lbl px-5 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mine.map(row => {
                      const editable = row.statut === 'brouillon' || row.statut === 'en_stock';
                      return (
                        <tr key={row.id} className="border-t border-[#1A202C]">
                          <td className="px-5 py-3 text-[14px] font-semibold">{row.titre}</td>
                          <td className="px-2 py-3 text-[11px] font-bold uppercase tracking-[0.06em] text-[#A3ADBF]">
                            {row.type}
                          </td>
                          <td className="px-2 py-3">
                            <span
                              className={`inline-flex h-6 items-center rounded-full px-2.5 text-[12px] font-semibold ${
                                row.statut === 'en_stock'
                                  ? 'bg-[#3DD68C]/12 text-[#3DD68C]'
                                  : row.statut === 'planifiee'
                                    ? 'bg-[#45C8FF]/12 text-[#45C8FF]'
                                    : row.statut === 'brouillon'
                                      ? 'bg-[#171D29] text-[#A3ADBF]'
                                      : 'border border-[#2E3849] text-[#8A94A8]'
                              }`}
                            >
                              {row.statut === 'brouillon'
                                ? 'Brouillon'
                                : row.statut === 'en_stock'
                                  ? 'En stock'
                                  : row.statut === 'planifiee'
                                    ? 'Programmée'
                                    : 'Publiée'}
                            </span>
                          </td>
                          <td className="px-5 py-3 text-right">
                            {editable ? (
                              <Link
                                href={`/admin/enigmes/${row.id}`}
                                className="text-[13px] font-semibold text-[#45C8FF] no-underline hover:text-[#8BDDFF]"
                              >
                                Modifier
                              </Link>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-[12px] text-[#8A94A8]">
                                <LockIcon size={13} />
                                {row.date_programmee ? `${row.date_programmee} · verrouillée` : 'Verrouillée'}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <aside className="card-surface flex w-full shrink-0 flex-col gap-2.5 p-5 lg:w-[300px]">
            <h2 className="m-0 text-[15px] font-semibold">Ce que tu peux faire</h2>
            <div className="flex gap-2.5 text-[13px] text-[#C9D0DC]">
              <CheckIcon size={16} className="mt-0.5 shrink-0 text-[#3DD68C]" />
              Créer, modifier, mettre en stock tes propositions
            </div>
            <div className="flex gap-2.5 text-[13px] text-[#C9D0DC]">
              <CheckIcon size={16} className="mt-0.5 shrink-0 text-[#3DD68C]" />
              Voir quand le MJ programme tes énigmes
            </div>
            <div className="flex gap-2.5 text-[13px] text-[#8A94A8]">
              <CloseIcon size={15} className="mt-0.5 shrink-0 text-[#6B7488]" />
              Programmer une date, régler la saison ou les samedis : MJ uniquement
            </div>
          </aside>
        </section>
      </div>
    </AdminShell>
  );
}
