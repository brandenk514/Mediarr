// FlareSolverr solver settings (M17 slice E, #245) — restyled by #598 into
// one row inside the Indexers section: the optional challenge-solver that
// lets Cloudflare-protected indexers route their requests through a solver
// container. Blank URL = disabled; every request then stays direct.
import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { TextField } from '../../components/fields';
import { ErrorMessage } from '../../components/Message';
import { solverSettingsErrorText } from './helpers';
import { RowStatus, SettingsRow } from './SettingsSection';
import { useDiscardGuard } from './DiscardChanges';

export function FlareSolverrSettings() {
  const { t } = useTranslation();
  const query = useQuery({ queryKey: ['indexer-solver'], queryFn: api.indexerSolver });
  const [showForm, setShowForm] = useState(false);
  const editButtonRef = useRef<HTMLButtonElement>(null);

  if (query.isError) {
    return <ErrorMessage>{solverSettingsErrorText(query.error)}</ErrorMessage>;
  }

  const storedUrl = query.data?.url ?? null;

  return (
    <>
      <SettingsRow
        title="FlareSolverr"
        meta={
          <>
            {t('settings.infrastructure.solver.description')}
            <span className="block">
              {storedUrl !== null
                ? t('settings.infrastructure.solver.currentlyConfigured', { url: storedUrl })
                : t('settings.infrastructure.solver.currentlyDisabled')}
            </span>
          </>
        }
        status={
          storedUrl !== null ? (
            <RowStatus tone="good">
              {t('settings.infrastructure.solver.configured')}
            </RowStatus>
          ) : (
            <RowStatus tone="muted">
              {t('settings.infrastructure.solver.off')}
            </RowStatus>
          )
        }
        actions={
          <Button ref={editButtonRef} onClick={() => setShowForm(true)}>
            {t('settings.edit')}
          </Button>
        }
      />
      {showForm && (
        <SolverFormDialog
          initialUrl={storedUrl ?? ''}
          onSaved={() => setShowForm(false)}
          onClose={() => setShowForm(false)}
          returnFocus={editButtonRef}
        />
      )}
    </>
  );
}

function SolverFormDialog({
  initialUrl,
  onSaved,
  onClose,
  returnFocus,
}: {
  initialUrl: string;
  onSaved: () => void;
  onClose: () => void;
  returnFocus: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState(initialUrl);
  const [error, setError] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  const guard = useDiscardGuard(() => dirtyRef.current, onClose);

  const saveMutation = useMutation({
    mutationFn: (value: string | null) => api.updateIndexerSolver(value),
    // The refresh lives here, not on mutate(): discarding the dialog while a
    // save is in flight unmounts the form with its mutate() callbacks, and the
    // row would keep the stale URL until a reload.
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['indexer-solver'] });
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const trimmed = url.trim();
    saveMutation.mutate(trimmed === '' ? null : trimmed, {
      onSuccess: () => {
        dirtyRef.current = false;
        onSaved();
      },
      onError: (err) => setError(solverSettingsErrorText(err)),
    });
  }

  // A save in flight owns the dialog: closing mid-save would drop the
  // callbacks that report its outcome, so nothing closes until it settles.
  function requestClose() {
    if (saveMutation.isPending) {
      return;
    }
    guard.requestClose();
  }

  return (
    <>
      <Dialog
        title={t('settings.infrastructure.solver.editTitle')}
        onClose={requestClose}
        returnFocus={returnFocus}
      >
        <form onSubmit={handleSubmit} className="space-y-4" onInput={() => { dirtyRef.current = true; }}>
          <TextField
            label={t('settings.infrastructure.solver.urlField')}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="http://flaresolverr:8191"
            autoComplete="off"
            hint={t('settings.infrastructure.solver.blankDisables')}
          />
          <p className="text-sm text-ink-muted">
            {t('settings.infrastructure.solver.hintIntro')}{' '}
            <a
              href="https://github.com/FlareSolverr/FlareSolverr"
              className="text-accent-ink underline-offset-2 hover:underline"
              target="_blank"
              rel="noreferrer"
            >
              FlareSolverr
            </a>
            {t('settings.infrastructure.solver.hintOutro')}
          </p>

          {error && <ErrorMessage>{error}</ErrorMessage>}

          <div className="flex flex-wrap justify-end gap-2.5">
            <Button onClick={requestClose}>{t('common.cancel')}</Button>
            <Button type="submit" variant="accent" disabled={saveMutation.isPending}>
              {t('settings.save')}
            </Button>
          </div>
        </form>
      </Dialog>
      {guard.dialog}
    </>
  );
}