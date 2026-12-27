import { useId, type ComponentProps, type ReactNode } from 'react';
import { DownIcon, SearchIcon } from './icons';

const EDGE = 'rounded-md border border-line-control bg-field text-base text-ink';
const CONTROL = `${EDGE} w-full min-w-0 placeholder:text-ink-muted disabled:opacity-50 aria-invalid:border-problem`;

interface FieldProps {
  label: string;
  /** Says what to fill in; always visible. */
  hint?: string;
  /** What is wrong with the value; marks the field as invalid. */
  error?: string;
}

/** The label above a control, and its hint and error below it. */
function Field({
  label,
  hint,
  error,
  children,
}: FieldProps & {
  children: (props: {
    id: string;
    'aria-describedby': string | undefined;
    'aria-invalid': true | undefined;
  }) => ReactNode;
}) {
  const id = useId();
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ');
  return (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={id} className="block text-[15px] font-medium text-ink-soft">
        {label}
      </label>
      {children({
        id,
        'aria-describedby': describedBy || undefined,
        'aria-invalid': error ? true : undefined,
      })}
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-ink-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-problem">
          {error}
        </p>
      )}
    </div>
  );
}

type FieldControl<Tag extends 'input' | 'select'> = FieldProps &
  Omit<
    ComponentProps<Tag>,
    'id' | 'className' | 'aria-label' | 'aria-describedby' | 'aria-invalid'
  >;

export function TextField({
  label,
  hint,
  error,
  size = 'normal',
  ...props
}: Omit<FieldControl<'input'>, 'size'> & {
  /** `large` goes with a large button. */
  size?: 'normal' | 'large';
}) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(field) => (
        <input
          type="text"
          {...props}
          {...field}
          className={`${CONTROL} ${size === 'large' ? 'min-h-13' : 'min-h-11'} px-3.5`}
        />
      )}
    </Field>
  );
}

function SelectBox({ className, ...props }: ComponentProps<'select'>) {
  return (
    <span className="relative block">
      <select {...props} className={`cursor-pointer appearance-none text-ellipsis ${className}`} />
      <span className="pointer-events-none absolute inset-y-0 right-3.5 grid place-items-center">
        <DownIcon />
      </span>
    </span>
  );
}

/** A select in a form: as wide as the text fields, and aligned like them. */
export function SelectField({ label, hint, error, ...props }: FieldControl<'select'>) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(field) => <SelectBox {...props} {...field} className={`${CONTROL} min-h-11 pr-10 pl-3.5`} />}
    </Field>
  );
}

/** A select among other controls: as wide as its options, with centered text. */
export function CompactSelect({
  label,
  showLabel = false,
  ...props
}: Omit<ComponentProps<'select'>, 'className' | 'aria-label'> & {
  label: string;
  /** Shows the label in front of the select, or above it. */
  showLabel?: boolean | 'above';
}) {
  return (
    <label
      className={`relative inline-flex max-w-full text-[15px] text-ink-soft ${
        showLabel === 'above' ? 'flex-col items-start gap-1.5' : 'items-center gap-2.5'
      }`}
    >
      <span className={showLabel ? undefined : 'sr-only'}>{label}</span>
      <SelectBox
        {...props}
        className={`${EDGE} min-h-11 max-w-full px-9 text-center [text-align-last:center] disabled:opacity-50`}
      />
    </label>
  );
}

export function SearchField({
  label,
  className = '',
  ...props
}: Omit<ComponentProps<'input'>, 'type' | 'aria-label'> & {
  label: string;
  /** Width and placement only. */
  className?: string;
}) {
  return (
    <span className={`relative block ${className}`}>
      <span className="pointer-events-none absolute inset-y-0 left-3.5 grid place-items-center text-ink-soft">
        <SearchIcon />
      </span>
      <input
        placeholder={label}
        {...props}
        type="search"
        aria-label={label}
        className={`${CONTROL} min-h-11 pr-3 pl-11`}
      />
    </span>
  );
}
