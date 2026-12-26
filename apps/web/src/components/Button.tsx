import type { ComponentProps } from 'react';

const VARIANTS = {
  /** The main action; at most one per view. */
  accent: 'bg-accent text-on-accent not-disabled:not-aria-disabled:hover:bg-accent-ink',
  /** Play, Resume, Listen and Read only. */
  play: 'bg-play text-on-play not-disabled:not-aria-disabled:hover:bg-ink-soft',
  neutral: 'bg-control text-ink not-disabled:not-aria-disabled:hover:bg-line-control/50',
  /** Deletes or removes something. */
  destructive:
    'bg-problem-surface text-problem not-disabled:not-aria-disabled:hover:bg-problem not-disabled:not-aria-disabled:hover:text-problem-surface',
};

export type ButtonVariant = keyof typeof VARIANTS;

/** The look of a button, for a link that has to look like one. */
export function buttonClass(variant: ButtonVariant = 'neutral'): string {
  return `inline-flex min-h-11 cursor-pointer items-center justify-center gap-2.5 rounded-md px-4 text-[15px] font-semibold motion-safe:transition-colors disabled:cursor-default disabled:opacity-40 aria-disabled:cursor-default aria-disabled:opacity-40 ${VARIANTS[variant]}`;
}

export function Button({
  variant,
  className = '',
  ...props
}: ComponentProps<'button'> & {
  variant?: ButtonVariant;
  /** Placement only, such as `self-start`; the look belongs to the variant. */
  className?: string;
}) {
  return <button type="button" {...props} className={`${buttonClass(variant)} ${className}`} />;
}

/** A round button with only an icon. `label` is its name for screen readers. */
export function IconButton({
  label,
  className = '',
  ...props
}: Omit<ComponentProps<'button'>, 'aria-label'> & { label: string }) {
  return (
    <button
      type="button"
      {...props}
      aria-label={label}
      className={`grid size-11 shrink-0 cursor-pointer place-items-center rounded-full text-ink hover:bg-control motion-safe:transition-colors disabled:cursor-default disabled:opacity-40 aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:bg-transparent ${className}`}
    />
  );
}
