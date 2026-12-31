import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MusicAlbumDetailDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { AudioContext } from '../lib/audio';
import { createAudioPlayer } from '../lib/audio-player';
import { AlbumListenButton } from './ListenButton';

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  api: { musicAlbumDetail: vi.fn() },
}));

afterEach(cleanup);

const ALBUM: MusicAlbumDetailDto = {
  album: {
    ...{ id: 'planets', artistId: 'holst', title: 'The Planets', releaseMbid: null },
    ...{ releaseGroupId: null, year: 1918, monitored: true, mediaItemId: null, artworkUrl: null },
    ...{ quality: null, createdAt: '2026-01-01T00:00:00.000Z' },
  },
  artistName: 'Gustav Holst',
  qualityProfileName: null,
  tracks: [],
};

it('unlocks the player in the click, before the album is here', async () => {
  let answer = (_: MusicAlbumDetailDto) => {};
  vi.mocked(api.musicAlbumDetail).mockReturnValue(new Promise((resolve) => (answer = resolve)));
  const player = { ...createAudioPlayer(), unlock: vi.fn(), start: vi.fn() };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AudioContext value={{ player, open: () => undefined }}>
        <AlbumListenButton id="planets" name="The Planets" />
      </AudioContext>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /The Planets/ }));
  // Phones allow sound only while they handle the click itself.
  expect(player.unlock).toHaveBeenCalledOnce();
  expect(player.start).not.toHaveBeenCalled();
  answer(ALBUM);
  await waitFor(() =>
    expect(player.start).toHaveBeenCalledWith(expect.objectContaining({ id: 'planets' })),
  );
});
