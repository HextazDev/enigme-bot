'use client';

import Link from 'next/link';
import { useState } from 'react';
import { BrandWordmark } from './BrandLogo';
import { CloseIcon, MenuIcon } from './Icons';

export function PortalHeader({
  active = 'season',
  discordUrl,
}: {
  active?: 'season' | 'hof' | 'rules' | 'none';
  discordUrl?: string;
}) {
  const [open, setOpen] = useState(false);

  const navItems = [
    { id: 'season' as const, href: '/', label: 'Saison en cours' },
    { id: 'hof' as const, href: '/hall-of-fame', label: 'Hall of Fame' },
    { id: 'rules' as const, href: '/regles', label: 'Règles' },
  ];

  return (
    <header className="border-b border-[#1A202C] bg-[#0A0D14]">
      <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-4 px-4 py-3.5 sm:px-8 sm:py-4">
        <div className="flex items-center gap-8">
          <Link href="/" className="text-[#E8ECF4] no-underline">
            <BrandWordmark />
          </Link>
          <nav aria-label="Navigation principale" className="hidden items-center gap-1.5 md:flex">
            {navItems.map(item => (
              <Link
                key={item.id}
                href={item.href}
                aria-current={active === item.id ? 'page' : undefined}
                className={`rounded-lg px-3.5 py-2.5 text-[14px] font-semibold no-underline transition-colors ${
                  active === item.id
                    ? 'bg-[#171D29] text-[#E8ECF4]'
                    : 'text-[#A3ADBF] hover:bg-[#11161F] hover:text-[#E8ECF4]'
                }`}
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-2.5">
          <Link
            href="/admin"
            className="hidden h-11 items-center rounded-[10px] border border-[#2E3849] bg-[#171D29] px-4 text-[13px] font-semibold text-[#A3ADBF] no-underline transition-colors hover:text-[#E8ECF4] md:inline-flex"
          >
            Back-office
          </Link>
          {discordUrl ? (
            <a
              href={discordUrl}
              target="_blank"
              rel="noreferrer"
              className="hidden h-11 items-center rounded-[10px] bg-[#45C8FF] px-4.5 text-[14px] font-semibold text-[#04121A] no-underline transition-opacity hover:opacity-90 sm:inline-flex"
            >
              Jouer sur Discord
            </a>
          ) : (
            <Link
              href="/regles"
              className="hidden h-11 items-center rounded-[10px] bg-[#45C8FF] px-4.5 text-[14px] font-semibold text-[#04121A] no-underline transition-opacity hover:opacity-90 sm:inline-flex"
            >
              Jouer sur Discord
            </Link>
          )}
          <button
            type="button"
            onClick={() => setOpen(v => !v)}
            aria-label="Menu"
            aria-expanded={open}
            className="grid h-11 w-11 place-items-center rounded-[10px] border border-[#2E3849] bg-[#171D29] text-[#E8ECF4] md:hidden"
          >
            {open ? <CloseIcon size={18} /> : <MenuIcon size={20} />}
          </button>
        </div>
      </div>

      {open ? (
        <div className="border-t border-[#1A202C] bg-[#0D1119] px-4 py-3 md:hidden">
          <nav className="flex flex-col gap-1">
            {navItems.map(item => (
              <Link
                key={item.id}
                href={item.href}
                onClick={() => setOpen(false)}
                className={`rounded-lg px-3.5 py-3 text-[14px] font-semibold no-underline ${
                  active === item.id ? 'bg-[#171D29] text-[#E8ECF4]' : 'text-[#A3ADBF]'
                }`}
              >
                {item.label}
              </Link>
            ))}
            <Link
              href="/admin"
              onClick={() => setOpen(false)}
              className="rounded-lg px-3.5 py-3 text-[14px] font-semibold text-[#A3ADBF] no-underline"
            >
              Back-office MJ / Concepteurs
            </Link>
          </nav>
        </div>
      ) : null}
    </header>
  );
}
