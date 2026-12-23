import { useId } from 'react';

interface OrgVerifiedBadgeProps {
  size?: 'sm' | 'md';
  className?: string;
}

export function OrgVerifiedBadge({ size = 'sm', className = '' }: OrgVerifiedBadgeProps) {
  const gradId = useId();
  const dim = size === 'md' ? 'size-5' : 'size-4';
  const label = '已认证组织成员 · 已解锁里空间';
  return (
    <span
      title={label}
      aria-label={label}
      role="img"
      className={`inline-flex shrink-0 items-center justify-center rounded-full shadow-sm shadow-amber-500/40 ${dim} ${className}`}
    >
      <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FEF08A" />
            <stop offset="50%" stopColor="#F59E0B" />
            <stop offset="100%" stopColor="#D97706" />
          </linearGradient>
        </defs>
        <circle cx="12" cy="12" r="11" fill={`url(#${gradId})`} stroke="#FEF9C3" strokeWidth="1.2" />
        <path
          d="M7.6 7.8L12 16.8L16.4 7.8"
          fill="none"
          stroke="#1C1003"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}
