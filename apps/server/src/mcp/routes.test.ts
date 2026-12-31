/**
 * HTTP-level tests for the MCP endpoint (issues #216/#217/#220/#504): the
 * stateless Streamable HTTP wiring on a bare express app behind the real
 * requireAuth chain — the bearer resolver stands in for the token service,
 * which is slice A's tested surface — with the SDK's own client driving the
 * protocol paths, exactly as an agent would. Slice C's read tools, slice
 * D's add tools, slice E's manage tools and the grab tool of #504 register
 * through the real createMcpServer over neutral stub deps, so these tests
 * prove the wire registration shape, both auth paths, and the mutation
 * tools' admin role gate end to end.
 */
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import { SESSION_COOKIE, type StatsOverviewResponseDto } from '@mediarr/shared';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { requireAuth } from '../auth/middleware.js';
import { createSession, type SessionData, type SessionStore } from '../auth/sessions.js';
import type { Logger } from '../lib/logger.js';
import { SERVER_VERSION } from '../version.js';
import { createMcpServer, MCP_INSTRUCTIONS, MCP_SERVER_NAME } from './server.js';
import { mcpAuthContext } from './auth.js';
import type { ReleaseHandleStore } from './release-handle.js';
import type { StatsModuleResponseDto } from '../stats/service.js';
import type { McpToolDeps } from './tools.js';
import { mcpRoutes } from './routes.js';

const servers: Server[] = [];

const USER_ID = randomUUID();
const ADMIN_USER_ID = randomUUID();
const AGENT_TOKEN = `mdr_${'a'.repeat(43)}`;
const ADMIN_TOKEN = `mdr_${'b'.repeat(43)}`;
const MCP_ACCEPT = 'application/json, text/event-stream';

const AGENT_SESSION: SessionData = {
  userId: USER_ID,
  username: 'agent-owner',
  role: 'user',
  epoch: '0',
  createdAt: '2026-12-19T00:00:00.000Z',
};

/** The admin half of the role gate the add and manage tools enforce. */
const ADMIN_SESSION: SessionData = {
  userId: ADMIN_USER_ID,
  username: 'admin-owner',
  role: 'admin',
  epoch: '0',
  createdAt: '2026-12-19T00:00:00.000Z',
};

function fakeSessionStore(): SessionStore {
  const data = new Map<string, string>();
  return {
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
    },
    async del(key) {
      data.delete(key);
    },
  };
}

