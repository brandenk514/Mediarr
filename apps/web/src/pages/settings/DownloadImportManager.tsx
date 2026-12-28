// Download-import settings (issue #32; UI in #33) — the Infrastructure
// tab's download-import section, redesigned by #598: placement mode and
// file permissions as one inline form (docs/design/settings-infrastructure
// .webp). The report surface (recent import outcomes) stays empty until the
// grab slices (#29/#145/#161/#176) exist, so it lands with them, not here.
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Button } from '../../components/Button';
import { SelectField, TextField } from '../../components/fields';
import {
  DOWNLOAD_IMPORT_FILE_MODE_PATTERN,
  type DownloadImportMode,
} from '@mediarr/shared';
import { downloadImportSettingsErrorText } from './helpers';
import { ErrorMessage, SuccessMessage } from '../../components/Message';
import { SettingsSection } from './SettingsSection';

export function DownloadImportManager() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['download-import-settings'],
    queryFn: api.downloadImportSettings,
    enabled: isAdmin,
  });
  const [draft, setDraft] = useState<{ mode: DownloadImportMode; fileMode: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const saveMutation = useMutation({
    mutationFn: (body: { mode: DownloadImportMode; fileMode: string | null }) =>
      api.setDownloadImportSettings(body),
  });

  const settings = query.data;
  const current = draft ?? {
    mode: settings?.mode ?? ('hardlink' as DownloadImportMode),
    fileMode: settings?.fileMode ?? '',
  };

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const fileMode = current.fileMode.trim();
    if (fileMode !== '' && !DOWNLOAD_IMPORT_FILE_MODE_PATTERN.test(fileMode)) {
      setError(t('settings.infrastructure.downloadImport.errFileMode'));
      return;
    }
    saveMutation.mutate(
      { mode: current.mode, fileMode: fileMode === '' ? null : fileMode },
      {
        onSuccess: () => {
          setDraft(null);
          setSaved(true);
          queryClient.invalidateQueries({ queryKey: ['download-import-settings'] });
        },
        onError: (err) => setError(downloadImportSettingsErrorText(err)),
      },
    );
  }

  return (
    <SettingsSection
      title={t('settings.infrastructure.downloadImport.title')}
      description={t('settings.infrastructure.downloadImport.description')}
    >
      {!isAdmin ? (
        <p className="text-sm text-ink-muted">
          {t('settings.infrastructure.downloadImport.adminOnly')}
        </p>
      ) : query.isError ? (
        <ErrorMessage>{downloadImportSettingsErrorText(query.error)}</ErrorMessage>
      ) : (
        <form onSubmit={handleSubmit} className="max-w-[75ch] space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              label={t('settings.infrastructure.downloadImport.modeLabel')}
              value={current.mode}
              onChange={(event) => {
                setDraft({ ...current, mode: event.target.value as DownloadImportMode });
                setSaved(false);
              }}
              hint={t('settings.infrastructure.downloadImport.modeNote')}
            >
              <option value="hardlink">
                {t('settings.infrastructure.downloadImport.modeHardlink')}
              </option>
              <option value="move">
                {t('settings.infrastructure.downloadImport.modeMove')}
              </option>
            </SelectField>
            <TextField
              label={t('settings.infrastructure.downloadImport.fileModeLabel')}
              value={current.fileMode}
              onChange={(event) => {
                setDraft({ ...current, fileMode: event.target.value });
                setSaved(false);
              }}
              placeholder={t('settings.infrastructure.downloadImport.fileModePlaceholder')}
              maxLength={4}
              hint={t('settings.infrastructure.downloadImport.fileModeNote')}
            />
          </div>

          {error && <ErrorMessage>{error}</ErrorMessage>}
          {saved && (
            <SuccessMessage>{t('settings.infrastructure.downloadImport.saved')}</SuccessMessage>
          )}

          <div>
            <Button type="submit" variant="accent" disabled={saveMutation.isPending || query.isLoading}>
              {t('settings.infrastructure.downloadImport.save')}
            </Button>
          </div>
        </form>
      )}
    </SettingsSection>
  );
}