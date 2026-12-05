'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { formatCountdownDays } from '@/lib/season-schedule';

function formatRemaining(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  return [hours, minutes, seconds].map(v => String(v).padStart(2, '0')).join(':');
}

export function LiveCountdown({
  targetIso,
  serverNowIso,
  className = 'font-mono-code text-[44px] sm:text-[56px] font-bold leading-[1.05] text-[#45C8FF]',
  format = 'clock',
  refreshAfterElapsedMs,
}: {
  targetIso: string;
  serverNowIso: string;
  className?: string;
  /** `clock`: HH:MM:SS (same day); `days`: « 2 j 14 h » for a launch days away. */
  format?: 'clock' | 'days';
  /**
   * Once the countdown reaches 0, reload the server data after this delay (once per mount), so a card about an event
   * that has happened (season launched by the minute timer) does not stay frozen on « 0 min 00 s ».
   */
  refreshAfterElapsedMs?: number;
}) {
  const router = useRouter();
  const targetMs = new Date(targetIso).getTime();
  const initialRemaining = Math.max(0, targetMs - new Date(serverNowIso).getTime());
  const [remaining, setRemaining] = useState(initialRemaining);

  useEffect(() => {
    const startedAt = Date.now();
    const tick = () => {
      const elapsed = Date.now() - startedAt;
      setRemaining(Math.max(0, initialRemaining - elapsed));
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [initialRemaining]);

  const elapsed = remaining === 0;
  useEffect(() => {
    if (!elapsed || refreshAfterElapsedMs === undefined) return;
    const id = setTimeout(() => router.refresh(), refreshAfterElapsedMs);
    return () => clearTimeout(id);
  }, [elapsed, refreshAfterElapsedMs, router]);

  return (
    <div className={className} suppressHydrationWarning>
      {format === 'days' ? formatCountdownDays(remaining) : formatRemaining(remaining)}
    </div>
  );
}
