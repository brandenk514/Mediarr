import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAudio, useAudioState } from '../lib/audio';
import type { AudioItem, AudioPlayer, AudioState } from '../lib/audio-player';
import { canSetVolume, type Volume } from '../lib/device-volume';
import { isWorthRetrying } from '../lib/error-text';
import { useModalDialog } from '../lib/modal-dialog';
import { clockText } from '../lib/play-time';
import { ArtworkImage } from './ArtworkImage';
import { audioNotice } from './AudioBar';
import { AudioItemButton } from './AudioItemButton';
import { Button, IconButton } from './Button';
import {
  NextIcon,
  PauseIcon,
  PlayingIcon,
  PreviousIcon,
  RepeatIcon,
  ShrinkIcon,
  ShuffleIcon,
  SoundIcon,
} from './player-icons';
import { INITIAL_CLASS } from './PosterTile';
import { SeekSlider, useSeek } from './SeekSlider';
import { ToastOutlet } from './Toast';

const BUTTON = 'size-12! rounded-lg! hover:bg-control!';

function Position({ state, player }: { state: AudioState; player: AudioPlayer }) {
  const durationMs = state.durationMs ?? 0;
  const { shownMs, moveTo } = useSeek(state.positionMs, durationMs, player.seek);
  return (
    <div>
      <SeekSlider positionMs={shownMs} durationMs={durationMs} onMove={moveTo} className="block w-full" />
      <div
        aria-hidden="true"
        className="flex justify-between text-[15px] text-ink-soft tabular-nums"
      >
        <span>{clockText(shownMs)}</span>
        <span>{clockText(durationMs)}</span>
      </div>
    </div>
  );
}

function VolumeControl({ volume, player }: { volume: Volume; player: AudioPlayer }) {
  const { t } = useTranslation();
  const [canChange] = useState(() => canSetVolume(new Audio()));
  const { level, isMuted } = volume;
  const percent = isMuted ? 0 : Math.round(level * 100);
  return (
    <div className="flex items-center gap-2">
      <IconButton
        label={isMuted ? t('play.unmute') : t('play.mute')}
        // Unmuting at zero would change nothing that anyone can hear.
        onClick={() => player.setVolume({ level: level === 0 ? 0.5 : level, isMuted: !isMuted })}
        className={BUTTON}
      >
        <SoundIcon isMuted={isMuted} />
      </IconButton>
      {canChange && (
        <input
          type="range"
          aria-label={t('play.volume')}
          aria-valuetext={t('play.volumeOf', { percent })}
          min={0}
          max={100}
          step={5}
          value={percent}
          onChange={(event) => {
            const next = Number(event.target.value) / 100;
            player.setVolume({ level: next, isMuted: next === 0 });
          }}
          className="h-8 min-w-0 flex-1 cursor-pointer accent-white"
        />
      )}
    </div>
  );
}

/**
 * Scrolls the list to the row. `scrollIntoView` would scroll the whole player as
 * well, and take the controls out of view.
 */
function showInList(row: HTMLElement): void {
  const list = row.parentElement;
  if (list === null) return;
  const { top, bottom } = row.getBoundingClientRect();
  const box = list.getBoundingClientRect();
  if (top < box.top) list.scrollTop -= box.top - top;
  else if (bottom > box.bottom) list.scrollTop += bottom - box.bottom;
}

function ItemRow({
  item,
  isCurrent,
  isBroken,
  onPlay,
}: {
  item: AudioItem;
  isCurrent: boolean;
  isBroken: boolean;
  onPlay: () => void;
}) {
  const { t } = useTranslation();
  const rowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (isCurrent && rowRef.current) showInList(rowRef.current);
  }, [isCurrent]);
  const { number, name, durationMs, canPlay, title } = item;
  return (
    <li
      ref={rowRef}
      className={`relative flex min-h-12.5 items-center gap-4 rounded-md px-3 py-1.5 text-[17px] ${
        isCurrent ? 'bg-field' : canPlay ? 'hover:bg-field/60' : ''
      }`}
    >
      <span className="w-6.5 shrink-0 text-center text-ink-muted tabular-nums">{number}</span>
      <span className="min-w-0 flex-1 font-semibold wrap-anywhere">
        {canPlay ? (
          <AudioItemButton id={title.id} name={name} onPlay={onPlay} />
        ) : (
          <span className="text-ink-muted">{name}</span>
        )}
      </span>
      {(!canPlay || isBroken) && (
        <span className="text-[15px] text-accent-ink">
          {canPlay ? t('listen.broken') : t('album.tracks.noFile')}
        </span>
      )}
      <span className="text-[15px] text-ink-muted tabular-nums">
        {durationMs !== null && clockText(durationMs)}
      </span>
    </li>
  );
}

