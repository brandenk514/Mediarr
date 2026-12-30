import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { clockText } from '../lib/play-time';

const STEP_MS = 10_000;
const PAGE_MS = 60_000;
/** Dragging passes many places; only one where it rests is loaded. */
const SEEK_AFTER_MS = 200;

export function hasModifier(event: { ctrlKey: boolean; altKey: boolean; metaKey: boolean }): boolean {
  return event.ctrlKey || event.altKey || event.metaKey;
}

/** Where the handle is while it moves; `onSeek` gets the place where it rests. */
export function useSeek(
  positionMs: number,
  /** 0 while it is unknown. */
  durationMs: number,
  onSeek: (ms: number) => void,
) {
  const [draggedMs, setDraggedMs] = useState<number | null>(null);
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return {
    shownMs: Math.min(draggedMs ?? positionMs, durationMs || Infinity),
    isDragged: draggedMs !== null,
    moveTo(ms: number) {
      const target = Math.min(Math.max(ms, 0), durationMs);
      setDraggedMs(target);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        onSeek(target);
        setDraggedMs(null);
      }, SEEK_AFTER_MS);
    },
  };
}

/** The position in a title, for every player. Use it with `useSeek`. */
export function SeekSlider({
  positionMs,
  durationMs,
  onMove,
  className = '',
}: {
  positionMs: number;
  /** 0 while it is unknown. */
  durationMs: number;
  onMove: (ms: number) => void;
  /** Placement only. */
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <input
      type="range"
      aria-label={t('play.position')}
      aria-valuetext={t('play.positionOf', {
        position: clockText(positionMs),
        duration: clockText(durationMs),
      })}
      min={0}
      max={Math.floor(durationMs / 1000)}
      value={Math.floor(positionMs / 1000)}
      disabled={durationMs === 0}
      onChange={(event) => onMove(Number(event.target.value) * 1000)}
      onKeyDown={(event) => {
        // One second at a time, as the browser would, goes nowhere.
        const steps = new Map([
          ['ArrowLeft', -STEP_MS],
          ['ArrowDown', -STEP_MS],
          ['PageDown', -PAGE_MS],
          ['ArrowRight', STEP_MS],
          ['ArrowUp', STEP_MS],
          ['PageUp', PAGE_MS],
        ]);
        const step = steps.get(event.key);
        if (step === undefined || hasModifier(event)) return;
        event.preventDefault();
        onMove(positionMs + step);
      }}
      className={`h-8 min-w-0 cursor-pointer accent-accent ${className}`}
    />
  );
}
