// Infrastructure tab (issue #598): the global media-server plumbing in the
// order of docs/design/settings-infrastructure.webp — media servers,
// libraries, indexers (the Cloudflare solver is one of their rows), download
// clients, root folders, the default download client and import settings.
// The not-responding banner sits on top. Every manager keeps its own gate:
// the section is out of a non-admin's sidebar, but its address still works.
//
// Media servers and libraries are exempt from the restyle (#636, 2026-12-26):
// Plex and Jellyfin are dropped, so those two managers stay exactly as they
// are — old sections, old gating — until #648 removes them and #645 adds
// "Media folders" in their place.
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../lib/auth';
import { DownloadClientsManager } from './DownloadClientsManager';
import { DownloadClientDefaults } from './DownloadClientDefaults';
import { DownloadImportManager } from './DownloadImportManager';
import { IndexersManager } from './IndexersManager';
import { LibrariesManager } from './LibrariesManager';
import { MediaServersManager } from './MediaServersManager';
import { RootFoldersManager } from './RootFoldersManager';
import { InfrastructureBanner } from './InfrastructureBanner';
import { usePageTitle } from '../../lib/page-title';

export default function InfrastructureTab() {
  const { t } = useTranslation();
  usePageTitle(t('settings.pageTitles.infrastructure'));
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  return (
    <>
      <InfrastructureBanner />

      {/* Legacy sections (#636): untouched managers, old chrome, old gating. */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">
          {t('settings.infrastructure.mediaServers.title')}
        </h2>
        {isAdmin ? (
          <MediaServersManager />
        ) : (
          <p className="text-sm text-zinc-400">
            {t('settings.infrastructure.mediaServers.adminOnly')}
          </p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">
          {t('settings.infrastructure.libraries.title')}
        </h2>
        {isAdmin ? (
          <LibrariesManager />
        ) : (
          <p className="text-sm text-zinc-400">
            {t('settings.infrastructure.libraries.adminOnly')}
          </p>
        )}
      </section>

      <IndexersManager />
      <DownloadClientsManager />
      <RootFoldersManager />
      <DownloadClientDefaults />
      <DownloadImportManager />
    </>
  );
}