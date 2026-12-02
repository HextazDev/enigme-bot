import { avatarColorFor, initialsFor } from '@/lib/format';

export function PlayerAvatar({
  username,
  avatarUrl,
  size = 38,
  ring = 'none',
}: {
  username: string;
  avatarUrl?: string | null;
  size?: number;
  ring?: 'gold' | 'ile' | 'ghost' | 'none';
}) {
  const bg = avatarColorFor(username);
  const initials = initialsFor(username);
  const borderClass =
    ring === 'gold'
      ? 'border-2 border-[#F4C152]'
      : ring === 'ile'
        ? 'border-2 border-[#4FE0B0]'
        : ring === 'ghost'
          ? 'border-2 border-dashed border-[#4A5468]'
          : 'border-2 border-transparent';

  const fontSize = size >= 96 ? 34 : size >= 56 ? 17 : size >= 44 ? 14 : 12;

  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={username}
        width={size}
        height={size}
        style={{ width: size, height: size }}
        className={`shrink-0 rounded-full object-cover ${borderClass} ${ring === 'ghost' ? 'opacity-65 grayscale' : ''}`}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        backgroundColor: ring === 'ghost' ? '#1A202C' : bg,
        fontSize,
      }}
      className={`inline-grid shrink-0 place-items-center rounded-full font-bold ${borderClass} ${ring === 'ghost' ? 'text-[#8A94A8]' : 'text-[#E8ECF4]'}`}
    >
      {initials}
    </span>
  );
}
