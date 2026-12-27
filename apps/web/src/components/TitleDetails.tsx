import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { TitleSection } from './TitleSection';

/** What Mediarr knows about a title beyond its description, as labels with values. */
export function TitleDetails({
  rows,
}: {
  /** The ones without a value are left out. */
  rows: { label: string; value: string | null; action?: ReactNode }[];
}) {
  const { t } = useTranslation();
  return (
    <TitleSection title={t('title.details.title')}>
      <dl>
        {rows
          .filter(({ value }) => value !== null)
          .map(({ label, value, action }) => (
            <div
              key={label}
              className="flex flex-wrap items-center gap-x-4 border-b border-line-strong py-2.5"
            >
              <dt className="w-36 shrink-0 text-ink-muted">{label}</dt>
              <dd className="flex min-w-0 flex-[1_1_12rem] flex-wrap items-center justify-between gap-x-4 gap-y-2 wrap-anywhere">
                <span className="min-w-0">{value}</span>
                {action}
              </dd>
            </div>
          ))}
      </dl>
    </TitleSection>
  );
}
