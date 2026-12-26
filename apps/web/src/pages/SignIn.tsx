import { useState, type FormEvent } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import logo from '../assets/logo/mediarr-logo-on-dark.svg';
import skyline from '../assets/sign-in-skyline.webp';
import { Button } from '../components/Button';
import { TextField } from '../components/fields';
import { ErrorMessage } from '../components/Message';
import { ApiError } from '../lib/api';
import { SessionNotKeptError, useAuth, type SignInState } from '../lib/auth';
import { usePageTitle } from '../lib/page-title';

function formatRetryWait(seconds: number | undefined): string | null {
  if (seconds === undefined || seconds <= 0) return null;
  if (seconds < 60) return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

function isInsecureRemoteOrigin(): boolean {
  const { protocol, hostname } = window.location;
  return (
    protocol === 'http:' &&
    hostname !== 'localhost' &&
    hostname !== '127.0.0.1' &&
    hostname !== '[::1]'
  );
}

export function signInErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) {
      return 'Wrong username or password. After too many tries, sign-in pauses for a while.';
    }
    if (err.status === 429) {
      const wait = formatRetryWait(err.retryAfterSeconds);
      return wait
        ? `Too many tries, so sign-in is paused. Try again in ${wait}.`
        : 'Too many tries, so sign-in is paused. Wait a while before trying again.';
    }
  }
  if (err instanceof SessionNotKeptError) {
    return 'Your password is right, but your browser didn’t keep you signed in. Check that it accepts cookies and that you opened Mediarr over HTTPS.';
  }
  return 'Sign-in failed. Is the server reachable?';
}

export default function SignIn() {
  usePageTitle('Sign in');
  const { user, login } = useAuth();
  const location = useLocation();
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  if (user) {
    const { from } = (location.state ?? {}) as SignInState;
    return <Navigate to={from ?? '/'} replace />;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Each try counts towards the pause, so a double click must not use up two.
    if (isPending) return;
    setError(null);
    setIsPending(true);
    const form = new FormData(event.currentTarget);
    try {
      await login(String(form.get('username') ?? ''), String(form.get('password') ?? ''));
    } catch (err) {
      setError(signInErrorMessage(err));
    } finally {
      setIsPending(false);
    }
  }

  return (
    <div className="relative min-h-screen">
      <img src={skyline} alt="" className="absolute inset-0 size-full object-cover object-[72%_0]" />
      <div className="absolute inset-0 bg-canvas/62" />
      <main className="relative flex justify-center px-4 pt-[clamp(1.5rem,9vh,7.5rem)] pb-10">
        <div className="w-full max-w-105 space-y-5.5 rounded-[10px] bg-canvas/90 px-[clamp(1.25rem,5vw,2.5rem)] pt-9 pb-10">
          <img
            src={logo}
            alt="Mediarr"
            width={250}
            height={84}
            className="-ml-2 h-auto w-62.5 max-w-full"
          />
          <h1 className="text-3xl leading-tight font-bold tracking-tight">Sign in</h1>
          <form onSubmit={(event) => void handleSubmit(event)} className="space-y-5.5">
            <TextField
              label="Username"
              name="username"
              size="large"
              required
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
            <TextField
              label="Password"
              name="password"
              type="password"
              size="large"
              required
              autoComplete="current-password"
            />
            {error && <ErrorMessage className="text-base">{error}</ErrorMessage>}
            {/* aria-disabled, not disabled: a failed try must not drop the
                keyboard focus from the button. */}
            <Button
              type="submit"
              variant="accent"
              size="large"
              aria-disabled={isPending}
              className="w-full"
            >
              {isPending ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>
          {isInsecureRemoteOrigin() && (
            <p className="text-[15px] leading-normal text-ink-soft">
              This connection isn’t encrypted, so your browser may not keep you signed in. Open
              Mediarr over HTTPS to fix that.
            </p>
          )}
        </div>
      </main>
    </div>
  );
}
