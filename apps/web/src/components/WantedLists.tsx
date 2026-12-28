import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import type { ListQuery } from '@mediarr/shared';
import { ROWS_PAGE_SIZE, usePagedList } from '../lib/paged-list';
import { ListSearch } from './ListSearch';
import { WantedList, WantedRow } from './WantedList';

interface Wanted<T> {
  queryKey: readonly string[];
  load: (query: ListQuery) => Promise<{ rows: T[]; total: number }>;
  error: string;
  row: (row: T) => ComponentProps<typeof WantedRow>;
}

/**
 * The Wanted view of music and books (#594): what has no file, and what could
 * be better, under one search.
 */
export function WantedLists<Missing extends { id: string }, Upgrade extends { id: string }>({
  missing,
  upgrades,
}: {
  /** `empty` says what it means that nothing is missing: the rule differs per module. */
  missing: Wanted<Missing> & { empty: string };
  upgrades: Wanted<Upgrade>;
}) {
  const { t } = useTranslation();
  const missingList = usePagedList({
    queryKey: missing.queryKey,
    load: missing.load,
    pageSize: ROWS_PAGE_SIZE,
  });
  const upgradeList = usePagedList({
    queryKey: upgrades.queryKey,
    load: upgrades.load,
    pageSize: ROWS_PAGE_SIZE,
    pageParam: 'upgradePage',
  });
  return (
    <>
      <ListSearch label={t('wanted.search')} />
      <div className="space-y-12">
        <WantedList
          title={
            missingList.total
              ? t('wanted.missingCount', { total: missingList.total })
              : t('wanted.missing')
          }
          list={missingList}
          pagerLabel={t('wanted.missingPages')}
          error={missing.error}
          loading={t('wanted.loading')}
          empty={missing.empty}
        >
          {(row) => <WantedRow key={row.id} {...missing.row(row)} />}
        </WantedList>
        <WantedList
          title={
            upgradeList.total
              ? t('wanted.upgradesCount', { total: upgradeList.total })
              : t('wanted.upgrades')
          }
          list={upgradeList}
          pagerLabel={t('wanted.upgradesPages')}
          error={upgrades.error}
          loading={t('wanted.loading')}
          empty={t('wanted.nothingToUpgrade')}
        >
          {(row) => <WantedRow key={row.id} {...upgrades.row(row)} />}
        </WantedList>
      </div>
    </>
  );
}
