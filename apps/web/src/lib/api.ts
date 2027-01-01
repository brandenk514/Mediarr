import type {
  LibraryMatchCheck,
  LibraryMatchDto,
  LibraryMatchRequest,
  ApiTokenDto,
  BackupListItemDto,
  BackupSchedule,
  BackupStatusDto,
  BookBookDetailDto,
  BookSendingDto,
  BookSendRequest,
  BookGrabDto,
  BookGrabListResponse,
  BookGrabRequest,
  BookLibraryDetailDto,
  BookLibraryListResponse,
  BookListResponse,
  BookNamingDto,
  BookNamingPreviewDto,
  BookQualityProfileDto,
  BookQualityProfileRequest,
  BookWantedResponse,
  ChangePasswordRequest,
  CalendarResponse,
  ChangeRoleRequest,
  ClientDownloadDto,
  CreateApiTokenRequest,
  CreateApiTokenResponse,
  CreateMediaRequest,
  CreateMediaRequestResponse,
  CreateUserRequest,
  DiscoverBrowseDto,
  DiscoverCollectionDto,
  DiscoverCreatorDetailDto,
  DiscoverCreditsDto,
  DiscoverEpisodesDto,
  DiscoverGenresDto,
  DiscoverNamedDto,
  DiscoverNamesDto,
  DiscoverPageDto,
  DiscoverPersonDetailDto,
  DiscoverPreferences,
  DiscoverPreferencesDto,
  DiscoverRatingsDto,
  DiscoverSearchDto,
  DiscoverServicesDto,
  DiscoverSettings,
  DiscoverTitleDetailDto,
  DiscoverTitleType,
  DiscoverWorkDto,
  DiscoverWorkSearchDto,
  DiscoverWorkType,
  DownloadAcquisitionDefaults,
  DownloadAcquisitionDefaultsRequest,
  DownloadClientDto,
  DownloadClientRequest,
  DownloadClientTestResult,
  DownloadImportDto,
  DownloadImportListResponse,
  DownloadImportRunning,
  DownloadImportSettings,
  DownloadImportSettingsRequest,
  EmailSettingsRequest,
  EmailSettingsResponse,
  EmailTestResult,
  EpisodeNamingDto,
  EreaderDto,
  EreaderRequest,
  EreadersDto,
  EpisodeNamingPreviewDto,
  HardwareStatusDto,
  HardwareTestRequest,
  HardwareTestResult,
  HealthResponse,
  HomeResponseDto,
  IndexerDefinitionDto,
  IndexerDto,
  IndexerRequest,
  IndexerSearchResponse,
  IndexerSolverDto,
  IndexerTestResult,
  ListQuery,
  LibraryScanListResponse,
  LibraryScanRequest,
  LibraryScanSettings,
  LibraryScanStartedResponse,
  LoginRequest,
  MediaRequestDto,
  MediaRequestListDto,
  MediaRequestListQuery,
  ModuleDto,
  ModuleVisibilityRequest,
  ModuleVisibilityResponse,
  MusicAlbumDetailDto,
  MusicAlbumListResponse,
  MusicGrabDto,
  MusicGrabListResponse,
  MusicGrabRequest,
  MusicLibraryDetailDto,
  MusicLibraryListResponse,
  MusicNamingDto,
  MusicNamingPreviewDto,
  MusicQualityProfileDto,
  MusicQualityProfileRequest,
  MusicWantedResponse,
  MovieGrabDto,
  MovieGrabListResponse,
  MovieGrabRequest,
  MovieCollectionSummaryDto,
  MovieLibraryDetailDto,
  MovieMissingResponse,
  MovieLibraryListResponse,
  MovieMetadataSearchHit,
  MovieNamingDto,
  MovieNamingPreviewDto,
  MovieQualityProfileDto,
  MovieWantedResponse,
  PlaybackCuesDto,
  PlaybackNextEpisodeDto,
  PlaybackPreferences,
  PlaybackSessionDto,
  PlaybackSettings,
  PlaybackStartRequest,
  ProgressLookupDto,
  ProgressNotInterestedRequest,
  ProgressPlayedRequest,
  ProgressReportRequest,
  ProgressReportResponseDto,
  ProgressSeriesDto,
  ProgressTitleDto,
  ProgressTitleType,
  ProgressUndoDto,
  QualityProfileRequest,
  ReadingBookDto,
  ReadingPreferences,
  RootFolderCheckRequest,
  RootFolderCheckResponse,
  RootFolderDto,
  RootFolderModule,
  RootFolderRequest,
  SearchResponseDto,
  SetUserPasswordRequest,
  SharedEreaderDto,
  SharedEreaderRequest,
  StatsHistoryResponseDto,
  StatsModuleStatsDto,
  StatsOverviewResponseDto,
  StartedJobDto,
  TvGrabDto,
  TvGrabListResponse,
  TvGrabRequest,
  TvMetadataSearchHit,
  TvMissingResponse,
  TvWantedResponse,
  TvQualityProfileDto,
  TvSeriesListResponse,
  TvSeriesSeasonDto,
  TvSeriesSummaryDto,
  UserDto,
  WantedGetAllRequest,
  WantedGetAllResponse,
  WantedGetDto,
  WantedGetListResponse,
  WantedGetRequest,
  WatchlistAddResponse,
  WatchlistDto,
  WatchlistIdsDto,
  WatchlistRemoveResponse,
  WatchlistTitle,
  WantedModule,
  MatchFilesRequest,
  MatchFilesResponse,
  TitleChoicesDto,
  TitleFilesDto,
  TitleFilesQuery,
  UnmatchedList,
  UnmatchedListDto,
} from '@mediarr/shared';
import { noteServerDate } from './server-clock';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    readonly retryAfterSeconds?: number,
  ) {
    super(`API error ${status}`);
    this.name = 'ApiError';
  }
}

type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

/**
 * Subscribe to API calls the server refused for lack of a live session. The
 * session check itself (/auth/me) does not notify: its caller reads the 401.
 */
export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

const ME_PATH = '/api/v1/auth/me';

/**
 * True for the session check's 401. A 401 alone is not enough: a wrong
 * password (login, change-password) answers 401 invalid_credentials.
 */
function isMissingSession(error: ApiError): boolean {
  const code = (error.body as { error?: unknown } | null)?.error;
  return error.status === 401 && code === 'unauthenticated';
}

function parseRetryAfterSeconds(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds);
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) {
    const remaining = Math.ceil((dateMs - Date.now()) / 1000);
    return remaining > 0 ? remaining : undefined;
  }
  return undefined;
}

