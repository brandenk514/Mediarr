import { Component, type ErrorInfo, type ReactNode } from 'react';
import logo from '../assets/logo/mediarr-logo-on-dark.svg';
import { usePageTitle } from '../lib/page-title';
import { Button, buttonClass } from './Button';
import { StatusPage } from './StatusPage';

interface ErrorBoundaryState {
  hasError: boolean;
}

/**
 * Stands outside the router, so it has no navigation and its way home is a
 * plain link. That also starts the app afresh, which gets the user out when
 * reloading runs into the same error.
 */
function ErrorPage() {
  usePageTitle('Something went wrong');
  return (
    <main className="px-gutter py-4.5">
      <img
        src={logo}
        alt="Mediarr"
        width={196}
        height={66}
        className="-ml-1.5 h-auto w-[clamp(8rem,40vw,12.25rem)] md:-my-2"
      />
      <div role="alert">
        <StatusPage
          title="Something went wrong"
          actions={
            <>
              <Button variant="accent" size="large" onClick={() => window.location.reload()}>
                Reload page
              </Button>
              <a href="/" className={buttonClass('neutral', 'large')}>
                Back to home
              </a>
            </>
          }
        >
          An unexpected error stopped this page from showing.
        </StatusPage>
      </div>
    </main>
  );
}

/**
 * Prevents a render error in a route from blanking the entire web app. With a
 * `fallback`, only what is inside it goes away.
 */
export class ErrorBoundary extends Component<
  { children: ReactNode; fallback?: ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Error UI is already shown to the user; avoid crashing React's tree.
  }

  render() {
    const { children, fallback = <ErrorPage /> } = this.props;
    return this.state.hasError ? fallback : children;
  }
}
