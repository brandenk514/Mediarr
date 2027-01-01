// The "something is not responding" banner at the top of Infrastructure
// (#598): one banner per media server, indexer or download client whose last
// health check failed, with the row's own Test action as "Test again". It
// reads the same query caches the managers use, so it costs no extra reads —
// all three reads are admin-only endpoints, so they wait for an admin
// session like the managers' own do (#598 review).
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useLibrarySource } from '../../lib/library-source';
import { Button } from '../../components/Button';
import { ErrorMessage } from '../../components/Message';
import {
  apiErrorText,
  downloadClientErrorText,
  downloadClientHealthText,
  healthText,
  indexerErrorText,
  indexerHealthText,
} from './helpers';

type Problem = {
  id: string;
  name: string;
  detail: string;
  test: () => void;
};

export function InfrastructureBanner() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [testError, setTestError] = useState<string | null>(null);
  // After the switch (#646) nobody checks the media servers, so what is stored is old.
  const isUsed = useLibrarySource(isAdmin).data?.source === 'media_server';
  const servers = useQuery({
    queryKey: ['media-servers'],
    queryFn: api.mediaServers,
    enabled: isAdmin,
  });
  const indexers = useQuery({
    queryKey: ['indexers'],
    queryFn: api.indexers,
    enabled: isAdmin,
  });
  const clients = useQuery({
    queryKey: ['download-clients'],
    queryFn: api.downloadClients,
    enabled: isAdmin,
  });

  // A failed probe (the health check itself coming back bad) refetches the
  // row's health line; a request that fails outright has to say so — the
  // banner is the only surface the row's Test button reaches from here.
  const serverTest = useMutation({
    mutationFn: (id: string) => api.testMediaServer(id),
    onSuccess: () => {
      setTestError(null);
      queryClient.invalidateQueries({ queryKey: ['media-servers'] });
    },
    onError: (error) => setTestError(apiErrorText(error)),
  });
  const indexerTest = useMutation({
    mutationFn: (id: string) => api.testIndexer(id),
    onSuccess: () => {
      setTestError(null);
      queryClient.invalidateQueries({ queryKey: ['indexers'] });
    },
    onError: (error) => setTestError(indexerErrorText(error)),
  });
  const clientTest = useMutation({
    mutationFn: (id: string) => api.testDownloadClient(id),
    onSuccess: () => {
      setTestError(null);
      queryClient.invalidateQueries({ queryKey: ['download-clients'] });
    },
    onError: (error) => setTestError(downloadClientErrorText(error)),
  });

  const problems: Problem[] = [
    ...(isUsed ? (servers.data ?? []) : [])
      .filter((server) => server.health !== null && !server.health.ok)
      .map((server) => ({
        id: `server-${server.id}`,
        name: server.name,
        detail: server.health === null ? '' : healthText(server.health),
        test: () => serverTest.mutate(server.id),
      })),
    ...(indexers.data ?? [])
      .filter((indexer) => indexer.enabled && indexer.health !== null && !indexer.health.ok)
      .map((indexer) => ({
        id: `indexer-${indexer.id}`,
        name: indexer.name,
        detail: indexer.health === null ? '' : indexerHealthText(indexer.health),
        test: () => indexerTest.mutate(indexer.id),
      })),
    ...(clients.data ?? [])
      .filter((client) => client.health !== null && !client.health.ok)
      .map((client) => ({
        id: `client-${client.id}`,
        name: client.name,
        detail: client.health === null ? '' : downloadClientHealthText(client.health),
        test: () => clientTest.mutate(client.id),
      })),
  ];

  if (problems.length === 0) {
    return null;
  }

  return (
    <div className="space-y-3" role="alert">
      {problems.map((problem) => (
        <div
          key={problem.id}
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-problem-surface px-5 py-4"
        >
          <div className="min-w-0 flex-1 basis-64">
            <p className="text-[15px] font-semibold text-problem">
              {t('settings.infrastructure.banner.title', { name: problem.name })}
            </p>
            <p className="text-sm text-problem/90">{problem.detail}</p>
          </div>
          <Button
            variant="neutral"
            disabled={
              serverTest.isPending || indexerTest.isPending || clientTest.isPending
            }
            onClick={() => {
              setTestError(null);
              problem.test();
            }}
          >
            {t('settings.infrastructure.banner.testAgain')}
          </Button>
        </div>
      ))}
      {testError !== null && <ErrorMessage>{testError}</ErrorMessage>}
    </div>
  );
}