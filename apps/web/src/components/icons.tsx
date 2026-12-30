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

export function CheckIcon() {
  return (
    <LineIcon>
      <path d="M4 10.5L8.2 14.7L16 6" />
    </LineIcon>
  );
}

export function BookmarkIcon({ filled }: { filled: boolean }) {
  return (
    <LineIcon>
      <path d="M5 3H15V17L10 13.5L5 17Z" fill={filled ? 'currentColor' : undefined} />
    </LineIcon>
  );
}

export function NotInterestedIcon() {
  return (
    <LineIcon>
      <circle cx="10" cy="10" r="7.5" />
      <path d="M4.8 4.8L15.2 15.2" />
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

/** A television. */
export function SeriesIcon() {
  return (
    <LineIcon>
      <path d="M3 6.5H17V15.5H3ZM6.5 2.5L10 6.5L13.5 2.5M7 18H13" />
    </LineIcon>
  );
}

/** A film strip. */
export function MovieIcon() {
  return (
    <LineIcon>
      <path d="M3 4H17V16H3ZM7 4V16M13 4V16M3 10H7M13 10H17" />
    </LineIcon>
  );
}

/** A note. */
export function MusicIcon() {
  return (
    <LineIcon>
      <path d="M7.5 14.5V4.5L16.5 2.5V12.5M7.5 14.5A2.4 2.4 0 1 1 2.7 14.5A2.4 2.4 0 1 1 7.5 14.5M16.5 12.5A2.4 2.4 0 1 1 11.7 12.5A2.4 2.4 0 1 1 16.5 12.5" />
    </LineIcon>
  );
}

/** An open book. */
export function BookIcon() {
  return (
    <LineIcon>
      <path d="M10 5C8 3.6 5 3.4 2.5 4V15.5C5 15 8 15.2 10 16.6C12 15.2 15 15 17.5 15.5V4C15 3.4 12 3.6 10 5ZM10 5V16.6" />
    </LineIcon>
  );
}

/** Headphones. */
export function AudiobookIcon() {
  return (
    <LineIcon>
      <path d="M3 12V10A7 7 0 0 1 17 10V12M3 11.5H6V17H4.5A1.5 1.5 0 0 1 3 15.5ZM17 11.5H14V17H15.5A1.5 1.5 0 0 0 17 15.5Z" />
    </LineIcon>
  );
}

/** A microphone. */
export function PodcastIcon() {
  return (
    <LineIcon>
      <path d="M10 2.5A2.5 2.5 0 0 1 12.5 5V9A2.5 2.5 0 0 1 7.5 9V5A2.5 2.5 0 0 1 10 2.5ZM4.5 9A5.5 5.5 0 0 0 15.5 9M10 14.5V17.5M7 17.5H13" />
    </LineIcon>
  );
}
