/**
 * A yes/no state as a dot (#390): filled when on, a ring when off, so it
 * reads without colour, with the state as its text alternative.
 */
function StatusDot({ on, label }: { on: boolean; label: string }) {
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`inline-block size-2 shrink-0 rounded-full border ${
        on ? 'border-emerald-500 bg-emerald-500' : 'border-zinc-400'
      }`}
    />
  );
}

export function MonitoredDot({ monitored }: { monitored: boolean }) {
  return <StatusDot on={monitored} label={monitored ? 'Monitored' : 'Not monitored'} />;
}

export function OnDiskDot({ hasFile }: { hasFile: boolean }) {
  return <StatusDot on={hasFile} label={hasFile ? 'On disk' : 'No file'} />;
}
