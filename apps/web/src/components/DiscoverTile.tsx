import { useTranslation } from 'react-i18next';
import type { DiscoverTitleDto } from '@mediarr/shared';
import { captionText, discoverAddress, isNew, statusText } from '../lib/discover';
import { PosterTile } from './PosterTile';
import { RequestControl } from './RequestButton';

/** A title from TMDB (#342). Below it is the Request button, or that the library has it already. */
export function DiscoverTile({
  title,
  note,
}: {
  title: DiscoverTitleDto;
  /** A line below the caption, such as the role someone had in it. */
  note?: string | null;
}) {
  const { t, i18n } = useTranslation();
  const { status } = title;
  const hasFiles = status === 'available' || status === 'partly_available';
  return (
    <PosterTile
      kind={title.type}
      shape="wide"
      title={title.title}
      artwork={title.backdropUrl}
      poster={title.posterUrl}
      to={discoverAddress(title)}
      caption={captionText(t, i18n.language, title)}
      captionHasKind
      dimmed={!isNew(title) && !hasFiles}
      action={
        <div className="space-y-1 text-sm">
          {note && <p className="px-0.5 wrap-anywhere text-ink-soft">{note}</p>}
          {isNew(title) ? (
            <RequestControl title={title} />
          ) : (
            <p className={`px-0.5 font-semibold ${hasFiles ? 'text-good' : 'text-ink-soft'}`}>
              {statusText(t, status)}
            </p>
          )}
        </div>
      }
    />
  );
}