/** The music player over the whole window (#613): cover, controls and the list. */
export function AudioFull({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const playRef = useRef<HTMLButtonElement>(null);
  const player = useAudio()?.player;
  const state = useAudioState((all) => all);
  const modal = useModalDialog(dialogRef, {
    onClose,
    focusOnOpen: () => playRef.current?.focus(),
  });
  const list = state?.list;
  const item = list?.items[state?.index ?? 0];
  if (!player || !state || !list || !item) return null;
  const { isPlaying, isShuffled, isRepeating } = state;
  const notice = audioNotice(t, state);
  const isFailed = state.phase === 'failed';

  return (
    <dialog
      ref={dialogRef}
      aria-label={t('listen.player')}
      {...modal}
      data-fills-window
      className="fixed inset-0 size-full max-h-none max-w-none overflow-y-auto overscroll-contain bg-canvas text-base text-ink"
    >
      <div className="px-[clamp(10px,2.4vw,32px)] py-4.5">
        <IconButton label={t('listen.shrink')} onClick={onClose} className={BUTTON}>
          <ShrinkIcon />
        </IconButton>
      </div>
      <div className="mx-auto grid max-w-[1180px] gap-x-[clamp(32px,6vw,84px)] gap-y-11 px-[clamp(16px,4vw,40px)] pt-2 pb-15 lg:grid-cols-[minmax(0,460px)_minmax(0,1fr)]">
        <div className="mx-auto w-full max-w-[460px] min-w-0 space-y-5">
          <div className="mx-auto aspect-square w-full overflow-hidden rounded-md max-lg:max-w-[min(100%,45dvh)]">
            <ArtworkImage
              src={list.artwork}
              name={list.name}
              fallbackClassName={INITIAL_CLASS}
            />
          </div>
          <div>
            <h1 className="text-3xl leading-tight font-bold tracking-[-0.025em] wrap-anywhere">
              {item.name}
            </h1>
            <p className="mt-1.5 text-[17px] text-ink-soft wrap-anywhere">
              {t('listen.byline', { creator: list.creator, album: list.name })}
            </p>
          </div>
          <Position key={item.title.id} state={state} player={player} />
          <div className="flex items-center justify-between">
            <IconButton
              label={t('listen.shuffle')}
              aria-pressed={isShuffled}
              onClick={() => player.setShuffled(!isShuffled)}
              className={`${BUTTON} ${isShuffled ? 'text-accent!' : 'text-ink-soft!'}`}
            >
              <ShuffleIcon />
            </IconButton>
            <IconButton label={t('listen.previous')} onClick={player.previous} className={BUTTON}>
              <PreviousIcon />
            </IconButton>
            <IconButton
              ref={playRef}
              label={isPlaying ? t('play.pause') : t('play.play')}
              onClick={player.toggle}
              className="size-17! bg-play text-on-play! hover:bg-ink-soft!"
            >
              {isPlaying ? <PauseIcon /> : <PlayingIcon />}
            </IconButton>
            <IconButton
              label={t('listen.next')}
              aria-disabled={!state.hasNext}
              onClick={player.next}
              className={BUTTON}
            >
              <NextIcon />
            </IconButton>
            <IconButton
              label={t('listen.repeat')}
              aria-pressed={isRepeating}
              onClick={() => player.setRepeating(!isRepeating)}
              className={`${BUTTON} ${isRepeating ? 'text-accent!' : 'text-ink-soft!'}`}
            >
              <RepeatIcon />
            </IconButton>
          </div>
          {isFailed && (
            <div role="alert" className="space-y-3 rounded-lg bg-problem-surface px-4.5 py-4">
              <p>{notice}</p>
              {isWorthRetrying(state.error) && (
                <Button
                  onClick={() => {
                    // The button goes away with the message.
                    playRef.current?.focus();
                    player.play();
                  }}
                >
                  {t('play.retry')}
                </Button>
              )}
            </div>
          )}
          {!isFailed && notice !== null && (
            <p role="status" className="text-center text-[15px] text-ink-soft">
              {notice}
            </p>
          )}
          <VolumeControl volume={state.volume} player={player} />
        </div>
        <section className="min-w-0">
          <h2 className="mb-2.5 text-[22px] leading-tight font-bold tracking-[-0.015em] wrap-anywhere">
            {list.name}
          </h2>
          {/* Beside the controls it scrolls by itself; below them, with the player. */}
          <ul className="lg:max-h-[max(16rem,calc(100dvh-12rem))] lg:overflow-y-auto">
            {list.items.map((each, index) => (
              <ItemRow
                key={each.title.id}
                item={each}
                isCurrent={index === state.index}
                isBroken={state.broken.has(each.title.id)}
                onPlay={() => player.start(list, index)}
              />
            ))}
          </ul>
        </section>
      </div>
      <ToastOutlet />
    </dialog>
  );
}
