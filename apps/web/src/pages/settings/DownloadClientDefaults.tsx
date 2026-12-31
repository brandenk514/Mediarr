// The acquisition defaults that used to be embedded at the bottom of the
// download-clients section — restyled by #598 into their own section
// (docs/design/settings-infrastructure.webp): one hairline row per module
// with its default client and category.
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Button } from '../../components/Button';
import { SelectField, TextField } from '../../components/fields';
import type {
  DownloadAcquisitionDefaults,
  DownloadAcquisitionDefaultsRequest,
  RootFolderModule,
} from '@mediarr/shared';
import { SHOWN_MODULES } from '../../lib/media-types';
import { moduleLabel } from '../../lib/module-label';
import { downloadDefaultsErrorText } from './helpers';
import { ErrorMessage, SuccessMessage } from '../../components/Message';
import { SettingsRow, SettingsSection } from './SettingsSection';

export function DownloadClientDefaults() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['download-client-defaults'],
    queryFn: api.downloadClientDefaults,
    enabled: isAdmin,
  });
  // Shares the download-clients cache with DownloadClientsManager, so this
  // is free and only used to fill the client picker.
  const clients = useQuery({
    queryKey: ['download-clients'],
    queryFn: api.downloadClients,
    enabled: isAdmin,
  });
  const [draft, setDraft] = useState<DownloadAcquisitionDefaults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const saveMutation = useMutation({
    mutationFn: (body: DownloadAcquisitionDefaultsRequest) => api.setDownloadClientDefaults(body),
  });

  // null until the query lands (or an error shows) — the render gate below
  // keeps the form off undefined data.
  const current = draft ?? query.data ?? null;

  function setDefaultClient(moduleId: RootFolderModule, value: string | null) {
    if (current === null) return;
    setDraft({
      ...current,
      defaultClients: { ...current.defaultClients, [moduleId]: value },
    });
    setSaved(false);
  }

  function setCategory(moduleId: RootFolderModule, value: string) {
    if (current === null) return;
    setDraft({
      ...current,
      categories: { ...current.categories, [moduleId]: value },
    });
    setSaved(false);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (current === null) return;
    setError(null);
    // Only what the form shows: the server keeps what is left out, and nobody
    // could correct a value here that it refuses.
    const defaultClients: NonNullable<DownloadAcquisitionDefaultsRequest['defaultClients']> = {};
    const categories: NonNullable<DownloadAcquisitionDefaultsRequest['categories']> = {};
    for (const moduleId of SHOWN_MODULES) {
      // eslint-disable-next-line security/detect-object-injection -- fixed module record keyed by SHOWN_MODULES
      defaultClients[moduleId] = current.defaultClients[moduleId];
      // An empty category input restores the module-id default (null clears).
      // eslint-disable-next-line security/detect-object-injection -- fixed module record keyed by SHOWN_MODULES
      const category = current.categories[moduleId].trim();
      // eslint-disable-next-line security/detect-object-injection -- fixed module record keyed by SHOWN_MODULES
      categories[moduleId] = category === '' ? null : category;
    }
    saveMutation.mutate({ defaultClients, categories }, {
      onSuccess: () => {
        setDraft(null);
        setSaved(true);
        queryClient.invalidateQueries({ queryKey: ['download-client-defaults'] });
      },
      onError: (err) => setError(downloadDefaultsErrorText(err)),
    });
  }

  return (
    <SettingsSection
      title={t('settings.infrastructure.defaults.title')}
      description={t('settings.infrastructure.defaults.description')}
    >
      {!isAdmin ? (
        <p className="text-sm text-ink-muted">
          {t('settings.infrastructure.defaults.adminOnly')}
        </p>
      ) : current === null ? (
        query.isError ? (
          <ErrorMessage>{downloadDefaultsErrorText(query.error)}</ErrorMessage>
        ) : (
          <p className="text-sm text-ink-muted">{t('settings.infrastructure.defaults.loading')}</p>
        )
      ) : (
        <form onSubmit={handleSubmit}>
          <div>
            {SHOWN_MODULES.map((moduleId) => {
              // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by ROOT_FOLDER_MODULE options
              const clientValue = current.defaultClients[moduleId] ?? '';
              // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by ROOT_FOLDER_MODULE options
              const categoryValue = current.categories[moduleId];
              return (
                <SettingsRow
                  key={moduleId}
                  title={moduleLabel(t, moduleId)}
                >
                  <div className="mt-3 grid gap-4 sm:grid-cols-2">
                    <SelectField
                      label={t('settings.infrastructure.defaults.defaultClient')}
                      value={clientValue}
                      onChange={(event) =>
                        setDefaultClient(
                          moduleId,
                          event.target.value === '' ? null : event.target.value,
                        )
                      }
                    >
                      <option value="">{t('settings.infrastructure.defaults.noDefault')}</option>
                      {(clients.data ?? []).map((client) => (
                        <option key={client.id} value={client.id}>
                          {client.name}
                        </option>
                      ))}
                    </SelectField>
                    <TextField
                      label={t('settings.infrastructure.defaults.category')}
                      value={categoryValue}
                      onChange={(event) => setCategory(moduleId, event.target.value)}
                      placeholder={t('settings.infrastructure.defaults.categoryPlaceholder', {
                        module: moduleId,
                      })}
                      maxLength={100}
                    />
                  </div>
                </SettingsRow>
              );
            })}
          </div>

          {error && <ErrorMessage>{error}</ErrorMessage>}
          {saved && <SuccessMessage>{t('settings.infrastructure.defaults.saved')}</SuccessMessage>}

          <div className="pt-3">
            <Button type="submit" variant="accent" disabled={saveMutation.isPending}>
              {t('settings.infrastructure.defaults.save')}
            </Button>
          </div>
        </form>
      )}
    </SettingsSection>
  );
}