async function requestFile(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(path, { credentials: 'include', ...init });
  noteServerDate(res.headers?.get('Date'));
  if (!res.ok) {
    const error = new ApiError(
      res.status,
      await res.json().catch(() => null),
      parseRetryAfterSeconds(res.headers?.get('Retry-After') ?? null),
    );
    if (isMissingSession(error) && path !== ME_PATH) {
      for (const listener of unauthorizedListeners) listener();
    }
    throw error;
  }
  return res;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await requestFile(path, {
    headers: { 'Content-Type': 'application/json', ...init?.headers },
    ...init,
  });
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function bookFileAddress(editionId: string): string {
  return `/api/v1/reading/editions/${encodeURIComponent(editionId)}/file`;
}

/** Search and paging for the library, missing and wanted lists (#395). */
function listParams({ q, limit, offset }: ListQuery): string {
  const params = new URLSearchParams();
  if (q !== undefined) params.set('q', q);
  if (limit !== undefined) params.set('limit', String(limit));
  if (offset !== undefined) params.set('offset', String(offset));
  return params.size === 0 ? '' : `?${params}`;
}

function discoverPath(
  path: string,
  query: Record<string, string | number | boolean | undefined> = {},
): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) params.set(name, String(value));
  }
  const search = params.toString();
  return `/api/v1/modules/discover/${path}${search && `?${search}`}`;
}

