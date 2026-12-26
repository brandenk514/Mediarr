import { useState, type FormEvent } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation } from 'react-router-dom';
import logo from '../assets/logo/mediarr-logo-on-dark.svg';
import skyline from '../assets/sign-in-skyline.webp';
import { Button } from '../components/Button';
import { TextField } from '../components/fields';
import { ErrorMessage } from '../components/Message';
import { ApiError } from '../lib/api';
import { SessionNotKeptError, useAuth, type SignInState } from '../lib/auth';
import { usePageTitle } from '../lib/page-title';

function isInsecureRemoteOrigin(): boolean {
  const { protocol, hostname } = window.location;
  return (
    protocol === 'http:' &&
    hostname !== 'localhost' &&
    hostname !== '127.0.0.1' &&
    hostname !== '[::1]'
  );
}

function pausedMessage(t: TFunction, seconds: number | undefined): string {
  if (seconds === undefined || seconds <= 0) return t('signIn.errors.paused');
  if (seconds < 60) return t('signIn.errors.pausedSeconds', { count: seconds });
  return t('signIn.errors.pausedMinutes', { count: Math.ceil(seconds / 60) });
}

export function signInErrorMessage(t: TFunction, err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return t('signIn.errors.wrongPassword');
    if (err.status === 429) return pausedMessage(t, err.retryAfterSeconds);
  }
  if (err instanceof SessionNotKeptError) return t('signIn.errors.sessionNotKept');
  return t('signIn.errors.failed');
}

export default function SignIn() {
  const { t } = useTranslation();
  usePageTitle(t('signIn.title'));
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
      setError(signInErrorMessage(t, err));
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
          <h1 className="text-3xl leading-tight font-bold tracking-tight">
            {t('signIn.title')}
          </h1>
          <form onSubmit={(event) => void handleSubmit(event)} className="space-y-5.5">
            <TextField
              label={t('signIn.username')}
              name="username"
              size="large"
              required
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
            <TextField
              label={t('signIn.password')}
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
              {isPending ? t('signIn.submitting') : t('signIn.submit')}
            </Button>
          </form>
          {isInsecureRemoteOrigin() && (
            <p className="text-[15px] leading-normal text-ink-soft">
              {t('signIn.insecureConnection')}
            </p>
          )}
        </div>
      </main>
    </div>
  );
}
