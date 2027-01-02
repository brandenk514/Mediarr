import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import GeneralTab from './GeneralTab';
import { ApiError, api } from '../../lib/api';
import { AuthProvider } from '../../lib/auth';
import type {
  HealthResponse,
  ModuleDto,
  ModuleVisibilityResponse,
  UserDto,
} from '@mediarr/shared';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      health: vi.fn(),
      modules: vi.fn(),
      moduleVisibility: vi.fn(),
      setModuleVisibility: vi.fn(),
      changePassword: vi.fn(),
      apiTokens: vi.fn(),
      createApiToken: vi.fn(),
      revokeApiToken: vi.fn(),
      users: vi.fn(),
      playbackSettings: vi.fn(),
      conversionHardware: vi.fn(),
      testConversionHardware: vi.fn(),
      setPlaybackSettings: vi.fn(),
    },
  };
});

const ADMIN: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-18T00:00:00.000Z',
};

const VIEWER: UserDto = {
  id: 'u2',
  username: 'viewer',
  role: 'user',
  createdAt: '2026-12-18T00:00:00.000Z',
};

const HEALTH: HealthResponse = {
  status: 'ok',
  version: '0.1.0',
  uptimeSeconds: 1,
  checks: { database: 'up', redis: 'up' },
};

const MODULES: ModuleDto[] = [
  { id: 'tv', name: 'TV', description: '', path: '/api/v1/modules/tv' },
  { id: 'books', name: 'Books', description: '', path: '/api/v1/modules/books' },
];

function renderGeneralTab() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <GeneralTab />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return queryClient;
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.playbackSettings).mockReset().mockResolvedValue({ maxVideos: 2, maxDiskGb: 10, hardware: 'none' });
  vi.mocked(api.conversionHardware).mockReset().mockResolvedValue({ lastFallback: null });
  vi.mocked(api.setPlaybackSettings).mockReset();
  vi.mocked(api.health).mockReset();
  vi.mocked(api.modules).mockReset();
  vi.mocked(api.moduleVisibility).mockReset();
  vi.mocked(api.setModuleVisibility).mockReset();
  vi.mocked(api.changePassword).mockReset();
  vi.mocked(api.apiTokens).mockReset();
  vi.mocked(api.createApiToken).mockReset();
  vi.mocked(api.revokeApiToken).mockReset();
  vi.mocked(api.me).mockResolvedValue({ user: ADMIN });
  // The API-tokens section (#221) loads its own listing; the module tests
  // below never interact with it, so an empty list is all they need.
  vi.mocked(api.apiTokens).mockResolvedValue([]);
  vi.mocked(api.users).mockReset();
  vi.mocked(api.users).mockResolvedValue([]);
  vi.mocked(api.health).mockResolvedValue(HEALTH);
  vi.mocked(api.modules).mockResolvedValue(MODULES);
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: ['books'] });
  vi.mocked(api.setModuleVisibility).mockResolvedValue({ hidden: [] });
});

