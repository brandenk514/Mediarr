import { useTranslation } from 'react-i18next';
import { Button } from './Button';

/** Previous and Next with the page number between them. */
export function Pager({
  label,
  page,
  pages,
  onChange,
}: {
  /** Tells it apart from another pager on the same view: "Missing pages". */
  label: string;
  page: number;
  pages: number;
  onChange: (page: number) => void;
}) {
  const { t } = useTranslation();
  function goTo(next: number) {
    if (next >= 1 && next <= pages) onChange(next);
  }
  // aria-disabled, not disabled: reaching the last page must not drop the
  // keyboard focus from the button that led there.
  return (
    <nav aria-label={label} className="flex flex-wrap items-center gap-3.5">
      <Button aria-disabled={page <= 1} onClick={() => goTo(page - 1)}>
        {t('list.previous')}
      </Button>
      <span role="status" className="text-base text-ink-soft">
        {t('list.page', { page, pages })}
      </span>
      <Button aria-disabled={page >= pages} onClick={() => goTo(page + 1)}>
        {t('list.next')}
      </Button>
    </nav>
  );
}
