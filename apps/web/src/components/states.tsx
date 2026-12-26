import type { ReactNode } from 'react';
import { Button } from './Button';
import { WarningIcon } from './icons';

/** What a page or a list shows in place of its content. */

export function LoadingState({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-3 py-2 text-base text-ink-soft">
      {/* Standing still it would look broken, so without motion only the words stay. */}
      <span
        aria-hidden="true"
        className="size-5 shrink-0 animate-spin rounded-full border-2 border-line-control border-t-accent motion-reduce:hidden"
      />
      {children}
    </p>
  );
}

export function EmptyState({
  children,
  action,
}: {
  children: ReactNode;
  /** A way on, such as a button that adds the first item. */
  action?: ReactNode;
}) {
  return (
    <div className="space-y-4 py-2">
      <p role="status" className="max-w-[64ch] text-[17px] text-ink-soft">
        {children}
      </p>
      {action}
    </div>
  );
}

export function ErrorState({
  children,
  onRetry,
  isRetrying = false,
}: {
  children: ReactNode;
  /** Shows a Try again button; leave it out when trying again can't help. */
  onRetry?: () => void;
  /** The button says so and ignores clicks until the outcome is known. */
  isRetrying?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-lg bg-problem-surface px-4.5 py-4">
      <div className="flex min-w-0 flex-[1_1_220px] items-center gap-3 text-problem">
        <WarningIcon />
        <p role="alert" className="min-w-0 text-base text-ink">
          {children}
        </p>
      </div>
      {onRetry && (
        // aria-disabled, not disabled: trying again must not drop the
        // keyboard focus from the button.
        <Button aria-disabled={isRetrying} onClick={isRetrying ? undefined : onRetry}>
          {isRetrying ? 'Trying again…' : 'Try again'}
        </Button>
      )}
    </div>
  );
}
