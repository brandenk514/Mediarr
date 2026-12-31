import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { RequestButton } from '../components/RequestButton';
import { TitlePopUp } from '../components/TitlePopUp';
import { statusText, useShownKinds, type WorkType } from '../lib/discover';
import { useTitleRequest } from '../lib/requests';
import { kindText, titleAddress } from '../lib/titles';
import { creatorAddress, creatorNames, useWork, workKindText } from '../lib/works';

/** The pop-up of an album or a book that is not in the library, at /discover/album/:id and /discover/book/:id (#616). */
export default function DiscoverWork({
  type,
  onUnknown,
}: {
  type: WorkType;
  onUnknown: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const { state } = useLocation() as { state: unknown };
  const query = useWork(type, id);
  // As for movies: only a fresh answer may lead to the library.
  const isFresh = query.isFetchedAfterMount && query.isSuccess;
  const work = isFresh || query.data?.libraryId === null ? query.data : undefined;
  const { requestedText } = useTitleRequest(work);

  const isHidden = useShownKinds()?.includes(type) === false;
  useEffect(() => {
    if (isHidden) onUnknown();
  }, [isHidden, onUnknown]);
  if (isHidden) return null;
  if (work && work.libraryId !== null) {
    return <Navigate to={titleAddress(type, work.libraryId)} state={state} replace />;
  }

  const maker = work?.creators[0];
  const isAlbum = type === 'album';
  return (
    <TitlePopUp
      key={`${type} ${id}`}
      kind={kindText(t, type, null)}
      title={
        work && {
          title: work.title,
          cover: work.posterUrl,
          shape: isAlbum ? 'square' : 'book',
          action: <RequestButton title={work} look="main" />,
          status: requestedText ?? statusText(t, work.status),
          overview: null,
          facts: [creatorNames(work), workKindText(t, i18n.language, work), work.note],
          creator: maker && { name: maker.name, to: creatorAddress(type, maker.id) },
        }
      }
      query={query}
      loadingText={isAlbum ? t('works.albumLoading') : t('works.bookLoading')}
      errorText={isAlbum ? t('works.albumError') : t('works.bookError')}
      onUnknown={onUnknown}
    >
      {null}
    </TitlePopUp>
  );
}
