/** Buttons that switch between views of a page. One is always on. */
export function ViewPills<T extends string>({
  label,
  views,
  value,
  onChange,
  look = 'joined',
}: {
  /** What is being switched, for screen readers: "Movies view". */
  label: string;
  views: readonly { id: T; label: string }[];
  value: T;
  onChange: (view: T) => void;
  /** `joined` for two or three views, `separate` for a longer choice that may wrap. */
  look?: 'joined' | 'separate';
}) {
  const joined = look === 'joined';
  return (
    <div
      role="group"
      aria-label={label}
      className={joined ? 'inline-flex rounded-md bg-raised' : 'flex flex-wrap gap-2'}
    >
      {views.map((view) => (
        <button
          key={view.id}
          type="button"
          aria-pressed={view.id === value}
          onClick={() => onChange(view.id)}
          className={`min-h-11 cursor-pointer text-[15px] font-semibold focus-visible:relative motion-safe:transition-colors ${
            joined ? 'px-4.5 first:rounded-l-md last:rounded-r-md' : 'rounded-full px-4'
          } ${
            view.id === value ? 'bg-ink text-canvas' : 'bg-raised text-ink-soft hover:bg-control'
          }`}
        >
          {view.label}
        </button>
      ))}
    </div>
  );
}
