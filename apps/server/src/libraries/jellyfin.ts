import {
  classifyFetchError,
  jellyfinAuthHeaders,
  PROBE_TIMEOUT_MS,
  type HttpFetch,
} from '../media-servers/clients.js';
import {
  asNumber,
  asString,
  LibraryFetchError,
  toList,
  type DiscoveredItem,
  type DiscoveredLibrary,
} from './types.js';

/**
 * .NET epoch (0001-01-01T00:00:00Z) expressed in 100ns ticks: the classic
 * Unix offset of 62135596800 seconds × 10^7 ticks/second.
 */
const DOTNET_EPOCH_TICKS = 621_355_968_000_000_000;
const ITEM_PAGE_SIZE = 500;
/** Runaway guard: ~1M items across pages before the walk gives up. */
const MAX_PAGES = 2_000;

/** Provider ids are stored scheme-form; earlier entries win when several exist. */
const PROVIDER_PRECEDENCE = ['Imdb', 'Tvdb', 'Tmdb'] as const;

/**
 * Converts Jellyfin .NET ticks (100ns since year 1) to a Date.
 *
 * Tick magnitudes (~6.4e17) exceed Number.MAX_SAFE_INTEGER, so the inbound
 * double-precision form loses resolution below ~12.8µs — irrelevant for sync
 * cursors, which is why inbound conversion stays in Number. Outbound
 * conversion (msToJellyfinTicks) uses BigInt to stay exact.
 */
export function jellyfinTicksToMs(ticks: number | string | null | undefined): Date | null {
  if (ticks === null || ticks === undefined || ticks === '') {
    return null;
  }
  const value = typeof ticks === 'string' ? Number(ticks) : ticks;
  if (!Number.isFinite(value) || value <= 0) {
    return null;
  }
  return new Date(Math.round((value - DOTNET_EPOCH_TICKS) / 10_000));
}

export function msToJellyfinTicks(date: Date): string {
  return (BigInt(date.getTime()) * 10_000n + BigInt(DOTNET_EPOCH_TICKS)).toString();
}

interface JellyfinVirtualFolderJson {
  Name?: unknown;
  CollectionType?: unknown;
  ItemId?: unknown;
  Locations?: unknown;
}

interface JellyfinItemsPageJson {
  Items?: unknown;
  TotalRecordCount?: unknown;
}

interface JellyfinItemJson {
  Id?: unknown;
  Name?: unknown;
  Type?: unknown;
  SortName?: unknown;
  DateCreated?: unknown;
  DateModified?: unknown;
  ProductionYear?: unknown;
  RunTicks?: unknown;
  CommunityRating?: unknown;
  ProviderIds?: unknown;
  ImageTags?: unknown;
  // TV episode fields (issue #86).
  Path?: unknown;
  ParentIndexNumber?: unknown;
  IndexNumber?: unknown;
  SeriesName?: unknown;
}

interface JellyfinUpdatedJson {
  Items?: unknown;
  DateLastUpdated?: unknown;
}

function asTicks(value: unknown): number | string | null {
  if (typeof value === 'number' || typeof value === 'string') {
    return value;
  }
  return null;
}

