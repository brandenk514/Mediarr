import type { ReactNode } from 'react';

/** Line icons on a 20 by 20 grid. Decoration only: the control names itself. */
function LineIcon({ size = 20, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

export function SearchIcon() {
  return (
    <LineIcon>
      <circle cx="9" cy="9" r="6" />
      <path d="M13.5 13.5L18 18" />
    </LineIcon>
  );
}

export function CloseIcon() {
  return (
    <LineIcon>
      <path d="M4 4L16 16M16 4L4 16" />
    </LineIcon>
  );
}

export function SettingsIcon() {
  return (
    <LineIcon>
      <path d="M2 6h9M15 6h3M2 14h3M9 14h9" />
      <circle cx="13" cy="6" r="2" />
      <circle cx="7" cy="14" r="2" />
    </LineIcon>
  );
}

export function BackIcon() {
  return (
    <LineIcon>
      <path d="M12.5 3L5.5 10L12.5 17" />
    </LineIcon>
  );
}

export function ForwardIcon() {
  return (
    <LineIcon>
      <path d="M7.5 3L14.5 10L7.5 17" />
    </LineIcon>
  );
}

export function DownIcon() {
  return (
    <LineIcon size={16}>
      <path d="M3 6.5L10 13.5L17 6.5" />
    </LineIcon>
  );
}

export function InfoIcon() {
  return (
    <LineIcon>
      <circle cx="10" cy="10" r="8" />
      <path d="M10 9V14M10 6V6.1" />
    </LineIcon>
  );
}

export function WarningIcon() {
  return (
    <LineIcon size={22}>
      <path d="M10 2.5L18.5 17H1.5Z" />
      <path d="M10 8V11.5M10 14.2V14.3" />
    </LineIcon>
  );
}

export function PlayIcon() {
  return (
    <svg
      aria-hidden="true"
      width="14"
      height="16"
      viewBox="0 0 14 16"
      fill="currentColor"
      className="shrink-0"
    >
      <path d="M0 0L14 8L0 16Z" />
    </svg>
  );
}
