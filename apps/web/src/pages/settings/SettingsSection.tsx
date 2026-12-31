// Section chrome of the redesigned settings (#598), drawn from
// docs/design/settings-general.webp and settings-infrastructure.webp: a bold
// heading with its action button at the right, a muted description, and rows
// separated by hairlines. One implementation for every settings section so
// later slices (#600, #599, #269, #571) add sections without restyling.
import type { ReactNode } from 'react';

export function SettingsSection({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: ReactNode;
  /** The section's action button, at the right of the heading. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold tracking-tight text-ink">{title}</h2>
        {action}
      </div>
      {description !== undefined && description !== null && (
        <div className="max-w-[75ch] text-[15px] text-ink-muted">{description}</div>
      )}
      {children}
    </section>
  );
}

const STATUS_COLOR = {
  good: 'text-good',
  problem: 'text-problem',
  attention: 'text-accent-ink',
  muted: 'text-ink-muted',
};

/** A row's right-hand state word: "Connected", "Not responding", "Off". */
export function RowStatus({
  tone,
  children,
}: {
  /** `attention`: something waits for the admin. */
  tone: 'good' | 'problem' | 'attention' | 'muted';
  children: ReactNode;
}) {
  // eslint-disable-next-line security/detect-object-injection -- tone is one of the keys
  return <span className={`text-[15px] font-medium ${STATUS_COLOR[tone]}`}>{children}</span>;
}

/**
 * One hairline-separated row: the name and its meta line at the left, the
 * state word and the row's buttons at the right, in that order.
 */
export function SettingsRow({
  title,
  meta,
  status,
  actions,
  children,
}: {
  title: ReactNode;
  /** The small second line: a path, a summary, the last check's outcome. */
  meta?: ReactNode;
  status?: ReactNode;
  actions?: ReactNode;
  /** Extra content under the row's two columns (an expanded editor). */
  children?: ReactNode;
}) {
  return (
    <div className="border-t border-line py-4 first:mt-3">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">
        <div className="min-w-0 flex-1 basis-56">
          <div className="text-base font-semibold text-ink">{title}</div>
          {meta !== undefined && meta !== null && (
            <div className="mt-0.5 text-sm text-ink-muted">{meta}</div>
          )}
        </div>
        {status}
        {actions !== undefined && actions !== null && (
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        )}
      </div>
      {children}
    </div>
  );
}