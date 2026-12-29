import type { ComponentProps } from 'react';
import { ViewPills } from './ViewPills';

/** The top of a library page: its name, and the switch between its views. */
export function LibraryHeader<T extends string>({
  title,
  look,
  ...pills
}: { title: string; look?: 'joined' | 'separate' } & Omit<
  ComponentProps<typeof ViewPills<T>>,
  'look'
>) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <h1 className="text-[clamp(2rem,4vw,3.25rem)] leading-tight font-bold tracking-[-0.03em]">
        {title}
      </h1>
      <ViewPills look={look} {...pills} />
    </header>
  );
}
