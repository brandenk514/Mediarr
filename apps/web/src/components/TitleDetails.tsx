import { useTranslation } from 'react-i18next';

/** What Mediarr knows about a title beyond its description, as labels with values. */
export function TitleDetails({
  rows,
}: {
  /** The ones without a value are left out. */
  rows: { label: string; value: string | null }[];
}) {
  const { t } = useTranslation();
  return (
    <section>
      <h3 className="mb-2 text-lg font-bold">{t('title.details.title')}</h3>
      <dl>
        {rows
          .filter(({ value }) => value !== null)
          .map(({ label, value }) => (
            <div key={label} className="flex flex-wrap gap-x-4 border-b border-line-strong py-2.5">
              <dt className="w-36 shrink-0 text-ink-muted">{label}</dt>
              <dd className="min-w-0 flex-[1_1_12rem] wrap-anywhere">{value}</dd>
            </div>
          ))}
      </dl>
    </section>
  );
}