export const api = {
  health: () => request<HealthResponse>('/api/v1/health'),
  /** Everything on Home (#587). */
  home: () => request<HomeResponseDto>('/api/v1/home'),
  /** The titles in the library that match, of every kind (#588). */
  search: (q: string, signal?: AbortSignal) =>
    request<SearchResponseDto>(`/api/v1/search?${new URLSearchParams({ q })}`, { signal }),
  /** Titles from TMDB, in the library or not (#341). Without a type, movies and series. */
  discoverTrending: (type?: DiscoverTitleType, page = 1, hideInLibrary?: boolean) =>
    request<DiscoverPageDto>(discoverPath('trending', { type, page, hideInLibrary })),
  discoverUpcoming: (type?: DiscoverTitleType, page = 1) =>
    request<DiscoverPageDto>(discoverPath('upcoming', { type, page })),
  /** The titles that match all filters (#523), with their names and values as text. */
  discoverBrowse: (
    type: DiscoverTitleType,
    filters: Record<string, string> = {},
    page = 1,
    hideInLibrary?: boolean,
  ) =>
    request<DiscoverBrowseDto>(
      discoverPath('browse', { type, ...filters, page, hideInLibrary }),
    ),
  discoverServices: (type: DiscoverTitleType) =>
    request<DiscoverServicesDto>(discoverPath('services', { type })),
  discoverRatings: () => request<DiscoverRatingsDto>(discoverPath('ratings')),
  discoverKeywords: (q: string) => request<DiscoverNamesDto>(discoverPath('keywords', { q })),
  discoverStudios: (q: string) => request<DiscoverNamesDto>(discoverPath('studios', { q })),
  discoverKeyword: (id: number) => request<DiscoverNamedDto>(discoverPath(`keywords/${id}`)),
  discoverStudio: (id: number) => request<DiscoverNamedDto>(discoverPath(`studios/${id}`)),
  discoverNetwork: (id: number) => request<DiscoverNamedDto>(discoverPath(`networks/${id}`)),
  discoverSearch: (q: string, signal?: AbortSignal) =>
    request<DiscoverSearchDto>(discoverPath('search', { q }), { signal }),
  /** Albums from MusicBrainz or books from OpenLibrary, and who made them (#616). */
  discoverWorkSearch: (type: DiscoverWorkType, q: string, signal?: AbortSignal) =>
    request<DiscoverWorkSearchDto>(discoverPath(`works/${type}/search`, { q }), { signal }),
  discoverWork: (type: DiscoverWorkType, id: string) =>
    request<DiscoverWorkDto>(discoverPath(`works/${type}/${encodeURIComponent(id)}`)),
  /** The artist of albums, or the author of books. */
  discoverCreator: (type: DiscoverWorkType, id: string) =>
    request<DiscoverCreatorDetailDto>(
      discoverPath(`works/${type}/creators/${encodeURIComponent(id)}`),
    ),
  discoverGenres: () => request<DiscoverGenresDto>(discoverPath('genres')),
  discoverTitle: (type: DiscoverTitleType, tmdbId: string) =>
    request<DiscoverTitleDetailDto>(
      discoverPath(`titles/${type}/${encodeURIComponent(tmdbId)}`),
    ),
  /** Everyone who worked on a title (#524). */
  discoverCredits: (type: DiscoverTitleType, tmdbId: string) =>
    request<DiscoverCreditsDto>(
      discoverPath(`titles/${type}/${encodeURIComponent(tmdbId)}/credits`),
    ),
  discoverSeason: (tmdbId: number, seasonNumber: number) =>
    request<DiscoverEpisodesDto>(
      discoverPath(`titles/series/${tmdbId}/seasons/${seasonNumber}`),
    ),
  discoverPerson: (tmdbId: string) =>
    request<DiscoverPersonDetailDto>(discoverPath(`people/${encodeURIComponent(tmdbId)}`)),
  discoverCollection: (tmdbId: string) =>
    request<DiscoverCollectionDto>(discoverPath(`collections/${encodeURIComponent(tmdbId)}`)),
  /** What Discover shows (#522): for everyone, by an admin, and for oneself. */
  discoverSettings: () => request<DiscoverSettings>('/api/v1/discover/settings'),
  setDiscoverSettings: (body: DiscoverSettings) =>
    request<DiscoverSettings>('/api/v1/discover/settings', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  discoverPreferences: () => request<DiscoverPreferencesDto>('/api/v1/discover/preferences'),
  setDiscoverPreferences: (body: DiscoverPreferences) =>
    request<DiscoverPreferencesDto>('/api/v1/discover/preferences', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  me: () => request<{ user: UserDto }>(ME_PATH),
  login: (body: LoginRequest) =>
    request<{ user: UserDto }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logout: () => request<void>('/api/v1/auth/logout', { method: 'POST' }),
  // Rotating the password invalidates every other session server-side; the
  // caller's own session is re-stamped and stays signed in.
  changePassword: (body: ChangePasswordRequest) =>
    request<void>('/api/v1/auth/password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  // API tokens (M16, issue #221) — the bearer credentials agents use for the
  // MCP endpoint and the REST API. "all" is the admin oversight listing; the
  // plaintext token is returned exactly once, in the create response.
  apiTokens: (scope?: 'own' | 'all') =>
    request<ApiTokenDto[]>(
      scope === 'all' ? '/api/v1/auth/tokens?scope=all' : '/api/v1/auth/tokens',
    ),
  createApiToken: (body: CreateApiTokenRequest) =>
    request<CreateApiTokenResponse>('/api/v1/auth/tokens', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  revokeApiToken: (id: string) =>
    request<void>(`/api/v1/auth/tokens/${id}`, { method: 'DELETE' }),
  /** The titles that are being looked for, were grabbed, or failed lately (#595). */
  wantedGets: (module: WantedModule) =>
    request<WantedGetListResponse>(`/api/v1/wanted/${module}/gets`),
  getWanted: (module: WantedModule, id: string, body: WantedGetRequest) =>
    request<WantedGetDto>(`/api/v1/wanted/${module}/gets/${id}`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getAllWanted: (module: WantedModule, body: WantedGetAllRequest) =>
    request<WantedGetAllResponse>(`/api/v1/wanted/${module}/gets`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  users: () => request<UserDto[]>('/api/v1/users'),
  createUser: (body: CreateUserRequest) =>
    request<UserDto>('/api/v1/users', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  changeUserRole: (id: string, body: ChangeRoleRequest) =>
    request<UserDto>(`/api/v1/users/${id}/role`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  setUserPassword: (id: string, body: SetUserPasswordRequest) =>
    request<void>(`/api/v1/users/${id}/password`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteUser: (id: string) => request<void>(`/api/v1/users/${id}`, { method: 'DELETE' }),
  modules: () => request<ModuleDto[]>('/api/v1/modules'),
  // Module visibility (#166): the global hidden-module list — the web
  // filters its navigation and settings tabs from it.
  // The GET serves every signed-in user; the PUT is admin-only.
  moduleVisibility: () => request<ModuleVisibilityResponse>('/api/v1/modules/visibility'),
  setModuleVisibility: (body: ModuleVisibilityRequest) =>
    request<ModuleVisibilityResponse>('/api/v1/modules/visibility', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  rootFolders: () => request<RootFolderDto[]>('/api/v1/root-folders'),
  createRootFolder: (body: RootFolderRequest) =>
    request<RootFolderDto>('/api/v1/root-folders', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateRootFolder: (id: string, body: RootFolderRequest) =>
    request<RootFolderDto>(`/api/v1/root-folders/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  /** Whether the server can use a folder that is not saved yet (#645). */
  checkFolderPath: (body: RootFolderCheckRequest) =>
    request<RootFolderCheckResponse>('/api/v1/root-folders/check', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  checkRootFolder: (id: string) =>
    request<RootFolderDto>(`/api/v1/root-folders/${id}/check`, { method: 'POST' }),
  libraryScans: () => request<LibraryScanListResponse>('/api/v1/library-scans'),
  startLibraryScan: (body: LibraryScanRequest) =>
    request<LibraryScanStartedResponse>('/api/v1/library-scans', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  stopLibraryScan: (rootFolderId: string) =>
    request<void>(`/api/v1/library-scans/${rootFolderId}/stop`, { method: 'POST' }),
  confirmMissingFiles: (rootFolderId: string) =>
    request<LibraryScanStartedResponse>(`/api/v1/library-scans/${rootFolderId}/confirm-missing`, {
      method: 'POST',
    }),
  unmatchedFiles: (list: UnmatchedList) =>
    request<UnmatchedListDto>(`/api/v1/unmatched-files?${new URLSearchParams({ list })}`),
  titleGuesses: (body: { module: RootFolderModule; fileIds: string[] }) =>
    request<TitleChoicesDto>('/api/v1/unmatched-files/guesses', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  titleSearch: (body: { module: RootFolderModule; query: string; fileIds: string[] }) =>
    request<TitleChoicesDto>('/api/v1/unmatched-files/titles', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  matchFiles: (body: MatchFilesRequest) =>
    request<MatchFilesResponse>('/api/v1/unmatched-files/match', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  undoMatch: (fileIds: string[]) =>
    request<void>('/api/v1/unmatched-files/undo', {
      method: 'POST',
      body: JSON.stringify({ fileIds }),
    }),
  ignoreFiles: (fileIds: string[]) =>
    request<void>('/api/v1/unmatched-files/ignore', {
      method: 'POST',
      body: JSON.stringify({ fileIds }),
    }),
  stopIgnoringFiles: (fileIds: string[]) =>
    request<void>('/api/v1/unmatched-files/stop-ignoring', {
      method: 'POST',
      body: JSON.stringify({ fileIds }),
    }),
  titleFiles: ({ module, titleId }: TitleFilesQuery) =>
    request<TitleFilesDto>(`/api/v1/title-files?${new URLSearchParams({ module, titleId })}`),
  scanTitleFolder: (title: TitleFilesQuery) =>
    request<void>('/api/v1/title-files/scan', { method: 'POST', body: JSON.stringify(title) }),
  // Matching an older library to the media folders (#648).
  libraryMatch: () => request<LibraryMatchDto>('/api/v1/library-match'),
  checkLibraryMatch: () => request<LibraryMatchCheck>('/api/v1/library-match/check'),
  matchLibrary: (body: LibraryMatchRequest) =>
    request<LibraryMatchDto>('/api/v1/library-match', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  startSearches: () =>
    request<LibraryMatchDto>('/api/v1/library-match/start-searches', { method: 'POST' }),
  libraryScanSettings: () => request<LibraryScanSettings>('/api/v1/library-scans/settings'),
  setLibraryScanSettings: (body: LibraryScanSettings) =>
    request<LibraryScanSettings>('/api/v1/library-scans/settings', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteRootFolder: (id: string) =>
    request<void>(`/api/v1/root-folders/${id}`, { method: 'DELETE' }),
  // Indexer management (M4, issue #80). API keys are write-only: the DTO
  // never carries one, and an update that omits it keeps the stored key.
  indexers: () => request<IndexerDto[]>('/api/v1/indexers'),
  // Built-in scraper definitions (M17 slice D, #244): code-owned and
  // curated — a scraper indexer's definition picker lists these.
  indexerDefinitions: () =>
    request<IndexerDefinitionDto[]>('/api/v1/indexers/definitions'),
  createIndexer: (body: IndexerRequest) =>
    request<IndexerDto>('/api/v1/indexers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateIndexer: (id: string, body: IndexerRequest) =>
    request<IndexerDto>(`/api/v1/indexers/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteIndexer: (id: string) => request<void>(`/api/v1/indexers/${id}`, { method: 'DELETE' }),
  // The probe result is persisted server-side as the row's health.
  testIndexer: (id: string) =>
    request<IndexerTestResult>(`/api/v1/indexers/${id}/test`, { method: 'POST' }),
  // FlareSolverr solver settings (M17 slice E, #245): the optional
  // challenge-solving container for Cloudflare-protected indexers. A null
  // url disables the solver; every request then stays direct.
  indexerSolver: () => request<IndexerSolverDto>('/api/v1/indexers/solver'),
  updateIndexerSolver: (url: string | null) =>
    request<IndexerSolverDto>('/api/v1/indexers/solver', {
      method: 'PUT',
      body: JSON.stringify({ url }),
    }),
  // Download-client management (M10, issue #33): admin-only torrent-client
  // configuration. Passwords are write-only — the DTO never carries one, and
  // an update that omits the pair keeps the stored credential. Probe results
  // are persisted server-side as the row's health.
  downloadClients: () => request<DownloadClientDto[]>('/api/v1/download-clients'),
  createDownloadClient: (body: DownloadClientRequest) =>
    request<DownloadClientDto>('/api/v1/download-clients', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateDownloadClient: (id: string, body: DownloadClientRequest) =>
    request<DownloadClientDto>(`/api/v1/download-clients/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteDownloadClient: (id: string) =>
    request<void>(`/api/v1/download-clients/${id}`, { method: 'DELETE' }),
  testDownloadClient: (id: string) =>
    request<DownloadClientTestResult>(`/api/v1/download-clients/${id}/test`, { method: 'POST' }),
  // Tests an unsaved configuration without persisting anything.
  testDownloadClientConfig: (body: DownloadClientRequest) =>
    request<DownloadClientTestResult>('/api/v1/download-clients/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  // Acquisition defaults (issue #33): the per-module default download client
  // and category. GET returns the effective settings (unset categories read
  // as their module id); PUT is partial — null clears.
  downloadClientDefaults: () =>
    request<DownloadAcquisitionDefaults>('/api/v1/download-clients/defaults'),
  setDownloadClientDefaults: (body: DownloadAcquisitionDefaultsRequest) =>
    request<DownloadAcquisitionDefaults>('/api/v1/download-clients/defaults', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  // Download-import settings (issue #32; the UI lands with #33).
  downloadImportSettings: () =>
    request<DownloadImportSettings>('/api/v1/download-imports/settings'),
  setDownloadImportSettings: (body: DownloadImportSettingsRequest) =>
    request<DownloadImportSettings>('/api/v1/download-imports/settings', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  // Settings > Activity (issue #600): what the download clients hold, the
  // imports of what they finished, and the jobs that otherwise run by themselves.
  downloads: (clientId: string) =>
    request<ClientDownloadDto[]>(`/api/v1/download-clients/${clientId}/torrents`),
  pauseDownload: (clientId: string, id: string) =>
    request<void>(`/api/v1/download-clients/${clientId}/torrents/${id}/pause`, { method: 'POST' }),
  resumeDownload: (clientId: string, id: string) =>
    request<void>(`/api/v1/download-clients/${clientId}/torrents/${id}/resume`, { method: 'POST' }),
  removeDownload: (clientId: string, id: string) =>
    request<void>(`/api/v1/download-clients/${clientId}/torrents/${id}`, { method: 'DELETE' }),
  downloadImports: () => request<DownloadImportListResponse>('/api/v1/download-imports?limit=50'),
  checkDownloads: () => request<StartedJobDto>('/api/v1/download-imports/sweep', { method: 'POST' }),
  /** The outcome, or that it takes longer than a request should. */
  retryImport: (id: string) =>
    request<DownloadImportDto | DownloadImportRunning>(`/api/v1/download-imports/${id}/retry`, {
      method: 'POST',
    }),
  refreshDetails: (module: 'tv' | 'movies') =>
    request<StartedJobDto>(`/api/v1/${module}/metadata/refresh`, { method: 'POST' }),
  regradeLibrary: (module: RootFolderModule) =>
    request<StartedJobDto>(`/api/v1/${module}/regrade`, { method: 'POST' }),
  // Settings > Backups (#571). A backup is downloaded by a plain link, so that
  // the browser writes it to disk as it comes.
  backups: () => request<BackupListItemDto[]>('/api/v1/backups'),
  backupStatus: () => request<BackupStatusDto>('/api/v1/backups/status'),
  createBackup: () => request<StartedJobDto>('/api/v1/backups', { method: 'POST' }),
  deleteBackup: (name: string) =>
    request<void>(`/api/v1/backups/${name}`, { method: 'DELETE' }),
  backupDownloadPath: (name: string) => `/api/v1/backups/${name}/download`,
  backupSchedule: () => request<BackupSchedule>('/api/v1/backups/settings'),
  setBackupSchedule: (body: BackupSchedule) =>
    request<BackupSchedule>('/api/v1/backups/settings', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  // What comes out when, of every media type (#596); both days are YYYY-MM-DD and included.
  // Requests for titles that are not in the library (#343, #344).
  requests: ({ scope, status, library, limit, offset = 0 }: MediaRequestListQuery) => {
    const params = new URLSearchParams({ scope, offset: String(offset) });
    if (status !== undefined) params.set('status', status);
    if (library !== undefined) params.set('library', library);
    if (limit !== undefined) params.set('limit', String(limit));
    return request<MediaRequestListDto>(`/api/v1/requests?${params}`);
  },
  createRequest: (body: CreateMediaRequest) =>
    request<CreateMediaRequestResponse>('/api/v1/requests', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  cancelRequest: (id: string) =>
    request<void>(`/api/v1/requests/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  approveRequest: (id: string) =>
    request<MediaRequestDto>(`/api/v1/requests/${encodeURIComponent(id)}/approve`, { method: 'POST' }),
  declineRequest: (id: string) =>
    request<MediaRequestDto>(`/api/v1/requests/${encodeURIComponent(id)}/decline`, { method: 'POST' }),
  watchlist: (query: ListQuery) => request<WatchlistDto>(`/api/v1/watchlist${listParams(query)}`),
  watchlistIds: () => request<WatchlistIdsDto>('/api/v1/watchlist/ids'),
  addToWatchlist: ({ module, tmdbId }: WatchlistTitle) =>
    request<WatchlistAddResponse>(`/api/v1/watchlist/${module}/${tmdbId}`, { method: 'PUT' }),
  removeFromWatchlist: ({ module, tmdbId }: WatchlistTitle) =>
    request<WatchlistRemoveResponse>(`/api/v1/watchlist/${module}/${tmdbId}`, { method: 'DELETE' }),
  undoWatchlistRemoval: (undoId: string) =>
    request<void>(`/api/v1/watchlist/undo/${encodeURIComponent(undoId)}`, { method: 'POST' }),
  undoRequest: (id: string) =>
    request<MediaRequestDto>(`/api/v1/requests/${encodeURIComponent(id)}/undo`, { method: 'POST' }),
  calendar: (start: string, end: string) =>
    request<CalendarResponse>(
      `/api/v1/calendar?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`,
    ),
  tvMissing: (query: ListQuery) =>
    request<TvMissingResponse>(`/api/v1/modules/tv/missing${listParams(query)}`),
  tvWanted: (query: ListQuery) =>
    request<TvWantedResponse>(`/api/v1/modules/tv/wanted${listParams(query)}`),
  // Series library grid (issue #124).
  tvSeries: (query: ListQuery) =>
    request<TvSeriesListResponse>(`/api/v1/modules/tv/series${listParams(query)}`),
  // Series pop-up + management (issues #125, #590). The reads and the TMDB
  // search are user-scoped (module router); the three mutations are
  // admin-only under /api/v1/tv. Identify conflicts answer 409 with
  // already_matched / tmdb_id_conflict; a null profileId resets the series
  // to the seeded default profile.
  tvSeriesSummary: (id: string) =>
    request<TvSeriesSummaryDto>(`/api/v1/modules/tv/series/${encodeURIComponent(id)}/summary`),
  tvSeriesSeason: (id: string, season: number) =>
    request<TvSeriesSeasonDto>(
      `/api/v1/modules/tv/series/${encodeURIComponent(id)}/seasons/${season}`,
    ),
  tvMetadataSearch: (q: string) =>
    request<TvMetadataSearchHit[]>(
      `/api/v1/modules/tv/metadata/search?q=${encodeURIComponent(q)}`,
    ),
  // Release search across the configured indexers (M4 #78, UI in #140);
  // the module routes it at mediaType 'tv' server-side.
  tvReleasesSearch: (q: string, limit?: number) =>
    request<IndexerSearchResponse>(
      `/api/v1/modules/tv/releases/search?q=${encodeURIComponent(q)}` +
        (limit === undefined ? '' : `&limit=${limit}`),
    ),
  // TV grabs (issue #29): push a release from the search into the module's
  // acquisition-default download client, and read the series' grab history.
  // Both admin-only under /api/v1/tv; the grab answers 400 not_grabbable
  // for links no torrent client can take (NZB, comments pages) and 400
  // no_default_client when no TV client is configured.
  tvGrabRelease: (body: TvGrabRequest) =>
    request<TvGrabDto>('/api/v1/tv/grabs', { method: 'POST', body: JSON.stringify(body) }),
  tvSeriesGrabs: (seriesId: string) =>
    request<TvGrabListResponse>(
      `/api/v1/tv/grabs?seriesId=${encodeURIComponent(seriesId)}`,
    ),
  setSeriesMonitored: (id: string, monitored: boolean) =>
    request<{ seriesId: string; monitored: boolean }>(
      `/api/v1/tv/series/${encodeURIComponent(id)}/monitored`,
      { method: 'PUT', body: JSON.stringify({ monitored }) },
    ),
  removeSeries: (id: string) =>
    request<void>(`/api/v1/tv/series/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  // The replace flag (issues #131/#132) opts an already-matched series into
  // a replacement; absent/false keeps the 409 already_matched default. The
  // response carries purged/retained episode counts from a replacement
  // (always 0 on the plain-identify paths).
  identifySeriesTmdbId: (id: string, tmdbId: number, replace?: boolean) =>
    request<{ seriesId: string; tmdbId: number; purged: number; retained: number }>(
      `/api/v1/tv/series/${encodeURIComponent(id)}/tmdb-id`,
      { method: 'PUT', body: JSON.stringify({ tmdbId, replace }) },
    ),
  setSeriesQualityProfile: (id: string, profileId: string | null) =>
    request<{ seriesId: string; profileId: string | null }>(
      `/api/v1/tv/series/${encodeURIComponent(id)}/quality-profile`,
      { method: 'PUT', body: JSON.stringify({ profileId }) },
    ),
  // Movie library (issue #38): the grid, detail and wanted reads on the
  // module router — user-scoped like the TV series reads. The movie
  // metadata search feeds the identify panel on the detail page.
  movieLibrary: (query: ListQuery) =>
    request<MovieLibraryListResponse>(`/api/v1/modules/movies/library${listParams(query)}`),
  movieLibraryDetail: (id: string) =>
    request<MovieLibraryDetailDto>(`/api/v1/modules/movies/library/${encodeURIComponent(id)}`),
  movieMissing: (query: ListQuery) =>
    request<MovieMissingResponse>(`/api/v1/modules/movies/missing${listParams(query)}`),
  movieWanted: (query: ListQuery) =>
    request<MovieWantedResponse>(`/api/v1/modules/movies/wanted${listParams(query)}`),
  movieMetadataSearch: (q: string) =>
    request<MovieMetadataSearchHit[]>(
      `/api/v1/modules/movies/metadata/search?q=${encodeURIComponent(q)}`,
    ),
  // Release search through the module router at mediaType 'movies' — the
  // shared category map (#38) decides which indexer categories contribute.
  movieReleasesSearch: (q: string, limit?: number) =>
    request<IndexerSearchResponse>(
      `/api/v1/modules/movies/releases/search?q=${encodeURIComponent(q)}` +
        (limit === undefined ? '' : `&limit=${limit}`),
    ),
  // Movie grabs (issue #145): push a release from the search into the
  // module's acquisition-default download client, and read the movie's
  // grab history. Both admin-only under /api/v1/movies; the same error
  // vocabulary as the TV grabs (#29) — 400 not_grabbable for links no
  // torrent client can take, 400 no_default_client when no movie client
  // is configured.
  movieGrabRelease: (body: MovieGrabRequest) =>
    request<MovieGrabDto>('/api/v1/movies/grabs', { method: 'POST', body: JSON.stringify(body) }),
  movieGrabs: (movieId: string) =>
    request<MovieGrabListResponse>(
      `/api/v1/movies/grabs?movieId=${encodeURIComponent(movieId)}`,
    ),
  // Movie management (issue #38): admin-only mutations under /api/v1/movies.
  // Identify replaces a wrong match directly — movies are flat, so there is
  // no replace flag (contrast identifySeriesTmdbId); a 409 tmdb_id_conflict
  // means another movie holds the id.
  setMovieMonitored: (id: string, monitored: boolean) =>
    request<{ movieId: string; monitored: boolean }>(
      `/api/v1/movies/${encodeURIComponent(id)}/monitored`,
      { method: 'PUT', body: JSON.stringify({ monitored }) },
    ),
  removeMovie: (id: string) =>
    request<void>(`/api/v1/movies/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  setMovieCollectionMonitored: (id: string, monitored: boolean) =>
    request<MovieCollectionSummaryDto>(
      `/api/v1/movies/collections/${encodeURIComponent(id)}/monitored`,
      { method: 'PUT', body: JSON.stringify({ monitored }) },
    ),
  identifyMovieTmdbId: (id: string, tmdbId: number) =>
    request<{ movieId: string; tmdbId: number }>(
      `/api/v1/movies/${encodeURIComponent(id)}/tmdb-id`,
      { method: 'PUT', body: JSON.stringify({ tmdbId }) },
    ),
  setMovieQualityProfile: (id: string, profileId: string | null) =>
    request<{ movieId: string; profileId: string | null }>(
      `/api/v1/movies/${encodeURIComponent(id)}/quality-profile`,
      { method: 'PUT', body: JSON.stringify({ profileId }) },
    ),
  // Movie quality profiles (issue #37) + movie naming (issue #37): the
  // settings sections for both land with issue #38. The movie naming
  // preview accepts an in-progress format override like the episode one.
  movieQualityProfiles: () => request<MovieQualityProfileDto[]>('/api/v1/movies/quality-profiles'),
  createMovieQualityProfile: (body: QualityProfileRequest) =>
    request<MovieQualityProfileDto>('/api/v1/movies/quality-profiles', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateMovieQualityProfile: (id: string, body: QualityProfileRequest) =>
    request<MovieQualityProfileDto>(`/api/v1/movies/quality-profiles/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteMovieQualityProfile: (id: string) =>
    request<void>(`/api/v1/movies/quality-profiles/${id}`, { method: 'DELETE' }),
  movieNaming: () => request<MovieNamingDto>('/api/v1/movies/naming'),
  setMovieNaming: (format: string) =>
    request<MovieNamingDto>('/api/v1/movies/naming', {
      method: 'PUT',
      body: JSON.stringify({ format }),
    }),
  previewMovieNaming: (movieId: string, format?: string) =>
    request<MovieNamingPreviewDto>('/api/v1/movies/naming/preview', {
      method: 'POST',
      body: JSON.stringify(format === undefined ? { movieId } : { movieId, format }),
    }),
  // Music library (issue #42): the artist grid, the artist/album detail
  // reads and the wanted list on the module router — user-scoped like the
  // TV and movies reads. Release search goes through the module router at
  // mediaType 'music'; the shared category map (#42) decides which indexer
  // categories contribute.
  musicLibrary: (query: ListQuery) =>
    request<MusicLibraryListResponse>(`/api/v1/modules/music/library${listParams(query)}`),
  musicArtistDetail: (artistId: string) =>
    request<MusicLibraryDetailDto>(
      `/api/v1/modules/music/library/${encodeURIComponent(artistId)}`,
    ),
  musicAlbumDetail: (albumId: string) =>
    request<MusicAlbumDetailDto>(`/api/v1/modules/music/albums/${encodeURIComponent(albumId)}`),
  musicAlbums: (query: ListQuery) =>
    request<MusicAlbumListResponse>(`/api/v1/modules/music/albums${listParams(query)}`),
  musicMissing: (query: ListQuery) =>
    request<MusicAlbumListResponse>(`/api/v1/modules/music/missing${listParams(query)}`),
  musicWanted: (query: ListQuery) =>
    request<MusicWantedResponse>(`/api/v1/modules/music/wanted${listParams(query)}`),
  musicReleasesSearch: (q: string, limit?: number) =>
    request<IndexerSearchResponse>(
      `/api/v1/modules/music/releases/search?q=${encodeURIComponent(q)}` +
        (limit === undefined ? '' : `&limit=${limit}`),
    ),
  // Music grabs (#161): the manual half of the music acquisition chain —
  // push a release from the search into the module's acquisition-default
  // download client, and read the album's grab history. Admin-only under
  // /api/v1/music; the same error vocabulary as the movie grabs (#145).
  musicGrabRelease: (body: MusicGrabRequest) =>
    request<MusicGrabDto>('/api/v1/music/grabs', { method: 'POST', body: JSON.stringify(body) }),
  musicGrabs: (albumId: string) =>
    request<MusicGrabListResponse>(
      `/api/v1/music/grabs?albumId=${encodeURIComponent(albumId)}`,
    ),
  // Music management (issue #42): admin-only mutations under /api/v1/music.
  // The monitored toggles cover artists and albums (Lidarr monitors at both
  // levels); music has no manual-identify flow — MBID matching happens
  // during library import (#160).
  setArtistMonitored: (artistId: string, monitored: boolean) =>
    request<{ artistId: string; monitored: boolean }>(
      `/api/v1/music/artists/${encodeURIComponent(artistId)}/monitored`,
      { method: 'PUT', body: JSON.stringify({ monitored }) },
    ),
  setAlbumMonitored: (albumId: string, monitored: boolean) =>
    request<{ albumId: string; monitored: boolean }>(
      `/api/v1/music/albums/${encodeURIComponent(albumId)}/monitored`,
      { method: 'PUT', body: JSON.stringify({ monitored }) },
    ),
  // A null profileId resets the artist to the seeded default profile; the
  // assignment re-grades the library server-side (#41).
  setArtistQualityProfile: (artistId: string, profileId: string | null) =>
    request<{ artistId: string; profileId: string | null }>(
      `/api/v1/music/${encodeURIComponent(artistId)}/quality-profile`,
      { method: 'PUT', body: JSON.stringify({ profileId }) },
    ),
  // Music quality profiles (issue #41) + music naming (issue #41): the
  // settings sections for both land with issue #42. The music naming
  // preview accepts an in-progress format override like the movie one.
  musicQualityProfiles: () => request<MusicQualityProfileDto[]>('/api/v1/music/quality-profiles'),
  createMusicQualityProfile: (body: MusicQualityProfileRequest) =>
    request<MusicQualityProfileDto>('/api/v1/music/quality-profiles', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateMusicQualityProfile: (id: string, body: MusicQualityProfileRequest) =>
    request<MusicQualityProfileDto>(`/api/v1/music/quality-profiles/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteMusicQualityProfile: (id: string) =>
    request<void>(`/api/v1/music/quality-profiles/${id}`, { method: 'DELETE' }),
  musicNaming: () => request<MusicNamingDto>('/api/v1/music/naming'),
  setMusicNaming: (format: string) =>
    request<MusicNamingDto>('/api/v1/music/naming', {
      method: 'PUT',
      body: JSON.stringify({ format }),
    }),
  previewMusicNaming: (trackId: string, format?: string) =>
    request<MusicNamingPreviewDto>('/api/v1/music/naming/preview', {
      method: 'POST',
      body: JSON.stringify(format === undefined ? { trackId } : { trackId, format }),
    }),
  // Books library (issue #46): the author grid, the author/book detail
  // reads and the wanted list on the module router — user-scoped like the
  // TV, movies and music reads. Release search goes through the module
  // router at mediaType 'books'; the shared category map (#46) decides
  // which indexer categories contribute.
  booksLibrary: (query: ListQuery) =>
    request<BookLibraryListResponse>(`/api/v1/modules/books/library${listParams(query)}`),
  bookAuthorDetail: (authorId: string) =>
    request<BookLibraryDetailDto>(
      `/api/v1/modules/books/library/${encodeURIComponent(authorId)}`,
    ),
  bookDetail: (bookId: string) =>
    request<BookBookDetailDto>(`/api/v1/modules/books/books/${encodeURIComponent(bookId)}`),
  books: (query: ListQuery) =>
    request<BookListResponse>(`/api/v1/modules/books/books${listParams(query)}`),
  booksMissing: (query: ListQuery) =>
    request<BookListResponse>(`/api/v1/modules/books/missing${listParams(query)}`),
  bookWanted: (query: ListQuery) =>
    request<BookWantedResponse>(`/api/v1/modules/books/wanted${listParams(query)}`),
  bookReleasesSearch: (q: string, limit?: number) =>
    request<IndexerSearchResponse>(
      `/api/v1/modules/books/releases/search?q=${encodeURIComponent(q)}` +
        (limit === undefined ? '' : `&limit=${limit}`),
    ),
  // Books grabs (#176): the manual half of the books acquisition chain —
  // push a release from the search into the module's acquisition-default
  // download client, and read the book's grab history. Admin-only under
  // /api/v1/books; the same error vocabulary as the music grabs (#161).
  bookGrabRelease: (body: BookGrabRequest) =>
    request<BookGrabDto>('/api/v1/books/grabs', { method: 'POST', body: JSON.stringify(body) }),
  bookGrabs: (bookId: string) =>
    request<BookGrabListResponse>(`/api/v1/books/grabs?bookId=${encodeURIComponent(bookId)}`),
  // Books management (issue #46): admin-only mutations under /api/v1/books.
  // The monitored toggles cover authors and books (Readarr monitors at both
  // levels); books have no manual-identify flow — OpenLibrary matching
  // happens during library import (#175).
  setAuthorMonitored: (authorId: string, monitored: boolean) =>
    request<{ authorId: string; monitored: boolean }>(
      `/api/v1/books/authors/${encodeURIComponent(authorId)}/monitored`,
      { method: 'PUT', body: JSON.stringify({ monitored }) },
    ),
  setBookMonitored: (bookId: string, monitored: boolean) =>
    request<{ bookId: string; monitored: boolean }>(
      `/api/v1/books/books/${encodeURIComponent(bookId)}/monitored`,
      { method: 'PUT', body: JSON.stringify({ monitored }) },
    ),
  // A null profileId resets the author to the seeded default profile; the
  // assignment re-grades the library server-side (#45).
  setAuthorQualityProfile: (authorId: string, profileId: string | null) =>
    request<{ authorId: string; profileId: string | null }>(
      `/api/v1/books/${encodeURIComponent(authorId)}/quality-profile`,
      { method: 'PUT', body: JSON.stringify({ profileId }) },
    ),
  // Books quality profiles (issue #45) + books naming (issue #45): the
  // settings sections for both land with issue #46. The books naming
  // preview accepts an in-progress format override like the music one.
  bookQualityProfiles: () => request<BookQualityProfileDto[]>('/api/v1/books/quality-profiles'),
  createBookQualityProfile: (body: BookQualityProfileRequest) =>
    request<BookQualityProfileDto>('/api/v1/books/quality-profiles', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateBookQualityProfile: (id: string, body: BookQualityProfileRequest) =>
    request<BookQualityProfileDto>(`/api/v1/books/quality-profiles/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteBookQualityProfile: (id: string) =>
    request<void>(`/api/v1/books/quality-profiles/${id}`, { method: 'DELETE' }),
  bookNaming: () => request<BookNamingDto>('/api/v1/books/naming'),
  setBookNaming: (format: string) =>
    request<BookNamingDto>('/api/v1/books/naming', {
      method: 'PUT',
      body: JSON.stringify({ format }),
    }),
  previewBookNaming: (editionId: string, format?: string) =>
    request<BookNamingPreviewDto>('/api/v1/books/naming/preview', {
      method: 'POST',
      body: JSON.stringify(format === undefined ? { editionId } : { editionId, format }),
    }),
  // Quality profiles (issue #109) + episode naming (issue #111); the settings
  // UI for both lands with issue #112. The preview accepts an in-progress
  // format override so the editor can render live without storing anything.
  qualityProfiles: () => request<TvQualityProfileDto[]>('/api/v1/tv/quality-profiles'),
  createQualityProfile: (body: QualityProfileRequest) =>
    request<TvQualityProfileDto>('/api/v1/tv/quality-profiles', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateQualityProfile: (id: string, body: QualityProfileRequest) =>
    request<TvQualityProfileDto>(`/api/v1/tv/quality-profiles/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteQualityProfile: (id: string) =>
    request<void>(`/api/v1/tv/quality-profiles/${id}`, { method: 'DELETE' }),
  episodeNaming: () => request<EpisodeNamingDto>('/api/v1/tv/naming'),
  setEpisodeNaming: (format: string) =>
    request<EpisodeNamingDto>('/api/v1/tv/naming', {
      method: 'PUT',
      body: JSON.stringify({ format }),
    }),
  previewEpisodeNaming: (episodeId: string, format?: string) =>
    request<EpisodeNamingPreviewDto>('/api/v1/tv/naming/preview', {
      method: 'POST',
      body: JSON.stringify(format === undefined ? { episodeId } : { episodeId, format }),
    }),
  // Library statistics (M18, issues #261-#263): the Statistics page's
  // overview, one module's stat set and the daily rollup behind the growth
  // charts. The overview and the history drop hidden modules; the module
  // endpoint answers for them — #510's one exception to presentational
  // hiding — but the page only ever asks for visible ones (#166).
  statsOverview: () => request<StatsOverviewResponseDto>('/api/v1/stats/overview'),
  statsModule: (moduleId: string) =>
    request<StatsModuleStatsDto>(`/api/v1/stats/${encodeURIComponent(moduleId)}`),
  statsHistory: (query: { module?: string; days?: number } = {}) => {
    const params = new URLSearchParams();
    if (query.module !== undefined) params.set('module', query.module);
    if (query.days !== undefined) params.set('days', String(query.days));
    const suffix = params.size === 0 ? '' : `?${params}`;
    return request<StatsHistoryResponseDto>(`/api/v1/stats/history${suffix}`);
  },
  /** Playing a title (#606). A session ends by itself without a keep-alive. */
  startPlayback: (body: PlaybackStartRequest) =>
    request<PlaybackSessionDto>('/api/v1/playback/sessions', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  keepPlaybackAlive: (id: string) =>
    request<void>(`/api/v1/playback/sessions/${id}/keep-alive`, { method: 'POST' }),
  /** The subtitles from a place on that are text (#611). */
  subtitleCues: (sessionId: string, id: string, fromMs: number, signal: AbortSignal) =>
    request<PlaybackCuesDto>(
      `/api/v1/playback/sessions/${sessionId}/subtitles/${encodeURIComponent(id)}?fromMs=${fromMs}`,
      { signal },
    ),
  savePlaybackPreferences: (body: PlaybackPreferences) =>
    request<void>('/api/v1/playback/preferences', { method: 'PUT', body: JSON.stringify(body) }),
  /** Throws what the server has to say about a stream that does not go on (#609). */
  checkStream: (url: string) => request<unknown>(url),
  nextEpisode: (id: string) =>
    request<PlaybackNextEpisodeDto>(`/api/v1/playback/episodes/${encodeURIComponent(id)}/next`),
  /** What it takes to open a book, and where the user is in it (#440). */
  readingBook: (id: string) =>
    request<ReadingBookDto>(`/api/v1/reading/books/${encodeURIComponent(id)}`),
  setReadingPreferences: (body: ReadingPreferences) =>
    request<void>('/api/v1/reading/preferences', { method: 'PUT', body: JSON.stringify(body) }),
  /** The file of an edition, or a part of it such as `bytes=0-0`. */
  bookFile: (editionId: string, { range, signal }: { range?: string; signal?: AbortSignal }) =>
    requestFile(bookFileAddress(editionId), {
      signal,
      headers: range === undefined ? {} : { Range: range },
    }),
  playbackSettings: () => request<PlaybackSettings>('/api/v1/playback/settings'),
  setPlaybackSettings: (body: PlaybackSettings) =>
    request<PlaybackSettings>('/api/v1/playback/settings', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  /** Whether a graphics card converts videos (#610), for admins. */
  conversionHardware: () => request<HardwareStatusDto>('/api/v1/playback/hardware'),
  testConversionHardware: (body: HardwareTestRequest) =>
    request<HardwareTestResult>('/api/v1/playback/hardware/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  /** Also arrives when the page is closing, like `reportProgress`. */
  endPlayback: (id: string) =>
    request<void>(`/api/v1/playback/sessions/${id}`, { method: 'DELETE', keepalive: true }),
  /** How far the signed-in user is in a title (#607). */
  titleProgress: (type: ProgressTitleType, id: string) =>
    request<ProgressTitleDto>(`/api/v1/progress/${type}/${encodeURIComponent(id)}`),
  seriesProgress: (id: string) =>
    request<ProgressSeriesDto>(`/api/v1/progress/series/${encodeURIComponent(id)}`),
  /** Up to 100 titles, each such as `movie:<id>`. */
  progressLookup: (titles: string[]) =>
    request<ProgressLookupDto>(
      `/api/v1/progress/lookup?${new URLSearchParams({ titles: titles.join(',') })}`,
    ),
  setPlayed: (body: ProgressPlayedRequest) =>
    request<ProgressUndoDto>('/api/v1/progress/played', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  setNotInterested: (body: ProgressNotInterestedRequest) =>
    request<ProgressUndoDto>('/api/v1/progress/not-interested', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  undoMark: (undoId: string) =>
    request<void>(`/api/v1/progress/undo/${undoId}`, { method: 'POST' }),
  reportProgress: (body: ProgressReportRequest) =>
    request<ProgressReportResponseDto>('/api/v1/progress', {
      method: 'POST',
      body: JSON.stringify(body),
      keepalive: true,
    }),
  /** The mail server (#442), for admins. */
  emailSettings: () => request<EmailSettingsResponse>('/api/v1/email/settings'),
  setEmailSettings: (body: EmailSettingsRequest) =>
    request<EmailSettingsResponse>('/api/v1/email/settings', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  removeEmailSettings: () => request<void>('/api/v1/email/settings', { method: 'DELETE' }),
  testEmail: (body: EmailSettingsRequest) =>
    request<EmailTestResult>('/api/v1/email/test', { method: 'POST', body: JSON.stringify(body) }),
  /** The signed-in user's own e-readers (#442). */
  ereaders: () => request<EreadersDto>('/api/v1/books/ereaders'),
  addEreader: (body: EreaderRequest) =>
    request<EreaderDto>('/api/v1/books/ereaders', { method: 'POST', body: JSON.stringify(body) }),
  editEreader: (id: string, body: EreaderRequest) =>
    request<EreaderDto>(`/api/v1/books/ereaders/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteEreader: (id: string) =>
    request<void>(`/api/v1/books/ereaders/${id}`, { method: 'DELETE' }),
  /** Those that admins share with others. */
  sharedEreaders: () => request<SharedEreaderDto[]>('/api/v1/books/shared-ereaders'),
  addSharedEreader: (body: SharedEreaderRequest) =>
    request<SharedEreaderDto>('/api/v1/books/shared-ereaders', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  editSharedEreader: (id: string, body: SharedEreaderRequest) =>
    request<SharedEreaderDto>(`/api/v1/books/shared-ereaders/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteSharedEreader: (id: string) =>
    request<void>(`/api/v1/books/shared-ereaders/${id}`, { method: 'DELETE' }),
  /** What can be sent of a book, where to, and what was sent lately. */
  bookSending: (bookId: string) =>
    request<BookSendingDto>(`/api/v1/books/sending/${encodeURIComponent(bookId)}`),
  sendBook: (body: BookSendRequest) =>
    request<{ id: string }>('/api/v1/books/sending', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