/** The neutral grab outcome (#504): a valid MCP_GRAB_RESPONSE payload. */
function neutralGrabOutcome() {
  return {
    module: 'tv' as const,
    id: ADMIN_USER_ID,
    title: 'Severance S01E04 1080p',
    size: 1_234_567,
    seeders: 4,
    category: 5040,
    clientId: 'client-1',
    clientName: 'Transmission',
    torrentId: 'abc',
    status: 'sent' as const,
    reason: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

/** In-memory release-handle store fake (#504): the mint/resolve surface
 * without Redis. */
function fakeReleaseHandleStore(): ReleaseHandleStore {
  const values = new Map<string, string>();
  return {
    async get(handle) {
      return values.get(handle) ?? null;
    },
    async put(handle, value) {
      values.set(handle, value);
    },
  };
}

/** The neutral stats answers (#265): empty-but-valid payloads the shared
 * DTOs accept, shaped per module like the service's — tools.test.ts carries
 * the same pair; the duplication is the pattern its neutral stubs set. */
function neutralStatsOverview(): StatsOverviewResponseDto {
  return {
    modules: [],
    totals: {
      grabbed: 0,
      imported: 0,
      downloading: 0,
      failed: 0,
      grabbedBytes: 0,
      grabbedUnknownSize: 0,
      imports: { succeeded: 0, failed: 0, filesImported: 0, filesSkipped: 0 },
    },
    libraries: [],
  };
}

function neutralModuleStats(moduleId: string): StatsModuleResponseDto {
  const shared = {
    moduleId,
    have: 0,
    missing: 0,
    percent: null,
    monitored: 0,
    titles: 0,
    unmatched: 0,
    addedPerMonth: [],
    decades: [],
    titlesWithoutYear: 0,
    quality: [],
    pipeline: {
      grabbed: 0,
      imported: 0,
      downloading: 0,
      failed: 0,
      grabbedBytes: 0,
      grabbedUnknownSize: 0,
      imports: { succeeded: 0, failed: 0, filesImported: 0, filesSkipped: 0 },
    },
  };
  switch (moduleId) {
    case 'tv':
      return {
        ...shared,
        unit: 'episodes',
        series: 0,
        seasons: 0,
        episodes: 0,
        episodesAiringInNext7Days: 0,
        perSeriesCompletion: [],
      };
    case 'movies':
      return {
        ...shared,
        unit: 'movies',
        movies: 0,
        collections: 0,
        monitoredCollections: 0,
      };
    case 'music':
      return {
        ...shared,
        unit: 'albums',
        artists: 0,
        albums: 0,
        tracks: 0,
        playtimeMs: 0,
      };
    default:
      return {
        ...shared,
        unit: 'books',
        authors: 0,
        books: 0,
        editions: 0,
        booksWithoutFiles: 0,
      };
  }
}

/**
 * Neutral tool deps for the registration-level assertions: every store
 * answers empty, the unconfigured providers are null, and the manage and
 * grab stubs answer neutrally, so createMcpServer registers the read, add,
 * manage and grab tools without touching anything real. Each tool's
 * behaviour is tools.test.ts's job; the add stub answers
 * provider_not_configured, which is what an ungated add call produces.
 */
function stubToolDeps(): McpToolDeps {
  return {
    librarySearch: { search: async () => ({ results: [], truncated: false }) },
    tvSeriesStore: { getSeriesDetail: async () => null },
    tvCalendarStore: {
      listEpisodesInWindow: async () => [],
      listMissingEpisodes: async () => [],
    },
    movieLibraryStore: { getMovie: async () => null },
    musicLibraryStore: {
      getArtistWithAlbums: async () => null,
      getAlbumWithTracks: async () => null,
    },
    booksLibraryStore: {
      getAuthorWithBooks: async () => null,
      getBookWithEditions: async () => null,
    },
    tvMetadataProvider: null,
    movieMetadataProvider: null,
    musicMetadataProvider: {
      searchArtists: async () => [],
      getArtist: async () => null,
      searchReleaseGroups: async () => [],
      listReleaseGroups: async () => [],
      getAlbum: async () => null,
      getRelease: async () => null,
    },
    booksMetadataProvider: {
      searchBooks: async () => [],
      getAuthor: async () => null,
      getWork: async () => null,
      getEdition: async () => null,
      getEditionByIsbn: async () => null,
      getWorkEditions: async () => [],
    },
    addRequest: {
      addSeries: async () => ({ status: 'provider_not_configured' }),
      addMovie: async () => ({ status: 'provider_not_configured' }),
      addArtist: async () => ({ status: 'not_found' }),
      setArtistMbid: async () => ({ status: 'not_found', musicbrainzMbid: '' }),
      addAuthor: async () => ({ status: 'not_found' }),
      addBook: async () => ({ status: 'not_found' }),
    },
    manage: {
      setMonitored: async () => {},
      assignQualityProfile: async () => null,
      listQualityProfiles: async () => [],
      triggerImport: async () => 'job-id',
      triggerMetadataRefresh: async () => 'job-id',
      triggerRegrade: async () => 'job-id',
    },
    grab: { grab: async () => neutralGrabOutcome() },
    releaseHandles: fakeReleaseHandleStore(),
    stats: {
      overview: async () => neutralStatsOverview(),
      moduleStats: async (moduleId) => neutralModuleStats(moduleId),
    },
    logger: { error: vi.fn() } as unknown as Logger,
  };
}

function initializeBody(id = 1) {
  return {
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'mediarr-test', version: '0.0.0' },
    },
  };
}

