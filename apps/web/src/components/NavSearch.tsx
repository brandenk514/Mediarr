import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { IconButton } from './Button';
import { CloseIcon, SearchIcon } from './icons';

/**
 * The search in the top navigation: a magnifying glass that opens into a
 * field. It stays open while there is search text, wherever that came from,
 * and closes when it is left empty.
 */
export function NavSearch({
  value,
  onChange,
  onSubmit,
  maxLength,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Enter in the field, unless it is blank. */
  onSubmit?: () => void;
  maxLength?: number;
}) {
  const [active, setActive] = useState(false);
  const open = active || value !== '';
  const fieldId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  function openField() {
    // Phones only bring up the keyboard for a focus() within the tap itself,
    // so the field has to exist before this handler returns.
    flushSync(() => setActive(true));
    inputRef.current?.focus();
  }

  function closeField() {
    onChange('');
    setActive(false);
    toggleRef.current?.focus();
  }

  return (
    <div
      role="search"
      data-open={open || undefined}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setActive(false);
      }}
      onKeyDown={(event) => {
        // While composing text, both keys belong to the composition.
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter' && event.target === inputRef.current && value.trim() !== '') {
          onSubmit?.();
        }
        if (event.key !== 'Escape' || !open) return;
        event.preventDefault();
        closeField();
      }}
      className={`flex h-11 min-w-0 items-center rounded-full motion-safe:transition-[flex-basis] motion-safe:duration-200 ${
        open
          ? 'flex-[0_1_18.75rem] bg-raised has-[input:focus-visible]:outline-3 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-ink max-md:grow'
          : 'flex-[0_0_2.75rem]'
      }`}
    >
      <IconButton
        ref={toggleRef}
        label="Search"
        aria-expanded={open}
        aria-controls={open ? fieldId : undefined}
        // Keeps the focus in the field: losing it would close the field
        // before the click, which would then open it again.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (!open) openField();
          else if (value === '') closeField();
          else inputRef.current?.focus();
        }}
      >
        <SearchIcon />
      </IconButton>
      {open && (
        <input
          ref={inputRef}
          id={fieldId}
          type="text"
          enterKeyHint="search"
          autoComplete="off"
          aria-label="Search your library"
          placeholder="Search your library"
          maxLength={maxLength}
          value={value}
          onFocus={() => setActive(true)}
          onChange={(event) => onChange(event.target.value)}
          className="h-full w-0 min-w-0 flex-1 bg-transparent pr-3 text-base text-ink outline-none placeholder:text-ink-muted"
        />
      )}
      {value !== '' && (
        <IconButton
          label="Clear search"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onChange('');
            openField();
          }}
        >
          <CloseIcon />
        </IconButton>
      )}
    </div>
  );
}
