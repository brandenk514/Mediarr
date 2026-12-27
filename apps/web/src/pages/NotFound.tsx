import { Link } from 'react-router-dom';
import { buttonClass } from '../components/Button';
import { StatusPage } from '../components/StatusPage';
import { usePageTitle } from '../lib/page-title';

export default function NotFound() {
  usePageTitle('Page not found');
  return (
    <StatusPage
      title="Page not found"
      actions={
        <Link to="/" className={buttonClass('accent', 'large')}>
          Back to home
        </Link>
      }
    >
      That page doesn’t exist or has moved. If you were looking for a title, search for it at the top.
    </StatusPage>
  );
}
