import { createContext, useContext, type ReactNode } from 'react';

/** The heading of the sections: `h3` in a pop-up, below its title. */
export const SectionHeadingContext = createContext<'h2' | 'h3'>('h3');

/** One part of a title's Manage or Details tab, or of a creator's page. */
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
  const Heading = useContext(SectionHeadingContext);
  return (
    <section className="space-y-3">
      <div className="space-y-1.5">
        <Heading className="text-lg font-bold">{title}</Heading>
        {note && <p className="max-w-[80ch] text-base text-ink-soft">{note}</p>}
      </div>
      {children}
    </section>
  );
}
