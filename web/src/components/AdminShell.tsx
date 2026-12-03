'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { AuthSessionUser } from '@/lib/types';
import { BrandWordmark } from './BrandLogo';
import { PlayerAvatar } from './PlayerAvatar';
import {
  ActivityIcon,
  CalendarIcon,
  ExternalLinkIcon,
  FlagIcon,
  ListIcon,
  LogoutIcon,
  PlayIcon,
  PlusIcon,
  SlidersIcon,
} from './Icons';

export type AdminNavKey = 'supervision' | 'enigmes' | 'quiz' | 'config' | 'samedi' | 'concepteur' | 'nouvelle' | 'saison';

export function AdminShell({
  user,
  active,
  stockAvailable,
  children,
}: {
  user: AuthSessionUser;
  active: AdminNavKey;
  stockAvailable?: number;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const isMj = user.role === 'mj';

  const mjNav = [
    { key: 'supervision' as const, href: '/admin', label: 'Supervision', short: 'Supervision', icon: ActivityIcon },
    { key: 'enigmes' as const, href: '/admin/enigmes', label: "Banque d'énigmes", short: 'Énigmes', icon: CalendarIcon },
    { key: 'quiz' as const, href: '/admin/quiz', label: 'Banque QCM', short: 'QCM', icon: ListIcon },
    { key: 'config' as const, href: '/admin/config', label: 'Configuration de saison', short: 'Saison', icon: SlidersIcon },
    { key: 'samedi' as const, href: '/admin/samedi', label: 'Événements du samedi', short: 'Samedi', icon: FlagIcon },
    { key: 'saison' as const, href: '/admin/saison', label: 'Nouvelle saison', short: 'Lancer', icon: PlayIcon },
  ];

  // Concepteur strictly never sees MJ screens (hidden, never greyed out — DESIGN.md §5)
  const concepteurNav = [
    { key: 'concepteur' as const, href: '/admin/concepteur', label: 'Mes propositions', short: 'Propositions', icon: ListIcon },
    { key: 'nouvelle' as const, href: '/admin/enigmes/nouvelle', label: 'Nouvelle énigme', short: 'Nouvelle', icon: PlusIcon },
    { key: 'quiz' as const, href: '/admin/quiz', label: 'Banque QCM', short: 'QCM', icon: FlagIcon },
  ];

  const items = isMj ? mjNav : concepteurNav;

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.push('/admin/login');
    router.refresh();
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#0A0D14] text-[#E8ECF4] lg:flex-row">
      {/* Desktop sidebar */}
      <aside className="hidden w-[256px] shrink-0 flex-col border-r border-[#1A202C] bg-[#0D1119] px-3.5 py-5 lg:flex">
        <div className="px-2 pb-5">
          <Link href={isMj ? '/admin' : '/admin/concepteur'} className="no-underline">
            <BrandWordmark size="sm" subtitle={isMj ? 'Back-office' : 'Atelier des concepteurs'} />
          </Link>
        </div>

        <nav aria-label="Back-office" className="flex flex-col gap-1">
          {items.map(item => {
            const Icon = item.icon;
            const current = active === item.key;
            return (
              <Link
                key={item.key}
                href={item.href}
                aria-current={current ? 'page' : undefined}
                className={`flex h-10 items-center gap-2.5 rounded-lg px-2.5 text-[14px] font-semibold no-underline transition-colors ${
                  current
                    ? 'bg-[#171D29] text-[#E8ECF4]'
                    : 'text-[#A3ADBF] hover:bg-[#11161F] hover:text-[#E8ECF4]'
                }`}
              >
                <Icon size={18} />
                <span className="truncate">{item.label}</span>
                {item.key === 'enigmes' && stockAvailable !== undefined ? (
                  <span
                    className={`ml-auto grid h-5 min-w-[22px] place-items-center rounded-full px-1.5 text-[11px] font-bold ${
                      stockAvailable > 5
                        ? 'bg-[#3DD68C]/15 text-[#3DD68C]'
                        : stockAvailable >= 3
                          ? 'bg-[#FFB547]/15 text-[#FFB547]'
                          : 'bg-[#FF6B6B]/15 text-[#FF8A8A]'
                    }`}
                  >
                    {stockAvailable}
                  </span>
                ) : null}
              </Link>
            );
          })}
        </nav>

        <div className="my-3.5 mx-2 h-px bg-[#1A202C]" />

        <Link
          href="/"
          className="flex h-10 items-center gap-2.5 rounded-lg px-2.5 text-[14px] font-semibold text-[#A3ADBF] no-underline hover:bg-[#11161F] hover:text-[#E8ECF4]"
        >
          <ExternalLinkIcon size={18} />
          Portail public
        </Link>

        <div className="mt-auto flex items-center justify-between gap-2 border-t border-[#1A202C] px-2 pt-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <PlayerAvatar username={user.username} avatarUrl={user.avatarUrl} size={34} />
            <div className="min-w-0">
              <div className="truncate text-[13px] font-semibold">{user.username}</div>
              <div className="text-[11px] text-[#8A94A8]">
                {isMj ? 'Maître du Jeu · Complet' : 'Concepteur d’énigmes'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            title="Se déconnecter"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-[#8A94A8] hover:bg-[#171D29] hover:text-[#E8ECF4]"
          >
            <LogoutIcon size={16} />
          </button>
        </div>
      </aside>

      {/* Mobile compact header */}
      <header className="flex items-center justify-between border-b border-[#1A202C] bg-[#0D1119] px-4 py-3 lg:hidden">
        <Link href={isMj ? '/admin' : '/admin/concepteur'} className="no-underline">
          <BrandWordmark size="sm" subtitle={isMj ? 'Back-office' : 'Concepteur'} />
        </Link>
        <div className="flex items-center gap-2">
          <PlayerAvatar username={user.username} avatarUrl={user.avatarUrl} size={32} />
          <button
            type="button"
            onClick={handleLogout}
            aria-label="Se déconnecter"
            className="grid h-9 w-9 place-items-center rounded-lg border border-[#232B3A] bg-[#171D29] text-[#A3ADBF]"
          >
            <LogoutIcon size={15} />
          </button>
        </div>
      </header>

      {/* Main content */}
      <main className="min-w-0 flex-1 px-4 py-5 pb-24 sm:px-8 sm:py-7 lg:pb-12">
        <div className="mx-auto max-w-[1160px]">{children}</div>
      </main>

      {/* Mobile bottom tab bar */}
      <nav
        aria-label="Navigation mobile back-office"
        className="fixed inset-x-0 bottom-0 z-30 flex border-t border-[#1A202C] bg-[#0D1119]/95 backdrop-blur lg:hidden"
      >
        {items.map(item => {
          const Icon = item.icon;
          const current = active === item.key;
          return (
            <Link
              key={item.key}
              href={item.href}
              className={`flex flex-1 flex-col items-center justify-center gap-1 py-2.5 text-[11px] font-semibold no-underline ${
                current ? 'text-[#45C8FF]' : 'text-[#8A94A8]'
              }`}
            >
              <Icon size={18} />
              <span>{item.short}</span>
            </Link>
          );
        })}
        {!isMj ? (
          <Link
            href="/"
            className="flex flex-1 flex-col items-center justify-center gap-1 py-2.5 text-[11px] font-semibold text-[#8A94A8] no-underline"
          >
            <ExternalLinkIcon size={18} />
            <span>Portail</span>
          </Link>
        ) : null}
      </nav>
    </div>
  );
}
