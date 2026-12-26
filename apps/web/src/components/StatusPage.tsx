import type { ReactNode } from 'react';

/** A page that only says what happened and offers a way on. */
export function StatusPage({
  title,
  children,
  actions,
}: {
  title: string;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div className="space-y-5 py-[clamp(4rem,12vw,11.5rem)]">
      <h1 className="text-[clamp(2.5rem,5.4vw,4.75rem)] leading-[1.05] font-bold tracking-[-0.035em]">
        {title}
      </h1>
      <p className="max-w-[46ch] text-[19px] leading-normal text-ink-soft">{children}</p>
      <div className="flex flex-wrap gap-3">{actions}</div>
    </div>
  );
}
