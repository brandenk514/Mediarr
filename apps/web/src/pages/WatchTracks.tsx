import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/Button';
import { CheckIcon } from '../components/player-icons';
import { audioLabels, subtitleLabels } from '../lib/track-labels';
import type { VideoState } from '../lib/video-player';

const STEP_MS = 500;

function Choices<Value extends string | number | null>({
  title,
  options,
  value,
  hasFocus = false,
  onPick,
}: {
  title: string;
  options: { value: Value; label: string }[];
  value: Value;
  /** When the menu opens. */
  hasFocus?: boolean;
  onPick: (value: Value) => void;
}) {
  const name = useId();
  return (
    <fieldset className="min-w-0">
      <legend className="px-3 pb-2 text-[15px] font-semibold text-ink-soft">{title}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-md px-3 py-1.5 has-checked:bg-control has-checked:font-semibold hover:bg-control has-focus-visible:outline-3 has-focus-visible:-outline-offset-3 has-focus-visible:outline-ink"
        >
          <input
            type="radio"
            name={name}
            className="sr-only"
            checked={option.value === value}
            autoFocus={hasFocus && option.value === value}
            onChange={() => onPick(option.value)}
          />
          <span className="min-w-0 leading-tight wrap-anywhere">{option.label}</span>
          {option.value === value && <CheckIcon />}
        </label>
      ))}
    </fieldset>
  );
}

/** Subtitles, audio, and when the subtitles come (#611). */
export function WatchTracks({
  id,
  state,
  onSubtitles,
  onAudio,
  onShift,
}: {
  id: string;
  state: VideoState;
  onSubtitles: (id: string | null) => void;
  onAudio: (index: number) => void;
  onShift: (ms: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const { audio, subtitles, selection, subtitleDelayMs, subtitlesFailed } = state;
  const audioNames = audioLabels(audio, t, i18n.language);
  const subtitleNames = subtitleLabels(subtitles, t, i18n.language);
  const shownId = selection.subtitles ?? selection.forcedSubtitles;
  // Those that are part of the picture come when they come.
  const canShift = subtitles.some((track) => track.id === shownId && !track.isPicture);
  const seconds = (Math.abs(subtitleDelayMs) / 1000).toLocaleString(i18n.language);
  let timing = t('play.inTime');
  if (subtitleDelayMs > 0) timing = t('play.later', { seconds });
  else if (subtitleDelayMs < 0) timing = t('play.earlier', { seconds });
  const step = (STEP_MS / 1000).toLocaleString(i18n.language);

  return (
    <div
      id={id}
      role="group"
      aria-label={t('play.tracks')}
      className="absolute right-0 bottom-full z-1 mb-3 max-h-[calc(100dvh-13rem)] w-[min(460px,calc(100vw-28px))] overflow-y-auto rounded-[10px] bg-surface px-2.5 py-4 shadow-[0_18px_50px_rgba(0,0,0,.7)]"
    >
      <div className="grid grid-cols-2 gap-2">
        <Choices
          title={t('play.subtitles')}
          options={[
            { value: null, label: t('play.subtitlesOff') },
            ...subtitles.map((track, index) => ({ value: track.id, label: subtitleNames.at(index)! })),
          ]}
          value={selection.subtitles}
          hasFocus
          onPick={onSubtitles}
        />
        {audio.length > 0 && (
          <Choices
            title={t('play.audio')}
            options={audio.map((track, index) => ({ value: track.index, label: audioNames.at(index)! }))}
            value={selection.audio}
            onPick={(index) => index !== null && onAudio(index)}
          />
        )}
      </div>
      <p role="status" className="px-3 text-[15px]">
        {subtitlesFailed && <span className="block pt-3">{t('play.subtitlesFailed')}</span>}
      </p>
      {canShift && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 border-t border-control px-3 pt-3.5">
          <div>
            <p className="font-semibold">{t('play.timing')}</p>
            <p role="status" className="text-[15px] text-ink-soft">
              {timing}
            </p>
          </div>
          <div className="flex gap-2.5">
            <Button aria-label={t('play.showEarlier', { seconds: step })} onClick={() => onShift(-STEP_MS)}>
              {t('play.minusSeconds', { seconds: step })}
            </Button>
            <Button aria-label={t('play.showLater', { seconds: step })} onClick={() => onShift(STEP_MS)}>
              {t('play.plusSeconds', { seconds: step })}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The text on the picture, above the controls while they are there. */
export function SubtitleText({ state, isRaised }: { state: VideoState; isRaised: boolean }) {
  const { subtitleTexts, subtitles, selection } = state;
  if (subtitleTexts.length === 0) return null;
  const shownId = selection.subtitles ?? selection.forcedSubtitles;
  const language = subtitles.find(({ id }) => id === shownId)?.language;
  return (
    <div
      data-testid="subtitles"
      lang={language ?? undefined}
      className={`pointer-events-none absolute inset-x-0 flex flex-col items-center gap-1 px-[clamp(14px,5vw,80px)] text-center text-[clamp(18px,min(2vw,4vh),56px)] leading-snug ${
        isRaised ? 'bottom-37 max-sm:bottom-48' : 'bottom-[5%]'
      }`}
    >
      {subtitleTexts.map((text, index) => (
        <p
          key={`${index} ${text}`}
          dir="auto"
          className="max-w-[44em] rounded-sm bg-black/75 px-3 py-1 whitespace-pre-line wrap-anywhere"
        >
          {text}
        </p>
      ))}
    </div>
  );
}