async function jellyfinGet(
  baseUrl: string,
  token: string,
  path: string,
  fetchImpl: HttpFetch,
): Promise<unknown> {
  let res;
  try {
    res = await fetchImpl(`${baseUrl}${path}`, {
      headers: jellyfinAuthHeaders(token),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
  } catch (error) {
    throw new LibraryFetchError(classifyFetchError(error).message ?? 'unreachable');
  }
  if (res.status === 401 || res.status === 403) {
    throw new LibraryFetchError('unauthorized');
  }
  if (res.status < 200 || res.status >= 300) {
    throw new LibraryFetchError(`unexpected_status_${res.status}`);
  }
  try {
    return await res.json();
  } catch {
    throw new LibraryFetchError('malformed_payload');
  }
}

function jellyfinGuid(providerIds: unknown): string | null {
  if (typeof providerIds !== 'object' || providerIds === null) {
    return null;
  }
  const record = providerIds as Record<string, unknown>;
  for (const provider of PROVIDER_PRECEDENCE) {
    const value = asString(record[provider]); // eslint-disable-line security/detect-object-injection -- fixed provider-name list, not user input
    if (value !== null) {
      return `${provider.toLowerCase()}://${value}`;
    }
  }
  return null;
}

function mapJellyfinItem(raw: unknown): DiscoveredItem | null {
  const record = (typeof raw === 'object' && raw !== null ? raw : {}) as JellyfinItemJson;
  const externalId = asString(record.Id);
  const title = asString(record.Name);
  if (!externalId || !title) {
    return null;
  }
  const details: Record<string, unknown> = {};
  const runTicks = asNumber(record.RunTicks);
  if (runTicks !== null) {
    details.runTicks = runTicks;
  }
  const communityRating = asNumber(record.CommunityRating);
  if (communityRating !== null) {
    details.communityRating = communityRating;
  }
  if (typeof record.ProviderIds === 'object' && record.ProviderIds !== null) {
    details.providerIds = record.ProviderIds;
  }
  // TV episode fields (issue #86): file location (first of several), season
  // and episode numbering, and the parent series name. Omitted when absent.
  const [firstPath] = toList(record.Path).map((path) => asString(path));
  if (firstPath !== undefined && firstPath !== null) {
    details.filePath = firstPath;
  }
  const parentIndexNumber = asNumber(record.ParentIndexNumber);
  if (parentIndexNumber !== null) {
    details.seasonNumber = parentIndexNumber;
  }
  const indexNumber = asNumber(record.IndexNumber);
  if (indexNumber !== null) {
    details.episodeNumber = indexNumber;
  }
  const seriesName = asString(record.SeriesName);
  if (seriesName !== null) {
    details.seriesTitle = seriesName;
  }
  const imageTags =
    typeof record.ImageTags === 'object' && record.ImageTags !== null
      ? (record.ImageTags as Record<string, unknown>)
      : undefined;
  return {
    externalId,
    title,
    sortTitle: asString(record.SortName),
    contentType: (asString(record.Type) ?? 'unknown').toLowerCase(),
    year: asNumber(record.ProductionYear),
    guid: jellyfinGuid(record.ProviderIds),
    thumbKey: asString(imageTags?.Primary),
    addedAt: jellyfinTicksToMs(asTicks(record.DateCreated)),
    updatedAt: jellyfinTicksToMs(asTicks(record.DateModified)),
    details: Object.keys(details).length > 0 ? details : null,
  };
}

/** Lists the server's virtual folders (libraries) via /Library/VirtualFolders. */
export async function fetchJellyfinLibraries(
  baseUrl: string,
  token: string,
  fetchImpl: HttpFetch,
): Promise<DiscoveredLibrary[]> {
  const body = await jellyfinGet(baseUrl, token, '/Library/VirtualFolders', fetchImpl);
  const libraries: DiscoveredLibrary[] = [];
  for (const raw of toList(body)) {
    const record = (typeof raw === 'object' && raw !== null ? raw : {}) as JellyfinVirtualFolderJson;
    const name = asString(record.Name);
    const collectionType = asString(record.CollectionType);
    if (!name || !collectionType) {
      continue;
    }
    // ItemId is stable across folder renames; the name is the fallback for
    // servers that omit it.
    const externalId = asString(record.ItemId) ?? `name:${name}`;
    const locations = toList(record.Locations)
      .map((location) => asString(location))
      .filter((location): location is string => location !== null);
    libraries.push({
      externalId,
      contentType: collectionType.toLowerCase(),
      name,
      path: locations.length > 0 ? locations.join('|') : null,
    });
  }
  return libraries;
}

/**
 * Pages through every item under a virtual folder via /Items and maps them
 * to the normalized shape. Stops on a short page or when TotalRecordCount is
 * reached; MAX_PAGES guards against a lying server.
 */
export async function walkJellyfinItems(
  baseUrl: string,
  token: string,
  parentId: string,
  fetchImpl: HttpFetch,
): Promise<DiscoveredItem[]> {
  const items: DiscoveredItem[] = [];
  let startIndex = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    // Jellyfin 12.x omits Path from /Items listing payloads unless Fields=Path
    // is requested — verified against a live 12.4 during #25 verification,
    // where filePath never populated without it.
    const path =
      `/Items?ParentId=${encodeURIComponent(parentId)}&Recursive=true` +
      `&StartIndex=${startIndex}&Limit=${ITEM_PAGE_SIZE}&Fields=Path`;
    const body = (await jellyfinGet(baseUrl, token, path, fetchImpl)) as JellyfinItemsPageJson | null;
    const pageItems = toList(body?.Items);
    for (const raw of pageItems) {
      const mapped = mapJellyfinItem(raw);
      if (mapped) {
        items.push(mapped);
      }
    }
    const total = asNumber(body?.TotalRecordCount);
    if (pageItems.length === 0 || (total !== null && items.length >= total)) {
      break;
    }
    startIndex += pageItems.length;
  }
  return items;
}

export interface JellyfinDelta {
  /** Ids (and mtimes, when the server reports them) changed since the cursor. */
  changed: Array<{ externalId: string; updatedAt: Date | null }>;
  /** Server-wide "last library change" stamp; null when absent. */
  dateLastUpdated: Date | null;
}

/**
 * Delta fetch via /Library/Media/Updated. Pass null for `updatedGreaterThanMs`
 * to get the current state without a filter. The inner per-item shape varies
 * by Jellyfin version, so timestamps are read defensively (DateModified, then
 * DateLastUpdated) and the engine re-fetches changed items in full.
 */
export async function fetchJellyfinUpdatedSince(
  baseUrl: string,
  token: string,
  updatedGreaterThanMs: number | null,
  fetchImpl: HttpFetch,
): Promise<JellyfinDelta> {
  const query =
    updatedGreaterThanMs === null
      ? ''
      : `?UpdatedGreaterThan=${msToJellyfinTicks(new Date(updatedGreaterThanMs))}`;
  const body = (await jellyfinGet(
    baseUrl,
    token,
    `/Library/Media/Updated${query}`,
    fetchImpl,
  )) as JellyfinUpdatedJson | null;
  const changed: Array<{ externalId: string; updatedAt: Date | null }> = [];
  const items = body?.Items;
  if (typeof items === 'object' && items !== null) {
    for (const [externalId, raw] of Object.entries(items)) {
      const record = (typeof raw === 'object' && raw !== null ? raw : {}) as {
        DateModified?: unknown;
        DateLastUpdated?: unknown;
      };
      changed.push({
        externalId,
        updatedAt:
          jellyfinTicksToMs(asTicks(record.DateModified)) ??
          jellyfinTicksToMs(asTicks(record.DateLastUpdated)),
      });
    }
  }
  return { changed, dateLastUpdated: jellyfinTicksToMs(asTicks(body?.DateLastUpdated)) };
}