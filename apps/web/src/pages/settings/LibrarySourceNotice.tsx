// On every settings page: Plex and Jellyfin support ends, or the switch to the
// media folders waits for an admin (#646).
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { buttonClass } from '../../components/Button';
import { useLibrarySource } from '../../lib/library-source';

const INFRASTRUCTURE = '/settings/infrastructure';

export function LibrarySourceNotice() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { data } = useLibrarySource();
  // Infrastructure has the switch itself at the top.
  if (data === undefined || pathname.startsWith(INFRASTRUCTURE)) return null;
  const isOld = data.source === 'media_server';
  if (!isOld && !data.searchesPaused) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-accent-surface px-5 py-4">
      <p className="min-w-0 flex-1 basis-64 text-[15px]">
        {isOld
          ? t('settings.infrastructure.switch.notice.ends')
          : t('settings.infrastructure.switch.notice.paused')}
      </p>
      <Link to={INFRASTRUCTURE} className={buttonClass()}>
        {isOld
          ? t('settings.infrastructure.switch.notice.check')
          : t('settings.infrastructure.switch.notice.review')}
      </Link>
    </div>
  );
}