describe('GeneralTab modules section (#166)', () => {
  it('renders a visibility switch per module for admins', async () => {
    renderGeneralTab();

    expect(await screen.findByRole('switch', { name: 'TV visible' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'TV visible' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    // Books is on the hidden list.
    expect(screen.getByRole('switch', { name: 'Books visible' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
  });

  it('leaves out a module that has no page yet', async () => {
    vi.mocked(api.modules).mockResolvedValue([
      ...MODULES,
      { id: 'audiobooks', name: 'Audiobooks', description: '', path: '/api/v1/modules/audiobooks' },
    ]);
    renderGeneralTab();
    expect(await screen.findByRole('switch', { name: 'TV visible' })).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Audiobooks visible' })).toBeNull();
  });

  it('PUTs the toggled list when a hidden module becomes visible', async () => {
    const user = userEvent.setup();
    renderGeneralTab();

    const booksSwitch = await screen.findByRole('switch', { name: 'Books visible' });
    // The switch enables once both queries land; clicking before that is a
    // no-op, so wait for the enabled state first.
    await vi.waitFor(() => expect(booksSwitch).toBeEnabled());
    await user.click(booksSwitch);

    expect(vi.mocked(api.setModuleVisibility)).toHaveBeenCalledWith({ hidden: [] });
  });

  it('follows the server list again after a save, so later toggles keep other changes', async () => {
    const user = userEvent.setup();
    const queryClient = renderGeneralTab();
    const tvSwitch = await screen.findByRole('switch', { name: 'TV visible' });
    const booksSwitch = screen.getByRole('switch', { name: 'Books visible' });
    await waitFor(() => expect(booksSwitch).toBeEnabled());

    vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
    await user.click(booksSwitch);
    await waitFor(() => expect(booksSwitch).toBeEnabled());
    expect(booksSwitch).toHaveAttribute('aria-checked', 'true');

    // Another admin hides Books; the next refetch picks it up.
    vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: ['books'] });
    await act(() => queryClient.invalidateQueries({ queryKey: ['module-visibility'] }));
    await waitFor(() => expect(booksSwitch).toHaveAttribute('aria-checked', 'false'));

    await user.click(tvSwitch);
    await waitFor(() =>
      expect(vi.mocked(api.setModuleVisibility)).toHaveBeenLastCalledWith({
        hidden: ['books', 'tv'],
      }),
    );
  });

  it('keeps the first of two quick toggles when the second save fails', async () => {
    // The server's state: the first PUT is stored, the second is refused.
    let stored: ModuleVisibilityResponse = { hidden: [] };
    vi.mocked(api.moduleVisibility).mockImplementation(async () => stored);
    vi.mocked(api.setModuleVisibility)
      .mockImplementationOnce(async (body) => {
        stored = { hidden: body.hidden };
        return stored;
      })
      .mockRejectedValueOnce(new ApiError(500, null));
    renderGeneralTab();
    const tvSwitch = await screen.findByRole('switch', { name: 'TV visible' });
    const booksSwitch = screen.getByRole('switch', { name: 'Books visible' });
    await waitFor(() => expect(booksSwitch).toBeEnabled());
    // Any refetch hangs, so only the save's own response can update the UI.
    vi.mocked(api.moduleVisibility).mockReturnValue(new Promise(() => {}));

    // One act() batch: both clicks land before the pending state renders.
    act(() => {
      fireEvent.click(tvSwitch);
      fireEvent.click(booksSwitch);
    });

    expect(await screen.findByText('Request failed (HTTP 500).')).toBeInTheDocument();
    expect(vi.mocked(api.setModuleVisibility).mock.calls).toEqual([
      [{ hidden: ['tv'] }],
      [{ hidden: ['tv', 'books'] }],
    ]);
    expect(tvSwitch).toHaveAttribute('aria-checked', 'false');
    expect(booksSwitch).toHaveAttribute('aria-checked', 'true');
  });

  it('sends quick toggles one at a time, so the last list wins', async () => {
    let finishFirst: (value: ModuleVisibilityResponse) => void = () => {};
    vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
    vi.mocked(api.setModuleVisibility)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
      )
      .mockResolvedValueOnce({ hidden: ['tv', 'books'] });
    renderGeneralTab();
    const tvSwitch = await screen.findByRole('switch', { name: 'TV visible' });
    const booksSwitch = screen.getByRole('switch', { name: 'Books visible' });
    await waitFor(() => expect(booksSwitch).toBeEnabled());

    act(() => {
      fireEvent.click(tvSwitch);
      fireEvent.click(booksSwitch);
    });
    await waitFor(() => expect(tvSwitch).toBeDisabled());
    expect(vi.mocked(api.setModuleVisibility)).toHaveBeenCalledTimes(1);

    vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: ['tv', 'books'] });
    await act(async () => finishFirst({ hidden: ['tv'] }));

    await waitFor(() =>
      expect(vi.mocked(api.setModuleVisibility)).toHaveBeenLastCalledWith({
        hidden: ['tv', 'books'],
      }),
    );
    await waitFor(() => expect(tvSwitch).toBeEnabled());
    expect(tvSwitch).toHaveAttribute('aria-checked', 'false');
    expect(booksSwitch).toHaveAttribute('aria-checked', 'false');
  });

  // #598 review: a normal user sees their own API tokens and system health,
  // so the admin's Modules section is left out rather than gated inside.
  it('leaves the modules section out for non-admins', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: VIEWER });
    renderGeneralTab();

    // The rest of the tab still renders for them, once the session settles.
    expect(
      await screen.findByRole('heading', { name: 'API tokens' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Modules' })).not.toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    // Neither of the section's reads runs for a normal user.
    expect(vi.mocked(api.modules)).not.toHaveBeenCalled();
    expect(vi.mocked(api.moduleVisibility)).not.toHaveBeenCalled();
  });
});

describe('the limits on converting videos (#609)', () => {
  it('saves what an admin enters, once it makes sense', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: ADMIN });
    vi.mocked(api.setPlaybackSettings).mockImplementation(async (settings) => settings);
    renderGeneralTab();
    const user = userEvent.setup();
    const videos = await screen.findByLabelText('Videos converted at once');
    const section = videos.closest('form')!;
    const save = () => user.click(section.querySelector('button')!);
    await user.clear(videos);
    await save();
    expect(videos).toBeInvalid();
    expect(api.setPlaybackSettings).not.toHaveBeenCalled();
    await user.type(videos, '4');
    await save();
    expect(api.setPlaybackSettings).toHaveBeenCalledWith({
      ...{ maxVideos: 4, maxDiskGb: 10 },
      hardware: 'none',
    });
    expect(await screen.findByText(/^Saved\./)).toBeInTheDocument();
  });

  it('tests a graphics card, and says when the processor had to stand in for it (#610)', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: ADMIN });
    vi.mocked(api.playbackSettings).mockResolvedValue({
      ...{ maxVideos: 2, maxDiskGb: 10 },
      hardware: 'nvidia',
    });
    vi.mocked(api.conversionHardware).mockResolvedValue({
      lastFallback: {
        ...{ at: '2027-01-01T12:00:00.000Z', hardware: 'nvidia', reason: 'busy', count: 3 },
      },
    });
    vi.mocked(api.testConversionHardware)
      .mockResolvedValueOnce({ ok: false, reason: 'no_video_capability' })
      .mockResolvedValueOnce({ ok: true, speed: 14.26, cpuSpeed: 3 });
    renderGeneralTab();
    const user = userEvent.setup();
    expect(await screen.findByText(/stand in for the card 3 times/)).toHaveTextContent(
      'as many videos as it can',
    );
    await user.click(screen.getByRole('button', { name: 'Test the card' }));
    expect(await screen.findByText(/not its video part/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Test the card' }));
    expect(await screen.findByText(/at 14\.3 times.* at 3 times/)).toBeInTheDocument();
    vi.mocked(api.testConversionHardware).mockResolvedValueOnce({ ok: false, reason: 'no_access' });
    await user.selectOptions(screen.getByLabelText('Graphics card'), 'vaapi');
    await user.click(screen.getByRole('button', { name: 'Test the card' }));
    expect(await screen.findByText(/has \/dev\/dri/)).toBeInTheDocument();
    expect(vi.mocked(api.testConversionHardware).mock.lastCall![0]).toEqual({ hardware: 'vaapi' });
    await user.selectOptions(screen.getByLabelText('Graphics card'), 'none');
    expect(screen.queryByRole('button', { name: 'Test the card' })).toBeNull();
  });

  it('are not shown to other users', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: VIEWER });
    renderGeneralTab();
    await screen.findByText('API tokens');
    expect(screen.queryByLabelText('Videos converted at once')).toBeNull();
    expect(api.playbackSettings).not.toHaveBeenCalled();
  });
});
