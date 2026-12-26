type Tone = 'accent' | 'plain';

const clamp = (percent: number) => Math.min(100, Math.max(0, percent));

/** The bar alone, for places that already say the progress in words. */
export function ProgressTrack({ percent, tone = 'accent' }: { percent: number; tone?: Tone }) {
  return (
    <span aria-hidden="true" className="block h-1 overflow-hidden rounded-full bg-white/35">
      <span
        className={`block h-full rounded-full ${tone === 'accent' ? 'bg-accent' : 'bg-white'}`}
        style={{ width: `${clamp(percent)}%` }}
      />
    </span>
  );
}

export function ProgressBar({
  label,
  percent,
  tone,
}: {
  /** What is progressing: "Downloading The General". */
  label: string;
  percent: number;
  tone?: Tone;
}) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamp(percent))}
    >
      <ProgressTrack percent={percent} tone={tone} />
    </div>
  );
}
