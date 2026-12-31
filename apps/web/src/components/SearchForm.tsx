import { useTranslation } from 'react-i18next';
import { Button } from './Button';
import { SearchField } from './fields';

/** A search that starts with Enter or its button, because it asks other servers. */
export function SearchForm({
  label,
  buttonLabel = label,
  query,
  onChange,
  onSearch,
  isBlocked,
}: {
  /** Names the field and the button: a tab can hold several searches. */
  label: string;
  /** For a label that says what to type, which is no name for the button. */
  buttonLabel?: string;
  query: string;
  onChange: (query: string) => void;
  /** Never called with an empty query. */
  onSearch: (query: string) => void;
  /** While it is searching, or while a new search would get in the way. */
  isBlocked: boolean;
}) {
  const { t } = useTranslation();
  const trimmed = query.trim();
  const blocked = trimmed === '' || isBlocked;
  return (
    <form
      className="flex gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!blocked) onSearch(trimmed);
      }}
    >
      <SearchField
        label={label}
        value={query}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1"
      />
      {/* aria-disabled, not disabled: searching must not drop the keyboard focus. */}
      <Button type="submit" aria-label={buttonLabel} aria-disabled={blocked}>
        {t('manage.search')}
      </Button>
    </form>
  );
}
