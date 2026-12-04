const AVATAR_PALETTE = [
  '#3B2F5C',
  '#1F4A3A',
  '#4A2A2A',
  '#1E3550',
  '#4A3F1E',
  '#2D2550',
  '#4A2340',
  '#23404A',
];

export function avatarColorFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length] ?? '#1E3550';
}

export function initialsFor(name: string): string {
  const clean = name.trim();
  if (!clean) return '??';
  const parts = clean.split(/[\s_-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

export function ordinalFr(rank: number): string {
  return rank === 1 ? '1er' : `${rank}e`;
}

export function formatHourFr(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

export function formatParisDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/** « samedi 5 décembre à 10:00 » (heure de Paris). */
export function formatParisDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const day = new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(date);
  const time = new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
  return `${day} à ${time}`;
}

export function formatParisHeaderDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const day = new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris',
    weekday: 'long',
    day: 'numeric',
    month: 'short',
  }).format(date);
  const time = new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
  return `${day} · ${time}`;
}

export function formatSeasonDateRange(startedAt: string | null, endedAt: string): string {
  const fmt = new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris',
    month: 'short',
    year: 'numeric',
  });
  const end = fmt.format(new Date(endedAt));
  if (!startedAt) return end;
  const start = fmt.format(new Date(startedAt));
  return start === end ? end : `${start} – ${end}`;
}

export function formatUptimeFr(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days} j ${hours} h`;
  if (hours > 0) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

export function stockGaugeTone(available: number): {
  level: 'ok' | 'warn' | 'critical';
  label: string;
  color: string;
  cardClass: string;
} {
  if (available > 5) {
    return { level: 'ok', label: 'Confortable', color: '#3DD68C', cardClass: 'card-surface' };
  }
  if (available >= 3) {
    return { level: 'warn', label: 'À surveiller', color: '#FFB547', cardClass: 'card-warn' };
  }
  return { level: 'critical', label: 'Critique', color: '#FF6B6B', cardClass: 'card-danger' };
}

export function modeAccent(modeId: string): { label: string; color: string } {
  if (modeId === 'ile_defis') return { label: "Île aux défis", color: '#4FE0B0' };
  return { label: 'Mario Party', color: '#B48CFF' };
}

export function bonusDieLabelFr(die: string | null): string {
  switch (die) {
    case 'gold':
      return 'Or';
    case 'silver':
      return 'Argent';
    case 'bronze':
      return 'Bronze';
    case 'chocolat':
      return 'Chocolat';
    default:
      return '—';
  }
}

export function formatWeekdayShortFr(day: number): string {
  const names = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];
  return names[day] ?? String(day);
}
