/**
 * MCP server identity and tool registry (issues #216/#217/#218/#220/#504).
 *
 * The endpoint is stateless Streamable HTTP (see routes.ts): every request
 * gets a fresh server + transport pair, so nothing here may hold per-client
 * state. Slice C's read tools, slice D's add tools, slice E's manage tools
 * and the grab tool of #504 all register on the server this factory
 * returns.
 */
import { z } from 'zod';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SERVER_VERSION } from '../version.js';
import { createMcpTools, type McpToolContext, type McpToolDeps } from './tools.js';

/** The name clients see in the initialize response. */
export const MCP_SERVER_NAME = 'mediarr';

/**
 * Usage guidance handed to connecting agents at initialize time. It must
 * stay honest about what the endpoint actually does — the text grows with
 * each tool slice (the manage half of the loop arrived with slice E).
 */
export const MCP_INSTRUCTIONS = [
  'Mediarr is a self-hosted media management suite (TV, movies, music, books).',
  'Authenticate with a per-user API token sent as `Authorization: Bearer <token>`; tokens are created and revoked in the web UI under Settings.',
  'This endpoint is stateless: every POST is an independent JSON-RPC exchange, and no Mcp-Session-Id is issued or expected.',
  'Read tools are available: search_library, get_item, get_calendar, get_missing, search_metadata, search_releases and get_library_stats. get_library_stats answers the library statistics: the cross-module overview by default — its libraries list is admin-only, like the REST route — or one module\'s stat set when module names it, hidden modules included.',
  'Mutation tools: add_series, add_movie, add_artist, add_author and add_book track a new item from its provider id, and set_artist_mbid gives a tracked artist its MusicBrainz id — admin tokens only. Re-adding an already-tracked item is safe and answers created: false, but re-adding an artist or author also adds and downloads the albums or books it lacks. title_conflict means the library holds an unidentified item with the same title or name that may be the one asked for: a series or movie has to be identified in the web UI first, an artist with set_artist_mbid, and an author or book cannot be identified yet. add_book answers ambiguous_author when a work names no single author.',
  'Manage tools, admin tokens only: set_monitored toggles an entity\'s monitored flag (entity: series, movie, artist, album, author or book); assign_quality_profile assigns a quality profile (entity: series, movie, artist or author; a null profileId resets the entity to its module\'s default) and queues the module\'s re-grade sweep; list_quality_profiles lists the profiles to assign; trigger_import, trigger_metadata_refresh (tv and movies only) and trigger_regrade queue the library jobs and answer jobId.',
  'Grab tool, admin tokens only: grab_release pushes a release returned by search_releases — its releaseHandle, the module, and the tracked library id — into the module\'s default download client and records the grab for the import sweep. A release_expired answer means the handle outlived its search result: search again. Signed download links never appear in tool output; release handles replace them.',
  'A failing tool answers an isError result whose text is a static reason code.',
].join(' ');

const TOOL_CONTEXT_SCHEMA = z.object({
  userId: z.string(),
  username: z.string(),
  role: z.enum(['admin', 'user']),
});

/**
 * The caller context a tool runs for, parsed from the SDK's per-request
 * AuthInfo — mcpAuthContext put the resolved session's userId/username/role
 * there. A missing or malformed context yields null: the mutation tools
 * treat that as non-admin and answer forbidden, failing closed.
 */
export function toolContextFrom(
  extra: { authInfo?: AuthInfo } | undefined,
): McpToolContext | null {
  const parsed = TOOL_CONTEXT_SCHEMA.safeParse(extra?.authInfo?.extra);
  return parsed.success ? parsed.data : null;
}

export function createMcpServer(deps: McpToolDeps): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: SERVER_VERSION },
    {
      instructions: MCP_INSTRUCTIONS,
      // Declaring the tools capability makes the SDK register the
      // tools/list + tools/call handlers eagerly. Without it they register
      // lazily on the first tool() call, so an empty registry would answer
      // tools/list with -32601 "Method not found" instead of an empty list.
      capabilities: { tools: { listChanged: true } },
    },
  );
  for (const tool of createMcpTools(deps)) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
      },
      // The SDK delivers args pre-validated against the tool's schema and
      // the per-request auth context as extra; the re-parse inside each
      // handler types the internals, and toolContextFrom maps the caller
      // onto the role gate the mutation tools enforce. The cast bridges
      // the untyped loop.
      (args, extra) => tool.run((args ?? {}) as Record<string, unknown>, toolContextFrom(extra)),
    );
  }
  return server;
}
