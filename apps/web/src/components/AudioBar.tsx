import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useAudio, useAudioState } from '../lib/audio';
import type { AudioPlayer, AudioState } from '../lib/audio-player';
import { listenErrorText } from '../lib/error-text';
import { clockText } from '../lib/play-time';
import { giveFocusBack } from '../lib/toast';
import { ArtworkImage } from './ArtworkImage';
import { IconButton } from './Button';
import { CloseIcon } from './icons';
import { NextIcon, PauseIcon, PlayingIcon, PreviousIcon } from './player-icons';
import { SMALL_INITIAL_CLASS } from './PosterTile';
import { ProgressTrack } from './ProgressBar';
import { SeekSlider, useSeek } from './SeekSlider';
import { VolumeControl } from './VolumeControl';

const BAR_BUTTON = 'size-12! rounded-lg! hover:bg-control!';

/** What is in the way of playing, if anything. */
export function audioNotice(t: TFunction, state: AudioState): string | null {
  if (state.phase === 'failed') return listenErrorText(t, state.error);
  if (state.phase === 'reconnecting') return t('play.reconnecting');
  if (state.isPlaying && (state.phase === 'loading' || state.isWaiting)) return t('play.loading');
  return null;
}

/** Give it the item's id as its `key`: a seek must not end up in the next one. */
function BarPosition({ state, player }: { state: AudioState; player: AudioPlayer }) {
  const durationMs = state.durationMs ?? 0;
  const { shownMs, moveTo } = useSeek(state.positionMs, durationMs, player.seek);
  return (
    <>
      <div className="flex min-w-0 flex-[1.4] items-center gap-3 text-[15px] text-ink-soft tabular-nums max-sm:hidden">
        <span aria-hidden="true">{clockText(shownMs)}</span>
        <SeekSlider positionMs={shownMs} durationMs={durationMs} onMove={moveTo} className="flex-1" />
        <span aria-hidden="true">{clockText(durationMs)}</span>
      </div>
      {/* A phone has no room for the slider, which is in the large player. */}
      <span className="absolute inset-x-0 top-0 sm:hidden">
        <ProgressTrack percent={durationMs === 0 ? 0 : (shownMs / durationMs) * 100} />
      </span>
    </>
  );
}

function Bar({ state, player, open }: { state: AudioState; player: AudioPlayer; open: () => void }) {
  const { t } = useTranslation();
  const { list, index, isPlaying } = state;
  const item = list?.items[index]; // eslint-disable-line security/detect-object-injection -- a number of our own
  if (!list || !item) return null;
  const notice = audioNotice(t, state);
  return (
    <section
      aria-label={t('listen.bar')}
      className="fixed inset-x-0 bottom-0 z-20 flex h-(--audio-bar) items-center gap-[clamp(10px,2.4vw,32px)] bg-surface px-gutter text-base text-ink shadow-[0_-10px_30px_rgba(0,0,0,.5)]"
    >
      <button
        type="button"
        onClick={open}
        className="flex min-h-14 min-w-0 flex-1 cursor-pointer items-center gap-3.5 rounded-md text-left"
      >
        <span className="sr-only">{t('listen.open')}</span>
        <span className="size-14 shrink-0 overflow-hidden rounded-md max-sm:size-11">
          <ArtworkImage
            src={list.artwork}
            name={list.name}
            fallbackClassName={SMALL_INITIAL_CLASS}
          />
        </span>
        <span className="min-w-0 leading-snug">
          <span className="block truncate font-semibold">{item.name}</span>
          <span
            className={`block text-[15px] ${
              state.phase === 'failed' ? 'line-clamp-2 leading-tight text-problem' : 'truncate text-ink-soft'
            }`}
          >
            {notice ?? t('listen.byline', { creator: list.creator, album: list.name })}
          </span>
        </span>
      </button>
      <div className="flex shrink-0 items-center">
        <IconButton
          label={t('listen.previous')}
          onClick={player.previous}
          className={`${BAR_BUTTON} max-sm:hidden`}
        >
          <PreviousIcon />
        </IconButton>
        <IconButton
          label={isPlaying ? t('play.pause') : t('play.play')}
          onClick={player.toggle}
          className={BAR_BUTTON}
        >
          {isPlaying ? <PauseIcon /> : <PlayingIcon />}
        </IconButton>
        <IconButton
          label={t('listen.next')}
          aria-disabled={!state.hasNext}
          onClick={player.next}
          className={BAR_BUTTON}
        >
          <NextIcon />
        </IconButton>
      </div>
      <BarPosition key={item.title.id} state={state} player={player} />
      {/* Narrower windows have no room for it; it is in the large player, too. */}
      <VolumeControl
        volume={state.volume}
        player={player}
        className="w-40 shrink-0 max-lg:hidden"
      />
      <IconButton
        label={t('listen.stop')}
        onClick={(event) => {
          // The bar goes away with its button.
          giveFocusBack('', event.currentTarget.closest('dialog'));
          player.stop();
        }}
        className={`${BAR_BUTTON} max-sm:-mr-3`}
      >
        <CloseIcon />
      </IconButton>
    </section>
  );
}

/**
 * The music that plays, at the bottom of every page (#613). Every dialog has a
 * bar as well: while one is open, nothing outside it can be used. They lie
 * exactly on top of each other. `--audio-bar` in index.css is their height.
 */
export function AudioBar() {
  const audio = useAudio();
  const state = useAudioState((all) => all);
  if (audio === null || !state?.list) return null;
  return <Bar state={state} player={audio.player} open={audio.open} />;
}
