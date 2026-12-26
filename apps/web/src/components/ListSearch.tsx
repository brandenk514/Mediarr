import { useEffect, useRef, useState } from 'react';
import { SearchField } from './fields';
import { SEARCH_MAX_LENGTH, useSearchParam } from '../lib/list-params';

const TYPING_PAUSE_MS = 300;

/** Search box for the lists on a page; the text goes to the URL once typing pauses. */
export function ListSearch({ label }: { label: string }) {
  const [q, setQ] = useSearchParam();
  const [text, setText] = useState(q);
  const lastSent = useRef(q);

  // Back, Forward and links change the search from outside. Our own update
  // arriving late must not undo what was typed since.
  useEffect(() => {
    if (q === lastSent.current) return;
    lastSent.current = q;
    setText(q);
  }, [q]);

  function send(value: string) {
    if (value === lastSent.current) return;
    lastSent.current = value;
    setQ(value);
  }

  useEffect(() => {
    const timer = setTimeout(() => send(text.trim()), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
    // Only typing restarts the pause.
  }, [text]);

  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        send(text.trim());
      }}
    >
      <SearchField
        label={label}
        placeholder={`${label}…`}
        value={text}
        maxLength={SEARCH_MAX_LENGTH}
        onChange={(event) => setText(event.target.value)}
        className="sm:max-w-sm"
      />
    </form>
  );
}
