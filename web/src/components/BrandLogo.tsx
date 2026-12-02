export function BrandMark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" role="img" aria-label="Logo Enigme Bot" className="shrink-0">
      <rect x="2" y="2" width="36" height="36" rx="9" fill="none" stroke="#45C8FF" strokeWidth="3" />
      <path
        d="M14.5 15a5.5 5.5 0 1 1 7.7 5c-1.4.6-2.2 1.9-2.2 3.4v1.1"
        fill="none"
        stroke="#E8ECF4"
        strokeWidth="3.4"
        strokeLinecap="round"
      />
      <circle cx="20" cy="30" r="2.6" fill="#F4C152" />
    </svg>
  );
}

export function BrandWordmark({
  subtitle,
  size = 'md',
}: {
  subtitle?: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const markSize = size === 'sm' ? 28 : size === 'lg' ? 36 : 30;
  const textClass =
    size === 'sm'
      ? 'text-[20px]'
      : size === 'lg'
        ? 'text-[28px]'
        : 'text-[24px]';

  return (
    <span className="inline-flex items-center gap-2.5">
      <BrandMark size={markSize} />
      <span className="flex flex-col leading-none">
        <span className={`font-display font-bold tracking-[0.03em] text-[#E8ECF4] ${textClass}`}>
          ENIGME<span className="text-[#45C8FF]">BOT</span>
        </span>
        {subtitle ? <span className="mt-0.5 text-[11px] font-normal text-[#8A94A8]">{subtitle}</span> : null}
      </span>
    </span>
  );
}
