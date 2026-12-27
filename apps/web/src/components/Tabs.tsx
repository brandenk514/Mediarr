import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

interface Tab<T extends string> {
  id: T;
  label: string;
  content: ReactNode;
  /** Once opened, it stays in the page out of sight, so that nothing typed or found is lost. */
  keepsState?: boolean;
}

/** Tabs with the content of the chosen one. The arrow keys, Home and End move between them. */
export function Tabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
}: {
  /** What the tabs belong to, for screen readers. */
  label: string;
  tabs: readonly Tab<T>[];
  value: T;
  onChange: (tab: T) => void;
}) {
  const id = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const current = tabs.findIndex((tab) => tab.id === value);
  const [kept, setKept] = useState<readonly T[]>([]);
  if (tabs[current]?.keepsState && !kept.includes(value)) setKept([...kept, value]);

  function onKeyDown(event: KeyboardEvent) {
    // With a modifier it is a browser shortcut: Alt+Left goes back.
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const next = {
      ArrowRight: (current + 1) % tabs.length,
      ArrowLeft: (current - 1 + tabs.length) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    const tab = next === undefined ? undefined : tabs[next];
    if (next === undefined || !tab) return;
    event.preventDefault();
    onChange(tab.id);
    listRef.current?.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus();
  }

  return (
    <div>
      <div
        ref={listRef}
        role="tablist"
        aria-label={label}
        onKeyDown={onKeyDown}
        className="flex flex-wrap gap-x-6.5 border-b border-line-strong"
      >
        {tabs.map((tab) => {
          const selected = tab.id === value;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`${id}-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={selected ? `${id}-panel-${tab.id}` : undefined}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(tab.id)}
              className={`-mb-px min-h-12 cursor-pointer border-b-3 text-[17px] font-bold ${
                selected
                  ? 'border-ink text-ink'
                  : 'border-transparent text-ink-muted hover:text-ink'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      {tabs
        .filter((tab) => tab.id === value || kept.includes(tab.id))
        .map((tab) => (
          <div
            key={tab.id}
            role="tabpanel"
            id={`${id}-panel-${tab.id}`}
            aria-labelledby={`${id}-tab-${tab.id}`}
            hidden={tab.id !== value}
            className="pt-6"
          >
            {tab.content}
          </div>
        ))}
    </div>
  );
}
