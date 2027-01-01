// Infrastructure tab (issues #598, #645): the media folders and everything that
// downloads are made with, in the order of
// docs/design/settings-infrastructure.webp. What does not respond is on top.
// Every manager keeps its own gate: the section is out of a non-admin's
// sidebar, but its address still works.
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../lib/auth';
import { DownloadClientsManager } from './DownloadClientsManager';
import { DownloadClientDefaults } from './DownloadClientDefaults';
import { DownloadImportManager } from './DownloadImportManager';
import { EmailSettings } from './EmailSettings';
import { FindingNewFiles } from './FindingNewFiles';
import { IndexersManager } from './IndexersManager';
import { LibraryMatch } from './LibraryMatch';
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
      {isAdmin && <LibraryMatch />}
      <MediaFolders />
      {isAdmin && <FindingNewFiles />}
      <IndexersManager />
      <DownloadClientsManager />
      <DownloadClientDefaults />
      <DownloadImportManager />
      {isAdmin && <EmailSettings />}
    </>
  );
}