async function mount(createServer?: () => McpServer): Promise<{
  url: string;
  live: Map<string, SessionData>;
  sessionStore: SessionStore;
}> {
  const sessionStore = fakeSessionStore();
  // The bearer resolver stands in for the token service: AGENT_TOKEN and
  // ADMIN_TOKEN resolve to their sessions (the role-gate tests drive both),
  // everything else — including a token removed from `live` to simulate
  // revocation — does not.
  const live = new Map<string, SessionData>([
    [AGENT_TOKEN, AGENT_SESSION],
    [ADMIN_TOKEN, ADMIN_SESSION],
  ]);
  const resolveSession = async (plaintext: string): Promise<SessionData | null> =>
    live.get(plaintext) ?? null;
  const app = express();
  // Mirrors app.ts: JSON bodies parsed before the routers run.
  app.use(express.json());
  app.use(cookieParser());
  app.use(
    '/api/v1/mcp',
    requireAuth(sessionStore, resolveSession),
    mcpAuthContext(),
    mcpRoutes({ createServer: createServer ?? (() => createMcpServer(stubToolDeps())) }),
  );
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return { url: `http://127.0.0.1:${port}/api/v1/mcp`, live, sessionStore };
}

function sdkClient(url: string, token = AGENT_TOKEN) {
  const client = new Client({ name: 'mediarr-test-client', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  return { client, transport };
}

// callTool's return is a union with a task-style { toolResult } variant;
// the index-signature shape accepts both, and the tools under test always
// answer with text content.
function jsonText(result: Record<string, unknown>): unknown {
  const parts = Array.isArray(result.content) ? result.content : [];
  const text = parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('');
  return JSON.parse(text);
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

describe('MCP endpoint (issue #216)', () => {
  it('completes initialize + tools/list over HTTP with a bearer token', async () => {
    const { url } = await mount();
    const { client, transport } = sdkClient(url);
    await client.connect(transport);

    expect(client.getServerVersion()).toEqual({
      name: MCP_SERVER_NAME,
      version: SERVER_VERSION,
    });
    expect(client.getInstructions()).toBe(MCP_INSTRUCTIONS);
    // The read tools (slice C), add tools (slice D) and manage tools (slice
    // E), registered through the real factory: the wire shape (names,
    // converted input schemas, annotations) is what agents see.
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name)).toEqual([
      'search_library',
      'get_item',
      'get_calendar',
      'get_missing',
      'search_metadata',
      'search_releases',
      'get_library_stats',
      'add_series',
      'add_movie',
      'add_artist',
      'set_artist_mbid',
      'add_author',
      'add_book',
      'set_monitored',
      'assign_quality_profile',
      'list_quality_profiles',
      'trigger_import',
      'trigger_metadata_refresh',
      'trigger_regrade',
      'grab_release',
    ]);
    const READ_TOOLS = new Set([
      'search_library',
      'get_item',
      'get_calendar',
      'get_missing',
      'search_metadata',
      'search_releases',
      'get_library_stats',
      'list_quality_profiles',
    ]);
    // The trigger tools queue work per call — not idempotent in effect,
    // even though their fixed job ids/dedupe collapse concurrent ones — and
    // grab_release pushes a new grab per call (#504).
    const NON_IDEMPOTENT_TOOLS = new Set([
      'trigger_import',
      'trigger_metadata_refresh',
      'trigger_regrade',
      'grab_release',
    ]);
    // It can replace the id that is there (#714 review).
    const DESTRUCTIVE_TOOLS = new Set(['set_artist_mbid']);
    for (const tool of tools.tools) {
      expect(tool.annotations).toEqual(
        READ_TOOLS.has(tool.name)
          ? { readOnlyHint: true }
          : NON_IDEMPOTENT_TOOLS.has(tool.name)
            ? { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
            : {
                readOnlyHint: false,
                destructiveHint: DESTRUCTIVE_TOOLS.has(tool.name),
                idempotentHint: true,
              },
      );
    }
    expect(
      Object.keys(
        tools.tools.find((tool) => tool.name === 'search_library')?.inputSchema?.properties ?? {},
      ),
    ).toEqual(['query', 'module', 'limit']);
    expect(
      Object.keys(
        tools.tools.find((tool) => tool.name === 'get_library_stats')?.inputSchema?.properties ??
          {},
      ),
    ).toEqual(['module', 'limit', 'offset']);
    expect(
      Object.keys(
        tools.tools.find((tool) => tool.name === 'add_series')?.inputSchema?.properties ?? {},
      ),
    ).toEqual(['tmdbId']);
    expect(
      Object.keys(
        tools.tools.find((tool) => tool.name === 'add_book')?.inputSchema?.properties ?? {},
      ),
    ).toEqual(['workKey']);
    expect(
      Object.keys(
        tools.tools.find((tool) => tool.name === 'set_artist_mbid')?.inputSchema?.properties ?? {},
      ),
    ).toEqual(['artistId', 'artistMbid', 'replace']);
    expect(
      Object.keys(
        tools.tools.find((tool) => tool.name === 'set_monitored')?.inputSchema?.properties ?? {},
      ),
    ).toEqual(['entity', 'id', 'monitored']);
    expect(
      Object.keys(
        tools.tools.find((tool) => tool.name === 'assign_quality_profile')?.inputSchema
          ?.properties ?? {},
      ),
    ).toEqual(['entity', 'id', 'profileId']);
    expect(
      Object.keys(
        tools.tools.find((tool) => tool.name === 'trigger_import')?.inputSchema?.properties ?? {},
      ),
    ).toEqual(['module']);
    expect(
      Object.keys(
        tools.tools.find((tool) => tool.name === 'grab_release')?.inputSchema?.properties ?? {},
      ),
    ).toEqual(['module', 'id', 'releaseHandle']);

    // The bearer path reaches real tool execution end to end.
    const missing = await client.callTool({ name: 'get_missing', arguments: {} });
    expect(jsonText(missing)).toEqual({ episodes: [], total: 0, truncated: false });

    // The stats tool (#265) answers the same way: the neutral stub's empty
    // overview comes back through the wire and the DTO validation intact.
    const stats = await client.callTool({ name: 'get_library_stats', arguments: {} });
    expect(jsonText(stats)).toEqual(neutralStatsOverview());

    // The TV answer pages its per-series list, and the wire takes the inputs.
    const tvStats = await client.callTool({
      name: 'get_library_stats',
      arguments: { module: 'tv', limit: 10, offset: 0 },
    });
    expect(jsonText(tvStats)).toEqual({
      ...neutralModuleStats('tv'),
      perSeriesCompletion: { items: [], total: 0, truncated: false },
    });
    const zeroLimit = await client.callTool({
      name: 'get_library_stats',
      arguments: { module: 'tv', limit: 0 },
    });
    expect(zeroLimit.isError).toBe(true);

    await client.close();
  });

  it('authenticates a cookie session and runs a read tool through it', async () => {
    const { url, sessionStore } = await mount();
    // A real session row in the store, minted through the same helper the
    // login route uses — the cookie path is the browser half of the dual
    // auth model, and it must reach the tools exactly like a bearer token.
    const { token } = await createSession(sessionStore, {
      userId: USER_ID,
      username: AGENT_SESSION.username,
      role: AGENT_SESSION.role,
      epoch: AGENT_SESSION.epoch,
    });
    const client = new Client({ name: 'mediarr-test-client', version: '0.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { cookie: `${SESSION_COOKIE}=${token}` } },
    });
    await client.connect(transport);

    const missing = await client.callTool({ name: 'get_missing', arguments: {} });
    expect(jsonText(missing)).toEqual({ episodes: [], total: 0, truncated: false });

    await client.close();
  });

  it('gates the add tools by role: user tokens are forbidden, admin tokens reach the service', async () => {
    const { url } = await mount();
    // The user-role token passes auth but not the tool gate — the static
    // reason code comes back and the stub service is never reached.
    const { client: userClient, transport: userTransport } = sdkClient(url);
    await userClient.connect(userTransport);
    const forbidden = await userClient.callTool({
      name: 'add_series',
      arguments: { tmdbId: 95557 },
    });
    expect(jsonText(forbidden)).toEqual({ error: 'forbidden' });
    const forbiddenBook = await userClient.callTool({
      name: 'add_book',
      arguments: { workKey: 'OL1W' },
    });
    expect(jsonText(forbiddenBook)).toEqual({ error: 'forbidden' });
    const forbiddenMbid = await userClient.callTool({
      name: 'set_artist_mbid',
      arguments: { artistId: ADMIN_USER_ID, artistMbid: 'b10bbbfc-cf9e-42e4-be9e-49eafdd54694' },
    });
    expect(jsonText(forbiddenMbid)).toEqual({ error: 'forbidden' });
    await userClient.close();

    // The admin token passes the gate: the neutral stub answers
    // provider_not_configured, which only an ungated call can produce.
    const { client: adminClient, transport: adminTransport } = sdkClient(url, ADMIN_TOKEN);
    await adminClient.connect(adminTransport);
    const reached = await adminClient.callTool({
      name: 'add_movie',
      arguments: { tmdbId: 27205 },
    });
    expect(jsonText(reached)).toEqual({ error: 'provider_not_configured' });
    // The music/books stubs answer not_found — the neutral marker there,
    // since an anonymous provider has no provider_not_configured to answer.
    const reachedBook = await adminClient.callTool({
      name: 'add_book',
      arguments: { workKey: 'OL1W' },
    });
    expect(jsonText(reachedBook)).toEqual({ error: 'not_found' });
    // set_artist_mbid's stub answers the same not_found, which the tool
    // maps to its own artist_not_found code (#642).
    const reachedMbid = await adminClient.callTool({
      name: 'set_artist_mbid',
      arguments: { artistId: ADMIN_USER_ID, artistMbid: 'b10bbbfc-cf9e-42e4-be9e-49eafdd54694' },
    });
    expect(jsonText(reachedMbid)).toEqual({ error: 'artist_not_found' });
    await adminClient.close();
  });

  it('gates the manage tools by role: user tokens are forbidden, admin tokens reach the service', async () => {
    const { url } = await mount();
    // Every slice-E tool is admin-gated: the user-role token passes auth
    // but not the tool gate, on every one of them.
    const { client: userClient, transport: userTransport } = sdkClient(url);
    await userClient.connect(userTransport);
    for (const [name, args] of [
      ['set_monitored', { entity: 'series', id: ADMIN_USER_ID, monitored: true }],
      ['assign_quality_profile', { entity: 'series', id: ADMIN_USER_ID, profileId: null }],
      ['list_quality_profiles', { module: 'tv' }],
      ['trigger_import', { module: 'tv' }],
      ['trigger_metadata_refresh', { module: 'tv' }],
      ['trigger_regrade', { module: 'tv' }],
    ] as const) {
      const gated = await userClient.callTool({ name, arguments: args });
      expect(jsonText(gated)).toEqual({ error: 'forbidden' });
    }
    await userClient.close();

    // The admin token passes the gate: the neutral manage stub answers, so
    // the toggle comes back as the state the tool was told to set, and the
    // trigger tools answer the stub's job id.
    const { client: adminClient, transport: adminTransport } = sdkClient(url, ADMIN_TOKEN);
    await adminClient.connect(adminTransport);
    const toggled = await adminClient.callTool({
      name: 'set_monitored',
      arguments: { entity: 'series', id: ADMIN_USER_ID, monitored: true },
    });
    expect(jsonText(toggled)).toEqual({ id: ADMIN_USER_ID, monitored: true });
    const triggered = await adminClient.callTool({
      name: 'trigger_regrade',
      arguments: { module: 'tv' },
    });
    expect(jsonText(triggered)).toEqual({ jobId: 'job-id' });
    await adminClient.close();
  });

  it('gates the grab tool by role: user tokens are forbidden, admin tokens reach the service', async () => {
    const { url } = await mount();
    // The user-role token passes auth but not the tool gate.
    const { client: userClient, transport: userTransport } = sdkClient(url);
    await userClient.connect(userTransport);
    const gated = await userClient.callTool({
      name: 'grab_release',
      arguments: { module: 'tv', id: ADMIN_USER_ID, releaseHandle: 'handle-1' },
    });
    expect(jsonText(gated)).toEqual({ error: 'forbidden' });
    await userClient.close();

    // The admin token passes the gate: the neutral grab stub answers the
    // valid outcome, which only an ungated call can produce.
    const { client: adminClient, transport: adminTransport } = sdkClient(url, ADMIN_TOKEN);
    await adminClient.connect(adminTransport);
    const grabbed = await adminClient.callTool({
      name: 'grab_release',
      arguments: { module: 'tv', id: ADMIN_USER_ID, releaseHandle: 'handle-1' },
    });
    expect(jsonText(grabbed)).toEqual(neutralGrabOutcome());
    await adminClient.close();
  });

  it('rejects missing, invalid, and revoked tokens with the REST 401 envelope', async () => {
    const { url, live } = await mount();
    const post = (headers: Record<string, string>) =>
      fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: MCP_ACCEPT, ...headers },
        body: JSON.stringify(initializeBody()),
      });

    const missing = await post({});
    expect(missing.status).toBe(401);
    await expect(missing.json()).resolves.toEqual({ error: 'unauthenticated' });

    const invalid = await post({ authorization: 'Bearer mdr_not-a-real-token' });
    expect(invalid.status).toBe(401);
    await expect(invalid.json()).resolves.toEqual({ error: 'unauthenticated' });

    // Revoking the token ends it immediately — slice A's semantics, visible
    // here through the same chain.
    live.delete(AGENT_TOKEN);
    const revoked = await post({ authorization: `Bearer ${AGENT_TOKEN}` });
    expect(revoked.status).toBe(401);
    await expect(revoked.json()).resolves.toEqual({ error: 'unauthenticated' });
  });

  it('serves the standalone SSE stream on GET and tears down on DELETE', async () => {
    const { url } = await mount();
    const controller = new AbortController();
    try {
      const get = await fetch(url, {
        headers: {
          accept: 'text/event-stream',
          authorization: `Bearer ${AGENT_TOKEN}`,
        },
        signal: controller.signal,
      });
      expect(get.status).toBe(200);
      expect(get.headers.get('content-type')).toContain('text/event-stream');
    } finally {
      controller.abort();
    }

    // Stateless DELETE is a no-op teardown that still answers 200.
    const del = await fetch(url, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${AGENT_TOKEN}` },
    });
    expect(del.status).toBe(200);
  });

  it('answers 405 with an Allow header for other methods', async () => {
    const { url } = await mount();
    const put = await fetch(url, {
      method: 'PUT',
      headers: { authorization: `Bearer ${AGENT_TOKEN}` },
    });
    expect(put.status).toBe(405);
    expect(put.headers.get('allow')).toContain('POST');
  });

  it('forwards the auth context to tool handlers via extra.authInfo', async () => {
    // A probe server factory exercises the whole adapter→transport→handler
    // chain the tool slices (C/D/E) will build on. The factory shape matters:
    // the stateless handler builds one server per request and tears it down
    // when that request's response closes, so a single shared instance would
    // be closed mid-flight by an earlier request's cleanup.
    const probe = (): McpServer => {
      const server = new McpServer({ name: MCP_SERVER_NAME, version: SERVER_VERSION });
      server.tool('whoami', (extra) => ({
        content: [{ type: 'text', text: JSON.stringify(extra.authInfo ?? null) }],
      }));
      return server;
    };
    const { url } = await mount(probe);
    const { client, transport } = sdkClient(url);
    await client.connect(transport);

    const result = await client.callTool({ name: 'whoami', arguments: {} });
    expect(jsonText(result)).toEqual({
      token: 'api-token',
      clientId: 'mediarr',
      scopes: [],
      extra: { userId: USER_ID, username: 'agent-owner', role: 'user' },
    });

    await client.close();
  });
});
