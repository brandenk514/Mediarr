import { useTranslation } from 'react-i18next';

/** Names TMDB as the source, in the words its terms of use ask for. */
export function TmdbNotice() {
  const { t } = useTranslation();
  return <p className="max-w-[100ch] text-sm text-ink-muted">{t('discover.tmdb')}</p>;
}
