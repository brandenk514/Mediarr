// Module visibility (issue #166) — the General tab's Modules section: one
// switch per module that hides it from the navigation, Home
// and its settings tab. Hiding is presentational (direct URLs, module APIs
// and background jobs keep working) and the setting is global — stored
// server-side and applied to every user, per the issue's decision.
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ModuleVisibilityRequest } from '@mediarr/shared';
import { api } from '../../lib/api';
import { Switch } from '../../components/Switch';
import { WEB_ONLY_MODULES } from './module-config';
import { moduleVisibilityErrorText } from './helpers';
import { ErrorMessage } from '../../components/Message';
import { SettingsRow, SettingsSection } from './SettingsSection';

// Mounted only for admins (GeneralTab gates it, #598): the section and its
// reads are an admin's.
export function ModuleVisibilityManager() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const modules = useQuery({ queryKey: ['modules'], queryFn: api.modules });
  const visibility = useQuery({
    queryKey: ['module-visibility'],
    queryFn: api.moduleVisibility,
  });
  const [error, setError] = useState<string | null>(null);
  const saveMutation = useMutation({
    // Wrapped so react-query's mutation context never reaches the api
    // client — the codebase's manager pattern.
    mutationFn: (body: ModuleVisibilityRequest) => api.setModuleVisibility(body),
    // Each PUT replaces the whole list, so quick toggles are sent in order.
    scope: { id: 'module-visibility' },
    // Here rather than on mutate(), whose callbacks only run for the latest
    // call: every stored list must reach the cache, even when a newer toggle
    // is already waiting.
    onSuccess: (saved) => {
      queryClient.setQueryData(['module-visibility'], saved);
      // The nav and the settings tabs all read this key — one invalidation
      // refreshes every surface. Home, the calendar and Discover come filtered from the
      // server; drop them, so a module that was just hidden doesn't flash by.
      queryClient.removeQueries({ queryKey: ['home'] });
      queryClient.removeQueries({ queryKey: ['calendar'] });
      queryClient.removeQueries({ queryKey: ['discover'] });
      void queryClient.invalidateQueries({ queryKey: ['module-visibility'] });
    },
  });

  const hidden = visibility.data?.hidden ?? [];
  // The list being saved, so a second quick toggle builds on the first. Null
  // when no save is pending: the query cache is the source of truth then.
  const pendingHiddenRef = useRef<string[] | null>(null);
  const currentHidden = pendingHiddenRef.current ?? hidden;
  // The registry says which modules exist; any web-only stubs (none since
  // #213 removed the games stub) join the list so the setting can hide
  // them too — an id the registry already knows never appears twice.
  const registryRows = (modules.data ?? []).map((mod) => ({ id: mod.id, name: mod.name }));
  const registryIds = new Set(registryRows.map((row) => row.id));
  const rows = [...registryRows, ...WEB_ONLY_MODULES.filter((mod) => !registryIds.has(mod.id))];

  function handleToggle(moduleId: string) {
    setError(null);
    const base = pendingHiddenRef.current ?? hidden;
    const next = base.includes(moduleId)
      ? base.filter((id) => id !== moduleId)
      : [...base, moduleId];
    pendingHiddenRef.current = next;
    saveMutation.mutate(
      { hidden: next },
      {
        onError: (err) => setError(moduleVisibilityErrorText(err)),
        // Only the latest toggle's callbacks run, so nothing is pending now.
        onSettled: () => {
          pendingHiddenRef.current = null;
        },
      },
    );
  }

  return (
    <SettingsSection
      title={t('settings.general.modules.title')}
      description={t('settings.general.modules.description')}
    >
      {visibility.isError || modules.isError ? (
        <ErrorMessage>
          {moduleVisibilityErrorText(visibility.error ?? modules.error)}
        </ErrorMessage>
      ) : (
        <div>
          {visibility.isLoading || modules.isLoading ? (
            <p className="text-sm text-ink-muted">
              {t('settings.general.modules.loading')}
            </p>
          ) : null}
          {rows.map((row) => {
            const visible = !currentHidden.includes(row.id);
            return (
              <SettingsRow
                key={row.id}
                title={row.name}
                actions={
                  <Switch
                    label={t('settings.general.modules.visibleSwitch', { module: row.name })}
                    hideLabel
                    checked={visible}
                    disabled={visibility.isLoading || modules.isLoading || saveMutation.isPending}
                    onChange={() => handleToggle(row.id)}
                  />
                }
              />
            );
          })}
        </div>
      )}
      {error && <ErrorMessage>{error}</ErrorMessage>}
    </SettingsSection>
  );
}