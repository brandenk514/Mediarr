import type { ReactNode } from 'react';

const STATUS_CLASS = { plain: 'text-ink', good: 'text-good', problem: 'text-problem' };

/** Holds `ListRow`s, with a line above and below each. */
export function RowList({ children }: { children: ReactNode }) {
  return <ul className="border-t border-line">{children}</ul>;
}

/** For the link in a row's title: a click anywhere in the row follows it, except on an action. */
export const ROW_LINK_CLASS = 'after:absolute after:inset-0 hover:underline';

/** One item with its details, state and actions, which wrap below it on a phone. */
export function ListRow({
  media,
  title,
  detail,
  status,
  actions,
  highlighted = false,
  children,
}: {
  /** A thumbnail or an avatar. */
  media?: ReactNode;
  /** A link that should cover the whole row takes `ROW_LINK_CLASS`. */
  title: ReactNode;
  detail?: ReactNode;
  /** Always in words; the tone only supports them. */
  status?: { text: string; tone?: keyof typeof STATUS_CLASS };
  actions?: ReactNode;
  /** Stands out from the other rows, such as the one that was just picked. */
  highlighted?: boolean;
  /** What opened below the row, over its whole width. */
  children?: ReactNode;
}) {
  return (
    <li
      className={`relative flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b border-line py-3 ${
        highlighted ? '-mx-2 bg-field px-2' : ''
      }`}
    >
      <div className="flex min-w-0 flex-[1_1_220px] items-center gap-4">
        {media && <div className="shrink-0">{media}</div>}
        <div className="min-w-0 wrap-anywhere">
          <div className="text-[17px] leading-snug font-semibold text-ink">{title}</div>
          {detail && <div className="mt-0.5 text-[15px] text-ink-muted">{detail}</div>}
        </div>
      </div>
      {status && (
        <span className={`text-[15px] font-semibold ${STATUS_CLASS[status.tone ?? 'plain']}`}>
          {status.text}
        </span>
      )}
      {actions && <div className="relative flex flex-wrap items-center gap-2">{actions}</div>}
      {children && <div className="relative basis-full">{children}</div>}
    </li>
  );
}
