// On every settings page while an older library waits for an admin: to be
// matched to the media folders, or to have its searches started (#648).
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { buttonClass } from '../../components/Button';
import { useLibraryMatch } from '../../lib/library-match';

const INFRASTRUCTURE = '/settings/infrastructure';

export function LibraryMatchNotice() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { data } = useLibraryMatch();
  // Infrastructure has the matching itself at the top.
  if (data === undefined || pathname.startsWith(INFRASTRUCTURE)) return null;
  if (data.step === 'done') return null;
  const isWaiting = data.step === 'match';
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-accent-surface px-5 py-4">
      <p className="min-w-0 flex-1 basis-64 text-[15px]">
        {isWaiting
          ? t('settings.infrastructure.match.notice.waiting')
          : t('settings.infrastructure.match.notice.paused')}
      </p>
      <Link to={INFRASTRUCTURE} className={buttonClass()}>
        {isWaiting
          ? t('settings.infrastructure.match.notice.match')
          : t('settings.infrastructure.match.notice.review')}
      </Link>
    </div>
  );
}
