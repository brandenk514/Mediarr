// Shared naming-format manager (issue #206) — one parameterized component
// replacing the four near-copies (episode #111/#112, movie #38, music #42,
// books #46), redesigned by #598 (docs/design/settings-tv.webp): the format
// field, its token chips, the live preview and the save/reset buttons in one
// section. The debounce, format-override and dirty-state mechanics are
// identical across modules (#112); only the vocabulary, the API surface and
// the preview-entity resolution differ, and those live in module-config.ts.
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/Button';
import { TextField } from '../../components/fields';
import type { NamingConfig, NamingPreview } from './module-config';
import { ErrorMessage, SuccessMessage } from '../../components/Message';
import { SettingsSection } from './SettingsSection';

/** Naming-preview debounce (ms) — renders the in-progress format live (#112). */
const NAMING_PREVIEW_DEBOUNCE_MS = 300;

export function NamingManager<TLibrary>({
  config,
  title,
}: {
  config: NamingConfig<TLibrary>;
  /** The section heading — module wording lives with the tab's locale keys. */
  title: string;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const naming = useQuery({ queryKey: config.queryKey, queryFn: config.load });
  // The preview needs a tracked entity to render against; the module page's
  // library/missing query is the smallest stable source and shares its
  // cache, so this read is free.
  const library = useQuery({
    queryKey: config.previewSource.libraryQueryKey,
    queryFn: config.previewSource.loadLibrary,
  });
  const firstEntityId =
    library.data !== undefined ? config.previewSource.firstEntityId(library.data) : null;
  // Music/books walk a detail chain (artist→album→track, author→
  // edition) because their grids only carry the top level; TV/movies
  // preview the first library item directly.
  const resolve = config.previewSource.resolveEntity;
  const tracked = useQuery({
    queryKey: resolve !== undefined ? resolve.queryKey(firstEntityId) : ['naming-preview-entity'],
    queryFn: async () =>
      resolve !== undefined && firstEntityId !== null ? resolve.load(firstEntityId) : null,
    enabled: resolve !== undefined && firstEntityId !== null,
  });
  const previewEntityId = resolve !== undefined ? (tracked.data ?? null) : firstEntityId;
  const previewLoading =
    resolve !== undefined ? library.isLoading || tracked.isPending : library.isLoading;
  const [editedFormat, setEditedFormat] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState<NamingPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const storedFormat = naming.data?.format ?? '';
  // null until the first edit: the editor shows the stored (or default)
  // format and diverges only when the user types.
  const effectiveFormat = editedFormat ?? storedFormat;
  const parsed = config.parseFormat(effectiveFormat);
  const previewFormat = parsed.ok ? parsed.format : null;

  const saveMutation = useMutation({ mutationFn: config.save });

  // Live preview: a debounced server-side render of the in-progress format
  // through the format override, so the client never re-implements the
  // renderer. Invalid formats skip the call — the inline validation below
  // already explains why.
  useEffect(() => {
    if (previewEntityId === null || previewFormat === null) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      config.preview(previewEntityId, previewFormat).then(
        (result) => {
          if (active) {
            setPreview(result);
            setPreviewError(null);
          }
        },
        (err: unknown) => {
          if (active) {
            setPreview(null);
            setPreviewError(config.errorText(err));
          }
        },
      );
    }, NAMING_PREVIEW_DEBOUNCE_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [previewEntityId, previewFormat, config]);

  function updateFormat(next: string) {
    setEditedFormat(next);
    setSaved(false);
  }

  function handleSave() {
    if (!parsed.ok) {
      return;
    }
    setError(null);
    setSaved(false);
    saveMutation.mutate(parsed.format, {
      onSuccess: () => {
        setSaved(true);
        queryClient.invalidateQueries({ queryKey: config.queryKey });
      },
      onError: (err) => setError(config.errorText(err)),
    });
  }

  const dirty = parsed.ok && parsed.format !== storedFormat;

  return (
    <SettingsSection title={title} description={config.description}>
      {naming.isError && (
        <ErrorMessage>{config.errorText(naming.error)}</ErrorMessage>
      )}

      <div className="max-w-[75ch] space-y-3">
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="min-w-0 flex-1 basis-64">
            <TextField
              label={t('settings.tabs.naming.format')}
              value={effectiveFormat}
              onChange={(event) => updateFormat(event.target.value)}
              maxLength={config.maxLength}
              spellCheck={false}
            />
          </div>
          <Button
            variant="accent"
            disabled={!dirty || saveMutation.isPending}
            onClick={handleSave}
          >
            {t('settings.tabs.naming.saveFormat')}
          </Button>
          <Button onClick={() => updateFormat(config.defaultFormat)}>
            {t('settings.tabs.naming.resetToDefault')}
          </Button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {config.placeholders.map((token) => (
            <button
              key={token}
              type="button"
              className="rounded-full bg-raised px-2.5 py-1 font-mono text-xs text-ink-soft motion-safe:transition-colors hover:bg-line-control/50"
              onClick={() => updateFormat(`${effectiveFormat}${token}`)}
            >
              {token}
            </button>
          ))}
        </div>

        {editedFormat !== null && !parsed.ok && (
          <p className="text-sm text-problem">
            {config.formatIssueText(parsed) ?? t('settings.tabs.naming.invalidFormat')}
          </p>
        )}

        <div className="rounded-lg border border-line bg-surface px-4 py-3">
          {previewEntityId === null ? (
            <p className="text-sm text-ink-muted">
              {previewLoading
                ? config.previewSource.loadingText
                : config.previewSource.emptyText}
            </p>
          ) : preview !== null ? (
            <div className="space-y-1">
              <p className="break-all text-sm text-ink">
                <span className="font-semibold">
                  {t('settings.tabs.naming.previewLabel')}
                </span>{' '}
                <span className="font-mono">{preview.path ?? preview.fileName}</span>
              </p>
              {preview.path === null && (
                <p className="text-xs text-ink-muted">{config.previewSource.noFolderText}</p>
              )}
            </div>
          ) : previewError !== null ? (
            <ErrorMessage>{previewError}</ErrorMessage>
          ) : (
            <p className="text-sm text-ink-muted">{t('settings.tabs.naming.rendering')}</p>
          )}
        </div>
      </div>

      {error && <ErrorMessage>{error}</ErrorMessage>}
      {saved && (
        <SuccessMessage>{t('settings.tabs.naming.saved')}</SuccessMessage>
      )}
    </SettingsSection>
  );
}