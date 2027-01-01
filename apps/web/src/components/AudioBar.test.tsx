import { useState } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { AudioContext } from '../lib/audio';
import { createAudioPlayer, type AudioList, type AudioPlayer } from '../lib/audio-player';
import { storedVolume, storeVolume } from '../lib/device-volume';
import { AudioBar } from './AudioBar';
import { AudioFull } from './AudioFull';

const PLANETS: AudioList = {
  ...{ type: 'album', id: 'planets', name: 'The Planets', creator: 'Gustav Holst', artwork: null },
  items: [
    {
      ...{ title: { type: 'track', id: 'mars' }, name: 'Mars', number: 1 },
      ...{ durationMs: 440_000, canPlay: true },
    },
  ],
};

let player: AudioPlayer;

function Page() {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <AudioContext value={{ player, open: () => setIsOpen(true) }}>
      <AudioBar />
      {isOpen && <AudioFull onClose={() => setIsOpen(false)} />}
    </AudioContext>
  );
}

beforeEach(() => {
  localStorage.clear();
  player = createAudioPlayer();
  player.restore(PLANETS, 0, {
    ...{ positionMs: 0, durationMs: 440_000, isShuffled: false, isRepeating: false },
  });
  render(<Page />);
});

afterEach(() => {
  cleanup();
  player.stop();
});

const bar = () => within(screen.getByRole('region', { name: 'Now playing' }));

it('changes the volume in the bar', () => {
  const slider = bar().getByRole('slider', { name: 'Volume' });
  expect(slider).toHaveProperty('value', '100');
  fireEvent.change(slider, { target: { value: '40' } });
  expect(player.getState().volume).toEqual({ level: 0.4, isMuted: false });
  expect(slider.getAttribute('aria-valuetext')).toBe('40%');
});

it('mutes in the bar, and goes back to the volume from before', () => {
  act(() => player.setVolume({ level: 0.6, isMuted: false }));
  fireEvent.click(bar().getByRole('button', { name: 'Mute' }));
  expect(player.getState().volume.isMuted).toBe(true);
  expect(bar().getByRole('slider', { name: 'Volume' })).toHaveProperty('value', '0');
  fireEvent.click(bar().getByRole('button', { name: 'Unmute' }));
  expect(player.getState().volume).toEqual({ level: 0.6, isMuted: false });
});

it('shares its volume with the full player', () => {
  fireEvent.click(bar().getByRole('button', { name: /^Open the player/ }));
  const full = within(screen.getByRole('dialog', { name: 'Music player', hidden: true }));
  const slider = full.getByRole('slider', { name: 'Volume', hidden: true });
  fireEvent.change(slider, { target: { value: '25' } });
  expect(bar().getByRole('slider', { name: 'Volume' })).toHaveProperty('value', '25');
});

it('shows and keeps the volume that was chosen in the video player', () => {
  act(() => storeVolume({ level: 0.2, isMuted: false }));
  expect(bar().getByRole('slider', { name: 'Volume' })).toHaveProperty('value', '20');
  fireEvent.click(bar().getByRole('button', { name: 'Mute' }));
  fireEvent.click(bar().getByRole('button', { name: 'Unmute' }));
  expect(storedVolume()).toEqual({ level: 0.2, isMuted: false });

  act(() => storeVolume({ level: 0.2, isMuted: true }));
  expect(bar().getByRole('button', { name: 'Unmute' })).toBeTruthy();
});
