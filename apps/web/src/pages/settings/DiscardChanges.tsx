// The unsaved-changes guard of the redesigned settings (#598): closing a
// dialog whose form was edited asks first, so a stray Escape or a click on
// the Close button cannot lose what was typed (#598 acceptance).
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';

/**
 * Wraps a dialog's close: `requestClose` closes at once while the form is
 * untouched and opens a confirmation once it was edited. Render `dialog`
 * wherever the guarded dialog is rendered. `isDirty` is read when the close
 * is requested, so a form can mark itself dirty without re-rendering on
 * every keystroke — a re-render between a select's input and change events
 * would reset the controlled selection.
 */
export function useDiscardGuard(isDirty: () => boolean, close: () => void) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);

  function requestClose() {
    if (isDirty()) {
      setConfirming(true);
    } else {
      close();
    }
  }

  const dialog = confirming ? (
    <Dialog
      role="alertdialog"
      title={t('settings.discardChanges.title')}
      onClose={() => setConfirming(false)}
    >
      <p className="text-base text-ink-soft">{t('settings.discardChanges.body')}</p>
      <div className="flex flex-wrap justify-end gap-2.5">
        <Button onClick={() => setConfirming(false)}>
          {t('settings.discardChanges.keep')}
        </Button>
        <Button
          variant="destructive"
          onClick={() => {
            setConfirming(false);
            close();
          }}
        >
          {t('settings.discardChanges.discard')}
        </Button>
      </div>
    </Dialog>
  ) : null;

  return { requestClose, dialog };
}