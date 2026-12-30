import type { ReactNode } from 'react';

/** The icons of the players, on a 24 by 24 grid. Decoration: the control names itself. */
function PlayerIcon({ size = 24, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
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

export function PlayingIcon() {
  return (
    <PlayerIcon size={28}>
      <path d="M7 4.5L19 12L7 19.5Z" fill="currentColor" />
    </PlayerIcon>
  );
}

export function PauseIcon() {
  return (
    <PlayerIcon size={28}>
      <path d="M8 5V19M16 5V19" strokeWidth="4" />
    </PlayerIcon>
  );
}

/** The contents of a book. */
export function ContentsIcon() {
  return (
    <PlayerIcon>
      <path d="M4 6H20M4 12H20M4 18H14" />
    </PlayerIcon>
  );
}

export function PreviousPageIcon() {
  return (
    <PlayerIcon size={26}>
      <path d="M15 4L7 12L15 20" />
    </PlayerIcon>
  );
}

export function NextPageIcon() {
  return (
    <PlayerIcon size={26}>
      <path d="M9 4L17 12L9 20" />
    </PlayerIcon>
  );
}

export function PreviousIcon() {
  return (
    <PlayerIcon>
      <path d="M18 5L8 12L18 19Z" fill="currentColor" />
      <path d="M5.5 5V19" />
    </PlayerIcon>
  );
}

export function NextIcon() {
  return (
    <PlayerIcon>
      <path d="M6 5L16 12L6 19Z" fill="currentColor" />
      <path d="M18.5 5V19" />
    </PlayerIcon>
  );
}

export function ShuffleIcon() {
  return (
    <PlayerIcon>
      <path d="M3 7H7L17 17H21M3 17H7L10 14M14 10L17 7H21M18.5 4.5L21 7L18.5 9.5M18.5 14.5L21 17L18.5 19.5" />
    </PlayerIcon>
  );
}

export function RepeatIcon() {
  return (
    <PlayerIcon>
      <path d="M17 3L20 6L17 9M4 12V9A3 3 0 0 1 7 6H20M7 21L4 18L7 15M20 12V15A3 3 0 0 1 17 18H4" />
    </PlayerIcon>
  );
}

/** Makes the player small again. */
export function ShrinkIcon() {
  return (
    <PlayerIcon>
      <path d="M5 9L12 16L19 9" />
    </PlayerIcon>
  );
}

function Ten({ x }: { x: number }) {
  return (
    <text x={x} y="16.6" fontSize="8" fontWeight="700" textAnchor="middle" fill="currentColor" stroke="none">
      10
    </text>
  );
}

export function SkipBackIcon() {
  return (
    <PlayerIcon size={30}>
      <path d="M4 4V9H9" />
      <path d="M4.6 9A8 8 0 1 1 4 13" />
      <Ten x={12.4} />
    </PlayerIcon>
  );
}

export function SkipForwardIcon() {
  return (
    <PlayerIcon size={30}>
      <path d="M20 4V9H15" />
      <path d="M19.4 9A8 8 0 1 0 20 13" />
      <Ten x={11.6} />
    </PlayerIcon>
  );
}

export function SoundIcon({ isMuted }: { isMuted: boolean }) {
  return (
    <PlayerIcon>
      <path d="M4 9.5V14.5H7.5L12 18.5V5.5L7.5 9.5Z" fill="currentColor" />
      <path
        d={
          isMuted
            ? 'M16 9.5L21 14.5M21 9.5L16 14.5'
            : 'M15.5 9A4.2 4.2 0 0 1 15.5 15M18 6.5A7.8 7.8 0 0 1 18 17.5'
        }
      />
    </PlayerIcon>
  );
}

export function SpeedIcon() {
  return (
    <PlayerIcon>
      <circle cx="12" cy="13" r="8" />
      <path d="M12 13L15.5 9.5" />
    </PlayerIcon>
  );
}

/** A picture that grows to the sides of its frame, or fits inside it. */
export function FillIcon({ isFilled }: { isFilled: boolean }) {
  return (
    <PlayerIcon>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path
        d={
          isFilled
            ? 'M6 12H10M8 10L10 12L8 14M18 12H14M16 10L14 12L16 14'
            : 'M10 12H6M8 10L6 12L8 14M14 12H18M16 10L18 12L16 14'
        }
      />
    </PlayerIcon>
  );
}

export function FullScreenIcon({ isFull }: { isFull: boolean }) {
  return (
    <PlayerIcon>
      <path
        d={
          isFull
            ? 'M9 4V9H4M15 4V9H20M15 20V15H20M9 20V15H4'
            : 'M4 9V4H9M15 4H20V9M20 15V20H15M9 20H4V15'
        }
      />
    </PlayerIcon>
  );
}

export function CheckIcon() {
  return (
    <PlayerIcon size={20}>
      <path d="M5 12.5L10 17.5L19 7" />
    </PlayerIcon>
  );
}

export function QualityIcon() {
  return (
    <PlayerIcon>
      <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
      <path d="M7.5 9.2v5.6M11 9.2v5.6M7.5 12H11M13.6 9.2v5.6h.9a2.8 2.8 0 0 0 0-5.6z" />
    </PlayerIcon>
  );
}

export function SubtitlesIcon() {
  return (
    <PlayerIcon>
      <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
      <path d="M6.5 11H9.5M12.5 11H17.5M6.5 15H11.5M14.5 15H17.5" />
    </PlayerIcon>
  );
}

export function EpisodesIcon() {
  return (
    <PlayerIcon>
      <path d="M4 6H20M4 12H20M4 18H14" />
    </PlayerIcon>
  );
}
