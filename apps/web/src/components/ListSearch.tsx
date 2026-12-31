import { useEffect, useRef, useState } from 'react';
import { SearchField } from './fields';
import { SEARCH_MAX_LENGTH, TYPING_PAUSE_MS, useSearchParam } from '../lib/list-params';
import { useIsCovered } from '../lib/pop-up';

/** Search box for the lists on a page; the text goes to the URL once typing pauses. */
export function ListSearch({ label }: { label: string }) {
  const [q, setQ] = useSearchParam();
  const isCovered = useIsCovered();
  const [text, setText] = useState(q);
  const lastSent = useRef(q);
  // The pause outlasts renders, and the rest of the address can change
  // meanwhile. An older `setQ` would bring back what it was.
  const latestSetQ = useRef(setQ);
  useEffect(() => {
    latestSetQ.current = setQ;
  });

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
    latestSetQ.current(value);
  }

  useEffect(() => {
    // A pop-up opened within the pause; the search goes on once it closes.
    if (isCovered) return;
    const timer = setTimeout(() => send(text.trim()), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
    // Only typing restarts the pause, and a pop-up that closes.
  }, [text, isCovered]);

  return (
    <form
      role="search"
      aria-label={label}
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
