import type { ReactNode } from 'react';

/** One part of a title's Manage or Details tab. */
export function TitleSection({
  title,
  note,
  children,
}: {
  title: string;
  /** What it does, below the heading. */
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div className="space-y-1.5">
        <h3 className="text-lg font-bold">{title}</h3>
        {note && <p className="max-w-[80ch] text-base text-ink-soft">{note}</p>}
      </div>
      {children}
    </section>
  );
}
