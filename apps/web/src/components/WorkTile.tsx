import { useTranslation } from 'react-i18next';
import type { DiscoverWorkDto } from '@mediarr/shared';
import { isNew, statusText } from '../lib/discover';
import { KIND_SHAPE } from '../lib/titles';
import { creatorNames, workAddress, workKindText } from '../lib/works';
import { PosterTile } from './PosterTile';
import { RequestControl } from './RequestButton';

/** An album or a book from its provider (#616), with the Request button or that the library has it. */
export function WorkTile({
  work,
  withCreator = false,
}: {
  work: DiscoverWorkDto;
  /** Where the page doesn't say who made it. */
  withCreator?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { type, title, posterUrl, status, note } = work;
  const hasFiles = status === 'available' || status === 'partly_available';
  const kind = workKindText(t, i18n.language, work);
  // The note tells it apart from another one of the same name.
  const parts = [withCreator ? creatorNames(work) : null, kind, note];
  return (
    <PosterTile
      kind={type}
      shape={KIND_SHAPE[type]}
      title={title}
      artwork={posterUrl}
      to={workAddress(work)}
      caption={parts.filter((part) => part !== null).join(' · ')}
      captionHasKind
      dimmed={!isNew(work) && !hasFiles}
      action={
        <div className="text-sm">
          {isNew(work) ? (
            <RequestControl title={work} />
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
