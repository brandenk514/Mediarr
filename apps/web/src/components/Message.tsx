import type { ReactNode } from 'react';

interface MessageProps {
  children: ReactNode;
  /** Size and spacing; the colour belongs to the message. */
  className?: string;
}

/**
 * Messages that appear in response to a load or an action, announced by
 * screen readers (#391). Text that is part of a list row, such as "Import
 * failed" in the grab history, is content: use a plain paragraph there.
 */
export function ErrorMessage({ children, className = 'text-sm' }: MessageProps) {
  return (
    <p role="alert" className={`${className} text-red-400`}>
      {children}
    </p>
  );
}

export function SuccessMessage({ children, className = 'text-sm' }: MessageProps) {
  return (
    <p role="status" className={`${className} text-emerald-400`}>
      {children}
    </p>
  );
}

/** The outcome of something that can go either way, such as a connection test. */
export function ResultMessage({ ok, ...props }: MessageProps & { ok: boolean }) {
  return ok ? <SuccessMessage {...props} /> : <ErrorMessage {...props} />;
}
