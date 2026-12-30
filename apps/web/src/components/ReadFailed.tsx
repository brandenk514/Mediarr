import { useTranslation } from 'react-i18next';
import { useCloseWatch } from '../lib/watch';
import { Button } from './Button';
import { Dialog } from './Dialog';

/**
 * In place of the reader (#440) when its code does not arrive, such as after an
 * update of Mediarr. The page below and the music stay as they are.
 */
export function ReadFailed() {
  const { t } = useTranslation();
  const close = useCloseWatch();
  return (
    <Dialog title={t('read.failed.title')} onClose={close}>
      <p role="alert">{t('read.failed.reader')}</p>
      <div className="flex flex-wrap gap-3">
        <Button variant="accent" onClick={() => window.location.reload()}>
          {t('read.failed.reload')}
        </Button>
        <Button onClick={close}>{t('read.back')}</Button>
      </div>
    </Dialog>
  );
}
