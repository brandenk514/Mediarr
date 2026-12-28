// The "something is not responding" banner at the top of Infrastructure
// (#598): one banner per media server, indexer or download client whose last
// health check failed, with the row's own Test action as "Test again". It
// reads the same query caches the managers use, so it costs no extra reads.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { Button } from '../../components/Button';
import {
  downloadClientHealthText,
  healthText,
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
  const servers = useQuery({ queryKey: ['media-servers'], queryFn: api.mediaServers });
  const indexers = useQuery({ queryKey: ['indexers'], queryFn: api.indexers });
  const clients = useQuery({ queryKey: ['download-clients'], queryFn: api.downloadClients });

  const serverTest = useMutation({
    mutationFn: (id: string) => api.testMediaServer(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['media-servers'] }),
  });
  const indexerTest = useMutation({
    mutationFn: (id: string) => api.testIndexer(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['indexers'] }),
  });
  const clientTest = useMutation({
    mutationFn: (id: string) => api.testDownloadClient(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['download-clients'] }),
  });

  const problems: Problem[] = [
    ...(servers.data ?? [])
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
            onClick={problem.test}
          >
            {t('settings.infrastructure.banner.testAgain')}
          </Button>
        </div>
      ))}
    </div>
  );
}