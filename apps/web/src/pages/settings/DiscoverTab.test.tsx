// What Discover shows (#522), for everyone and for oneself. The real api
// client runs over a stubbed fetch, so the requests are what is checked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  DEFAULT_DISCOVER_SETTINGS,
  type DiscoverPreferences,
  type DiscoverSettings,
  type UserDto,
} from '@mediarr/shared';
import { AuthProvider } from '../../lib/auth';
import { DiscoverPreferencesSection } from './DiscoverPreferencesSection';
import DiscoverTab from './DiscoverTab';

let role: UserDto['role'];
let settings: DiscoverSettings;
let own: DiscoverPreferences;
let hidden: string[];
let fails: boolean;
let saved: { path: string; body: unknown }[];
let asked: string[];

beforeEach(() => {
  role = 'admin';
  settings = DEFAULT_DISCOVER_SETTINGS;
  own = { releaseRegion: null, streamingRegion: null, languages: null };
  hidden = [];
  fails = false;
  saved = [];
  asked = [];
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    asked.push(path);
    if (path === '/api/v1/auth/me') {
      return Response.json({ user: { id: 'u1', username: 'sam', role, createdAt: '2026-01-01T00:00:00.000Z' } });
    }
    if (path === '/api/v1/modules/visibility') return Response.json({ hidden });
    if (init?.method === 'PUT') {
      const body: unknown = JSON.parse(String(init.body));
      saved.push({ path, body });
      if (fails) return Response.json({ error: 'internal_error' }, { status: 500 });
      if (path === '/api/v1/discover/settings') settings = body as DiscoverSettings;
      else own = body as DiscoverPreferences;
    }
    return Response.json(path === '/api/v1/discover/settings' ? settings : { own, defaults: settings });
  });
});
afterEach(() => vi.unstubAllGlobals());

function show(page: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AuthProvider>{page}</AuthProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const field = (name: string) => screen.findByRole('combobox', { name });
const save = () => screen.getByRole('button', { name: 'Save changes' });
const selected = (select: HTMLElement) => (select as HTMLSelectElement).selectedOptions[0]?.text;

describe('for everyone', () => {
  it('saves the regions, languages and what is hidden together', async () => {
    const user = show(<DiscoverTab />);
    expect(selected(await field('Region for release dates'))).toBe('United States');
    await user.selectOptions(await field('Region for release dates'), 'Germany');
    await user.selectOptions(await field('Region for streaming services'), 'Austria');
    await user.selectOptions(await field('Original languages'), 'Only some languages');
    const search = screen.getByRole('searchbox', { name: 'Find a language' });
    await user.type(search, 'korea');
    await user.click(screen.getByRole('checkbox', { name: 'Korean' }));
    await user.clear(search);
    await user.type(search, 'canton{Enter}');
    await user.click(screen.getByRole('checkbox', { name: 'Cantonese' }));
    expect(selected(await field('Original languages'))).toBe('Korean and Cantonese');
    await user.click(screen.getByRole('switch', { name: 'Hide titles that are in the library' }));
    expect(saved).toEqual([]);

    await user.click(save());
    expect(await screen.findByText('The changes are saved.')).toBeVisible();
    expect(saved).toEqual([
      {
        path: '/api/v1/discover/settings',
        body: {
          releaseRegion: 'DE',
          streamingRegion: 'AT',
          languages: ['ko', 'cn'],
          hideInLibrary: true,
          hideRequested: false,
        },
      },
    ]);
  });

  it('asks for a language instead of saving none', async () => {
    const user = show(<DiscoverTab />);
    await user.selectOptions(await field('Original languages'), 'Only some languages');
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(save());
    expect(screen.getByRole('alert')).toHaveTextContent('Choose at least one language');
    expect(saved).toEqual([]);

    await user.selectOptions(await field('Original languages'), 'All languages');
    await user.click(save());
    expect(await screen.findByText('The changes are saved.')).toBeVisible();
    expect(saved).toMatchObject([{ body: { languages: [] } }]);
  });

  it('lists the chosen languages first, and keeps them while another option is tried', async () => {
    settings = { ...settings, languages: ['en', 'ko'] };
    const user = show(<DiscoverTab />);
    const languages = await field('Original languages');
    const group = () => within(screen.getByRole('group', { name: 'Original languages' }));
    expect(group().getAllByRole('checkbox').slice(0, 3).map((box) => (box as HTMLInputElement).checked)).toEqual([true, true, false]);
    await user.selectOptions(languages, 'All languages');
    expect(screen.queryByRole('group')).toBeNull();
    await user.selectOptions(languages, 'English and Korean');
    expect(group().getByRole('checkbox', { name: 'Korean' })).toBeChecked();
  });

  it('leaves out languages that the browser has no name for, but not a chosen one', async () => {
    const nameOf = Intl.DisplayNames.prototype.of;
    vi.spyOn(Intl.DisplayNames.prototype, 'of').mockImplementation(function (this: Intl.DisplayNames, code) {
      if (code !== 'iu' && code !== 'kl') return nameOf.call(this, code);
      return this.resolvedOptions().fallback === 'none' ? undefined : code;
    });
    settings = { ...settings, languages: ['iu'] };
    show(<DiscoverTab />);
    expect(await screen.findByRole('checkbox', { name: 'Iu' })).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: 'Kl' })).toBeNull();
    vi.restoreAllMocks();
  });

  it('keeps what was changed when saving fails', async () => {
    fails = true;
    const user = show(<DiscoverTab />);
    await user.click(await screen.findByRole('switch', { name: 'Hide titles that are already requested' }));
    await user.click(save());
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.getByRole('switch', { name: 'Hide titles that are already requested' })).toBeChecked();
  });

  it('is for admins only', async () => {
    role = 'user';
    show(<DiscoverTab />);
    expect(await screen.findByText('Only admins can change these settings.')).toBeVisible();
    expect(asked).not.toContain('/api/v1/discover/settings');
  });
});

describe('for oneself', () => {
  it('follows the server until something else is chosen, and can go back', async () => {
    settings = { ...settings, releaseRegion: 'DE', languages: ['de'] };
    const user = show(<DiscoverPreferencesSection />);
    expect(selected(await field('Region for release dates'))).toBe('Default (Germany)');
    expect(selected(await field('Original languages'))).toBe('Default (German)');
    await user.selectOptions(await field('Region for release dates'), 'France');
    await user.selectOptions(await field('Original languages'), 'All languages');
    await user.click(save());
    expect(await screen.findByText('Your choice is saved.')).toBeVisible();

    await user.selectOptions(await field('Region for release dates'), 'Default (Germany)');
    await user.click(save());
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved).toEqual([
      {
        path: '/api/v1/discover/preferences',
        body: { releaseRegion: 'FR', streamingRegion: null, languages: [] },
      },
      {
        path: '/api/v1/discover/preferences',
        body: { releaseRegion: null, streamingRegion: null, languages: [] },
      },
    ]);
  });

  it('is left out while Discover is hidden', async () => {
    hidden = ['discover'];
    show(<DiscoverPreferencesSection />);
    await waitFor(() => expect(asked).toContain('/api/v1/modules/visibility'));
    expect(screen.queryByRole('heading')).toBeNull();
    expect(asked).not.toContain('/api/v1/discover/preferences');
  });
});
