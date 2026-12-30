import type { ComponentProps } from 'react';

const VARIANTS = {
  /** The main action; at most one per view. */
  accent: 'bg-accent text-on-accent not-disabled:not-aria-disabled:hover:bg-accent-ink',
  /** Play, Resume, Listen and Read only. */
  play: 'bg-play text-on-play not-disabled:not-aria-disabled:hover:bg-ink-soft',
  neutral: 'bg-control text-ink not-disabled:not-aria-disabled:hover:bg-line-control/50',
  /** Request, below each of many titles. */
  soft: 'bg-accent-surface text-accent-ink not-disabled:not-aria-disabled:hover:bg-control',
  /** Deletes or removes something. */
  destructive:
    'bg-problem-surface text-problem not-disabled:not-aria-disabled:hover:bg-problem not-disabled:not-aria-disabled:hover:text-problem-surface',
};

export type ButtonVariant = keyof typeof VARIANTS;

const SIZES = {
  normal: 'min-h-11 px-4 text-[15px] font-semibold',
  /** The one action of a page that has little else on it. */
  large: 'min-h-13 px-6.5 text-lg font-bold',
};

export type ButtonSize = keyof typeof SIZES;

/** The look of a button, for a link that has to look like one. */
export function buttonClass(
  variant: ButtonVariant = 'neutral',
  size: ButtonSize = 'normal',
): string {
  return `inline-flex cursor-pointer items-center justify-center gap-2.5 rounded-md ${SIZES[size]} motion-safe:transition-colors disabled:cursor-default disabled:opacity-40 aria-disabled:cursor-default aria-disabled:opacity-40 ${VARIANTS[variant]}`;
}

export function Button({
  variant,
  size,
  className = '',
  ...props
}: ComponentProps<'button'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Placement only, such as `self-start`; the look belongs to the variant. */
  className?: string;
}) {
  return <button type="button" {...props} className={`${buttonClass(variant, size)} ${className}`} />;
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
