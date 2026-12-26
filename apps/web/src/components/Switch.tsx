/** An on/off setting that takes effect at once. */
export function Switch({
  label,
  hideLabel = false,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  /** For a row that already shows the name; screen readers still hear it. */
  hideLabel?: boolean;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="relative inline-flex min-h-11 cursor-pointer items-center gap-3 rounded-md text-left text-base font-semibold text-ink disabled:cursor-default disabled:opacity-40"
    >
      {/* The knob's place tells on from off without color. */}
      <span
        aria-hidden="true"
        className={`flex h-7 w-12 shrink-0 items-center rounded-full border px-[3px] motion-safe:transition-colors ${
          checked ? 'border-accent bg-accent' : 'border-line-control bg-control'
        }`}
      >
        <span
          className={`size-5 rounded-full motion-safe:transition-transform ${
            checked ? 'translate-x-5 bg-on-accent' : 'bg-ink'
          }`}
        />
      </span>
      <span className={hideLabel ? 'sr-only' : undefined}>{label}</span>
    </button>
  );
}
