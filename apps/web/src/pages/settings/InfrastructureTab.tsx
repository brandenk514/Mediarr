// Infrastructure tab (issues #598, #645): the media folders and everything that
// downloads are made with, in the order of
// docs/design/settings-infrastructure.webp. What does not respond is on top.
// Every manager keeps its own gate: the section is out of a non-admin's
// sidebar, but its address still works.
//
// Plex and Jellyfin are dropped (#636). An install that still has a media
// server finds it, and its libraries, at the bottom as they always were, until
// an admin has switched it over at the top (#646). #648 removes them.
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useLibrarySource } from '../../lib/library-source';
import { DownloadClientsManager } from './DownloadClientsManager';
import { DownloadClientDefaults } from './DownloadClientDefaults';
import { DownloadImportManager } from './DownloadImportManager';
import { FindingNewFiles } from './FindingNewFiles';
import { IndexersManager } from './IndexersManager';
import { LibrariesManager } from './LibrariesManager';
import { LibrarySwitch, LibrarySwitchedNote } from './LibrarySwitch';
import { MediaServersManager } from './MediaServersManager';
import { MediaFolders } from './MediaFolders';
import { UnreachableFolders } from './UnreachableFolders';
import { InfrastructureBanner } from './InfrastructureBanner';
import { usePageTitle } from '../../lib/page-title';

export default function InfrastructureTab() {
  const { t } = useTranslation();
  usePageTitle(t('settings.pageTitles.infrastructure'));
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  return (
    <>
      {isAdmin && <UnreachableFolders />}
      <InfrastructureBanner />
      {isAdmin && <LibrarySwitch />}
      <MediaFolders />
      {isAdmin && <FindingNewFiles />}
      <IndexersManager />
      <DownloadClientsManager />
      <DownloadClientDefaults />
      <DownloadImportManager />
      {isAdmin && <LibrarySwitchedNote />}
      {isAdmin && <LegacyMediaServers />}
    </>
  );
}

function LegacyMediaServers() {
  const { t } = useTranslation();
  const servers = useQuery({ queryKey: ['media-servers'], queryFn: api.mediaServers });
  const source = useLibrarySource();
  if (source.data?.source !== 'media_server') return null;
  if (servers.data?.length === 0 || (servers.data === undefined && !servers.isError)) return null;
  return (
    <>
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">
          {t('settings.infrastructure.mediaServers.title')}
        </h2>
        <MediaServersManager />
      </section>
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">
          {t('settings.infrastructure.libraries.title')}
        </h2>
        <LibrariesManager />
      </section>
    </>
  );
}
