// The jobs of each library that otherwise run by themselves (#600). The server
// keeps each to one at a time, so a second press never starts a second one.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ROOT_FOLDER_MODULE, type RootFolderModule } from '@mediarr/shared';
import { Button } from '../../components/Button';
import { ListRow, RowList } from '../../components/ListRow';
import { ErrorMessage, SuccessMessage } from '../../components/Message';
import { ErrorState } from '../../components/states';
import { api, ApiError } from '../../lib/api';
import { errorCode, manageErrorText } from '../../lib/error-text';
import { folderErrorText, refreshMediaFolders } from '../../lib/library-scans';
import { hasPage } from '../../lib/media-types';
import { moduleLabel } from '../../lib/module-label';
import { SettingsSection } from './SettingsSection';

type Job = 'scan' | 'refresh' | 'regrade';

function startJob(job: Job, module: RootFolderModule): Promise<unknown> {
  switch (job) {
    case 'scan':
      return api.startLibraryScan({ moduleId: module });
    case 'refresh':
      return api.refreshDetails(module as 'tv' | 'movies');
    case 'regrade':
      return api.regradeLibrary(module);
  }
}

const jobsOf = (module: RootFolderModule): Job[] =>
  // Only TMDB has details that change, such as air dates.
  module === 'tv' || module === 'movies' ? ['scan', 'refresh', 'regrade'] : ['scan', 'regrade'];

function jobText(t: TFunction, job: Job, module: string) {
  switch (job) {
    case 'scan':
      return {
        label: t('settings.activity.jobs.scan'),
        named: t('settings.activity.jobs.scanNamed', { module }),
        started: t('settings.activity.jobs.started.scan'),
      };
    case 'refresh':
      return {
        label: t('settings.activity.jobs.refresh'),
        named: t('settings.activity.jobs.refreshNamed', { module }),
        started: t('settings.activity.jobs.started.refresh'),
      };
    case 'regrade':
      return {
        label: t('settings.activity.jobs.regrade'),
        named: t('settings.activity.jobs.regradeNamed', { module }),
        started: t('settings.activity.jobs.started.regrade'),
      };
  }
}

function jobErrorText(t: TFunction, error: unknown): string {
  switch (error instanceof ApiError ? errorCode(error) : null) {
    case 'provider_not_configured':
      return t('settings.activity.jobs.noTmdb');
    case 'no_root_folder':
      return folderErrorText(t, error);
    default:
      return manageErrorText(t, error);
  }
}

export function ActivityJobs() {
  const { t } = useTranslation();
  const modules = useQuery({ queryKey: ['modules'], queryFn: api.modules });
  // Like the settings sections, a hidden kind of media is left out (#166).
  const visibility = useQuery({
    queryKey: ['module-visibility'],
    queryFn: api.moduleVisibility,
  });
  const shown = (modules.data ?? []).flatMap(({ id }) => {
    const module = ROOT_FOLDER_MODULE.safeParse(id);
    return module.success && hasPage(id) && !visibility.data?.hidden.includes(id) ? [module.data] : [];
  });

  return (
    <SettingsSection
      title={t('settings.activity.jobs.title')}
      description={t('settings.activity.jobs.description')}
    >
      {modules.isError && (
        <ErrorState onRetry={() => void modules.refetch()} isRetrying={modules.isFetching}>
          {t('settings.activity.jobs.error')}
        </ErrorState>
      )}
      {shown.length > 0 && (
        <RowList>
          {shown.map((module) => (
            <JobRow key={module} module={module} />
          ))}
        </RowList>
      )}
    </SettingsSection>
  );
}

function JobRow({ module }: { module: RootFolderModule }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const name = moduleLabel(t, module);
  const start = useMutation({
    mutationFn: (job: Job) => startJob(job, module),
    // "Scanning now" shows it at once.
    onSuccess: (_answer, job) => {
      if (job === 'scan') void refreshMediaFolders(queryClient);
    },
  });

  return (
    <ListRow
      title={name}
      detail={
        start.isSuccess ? (
          <SuccessMessage className="text-[15px]">
            {jobText(t, start.variables, name).started}
          </SuccessMessage>
        ) : (
          start.isError && (
            <ErrorMessage className="text-[15px]">{jobErrorText(t, start.error)}</ErrorMessage>
          )
        )
      }
      actions={jobsOf(module).map((job) => {
        const { label, named } = jobText(t, job, name);
        return (
          <Button
            key={job}
            aria-label={named}
            aria-disabled={start.isPending}
            onClick={() => {
              if (!start.isPending) start.mutate(job);
            }}
          >
            {label}
          </Button>
        );
      })}
    />
  );
}
