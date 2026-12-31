# Agent access (MCP)

Mediarr exposes your library to AI agents over the [Model Context
Protocol](https://modelcontextprotocol.io): search the tracked libraries, add
new titles from the metadata providers, manage monitoring and quality
profiles, and grab releases into the download clients. Nothing extra runs —
the MCP endpoint is part of the existing server, on the same origin as the
REST API.

## Connecting

The endpoint speaks the **Streamable HTTP** transport:

```text
https://<your-mediarr-host>/api/v1/mcp
```

Same host, port, and TLS as the web UI — it sits behind the same reverse
proxy as everything else, with no extra port, process, or environment
variable. The endpoint is stateless: every request stands on its own, with no
MCP session to resume.

## Authentication: per-user API tokens

Agents authenticate with a per-user **API token**, sent as a bearer
credential:

```text
Authorization: Bearer mdr_…
```

Create a token in the web UI — **Settings → General → API tokens → New
token**. The full token is shown **exactly once**, at creation: copy it then,
because the server stores only a SHA-256 digest and cannot show it again.
Each user may hold up to 25 tokens, and the listing shows every token's name,
display prefix, and last-used time, so you can tell which ones are still
live. An admin can switch the list between **Mine** and **All users**.

A token acts with **its user's permissions** and nothing more:

- A regular user's token can use the read tools; the admin-only tools answer
  `forbidden`.
- An admin's token can do everything the admin can do in the UI.
- The user's role is re-read on every request, so a role change takes effect
  immediately.

Tokens survive password changes and role changes; only **revocation** — from
the same settings screen, or `DELETE /api/v1/auth/tokens/:id` — or **user
deletion** ends one. Revocation takes effect on the next request. Under
**All users**, an admin can revoke every user's tokens.

### Example agent configs

**Claude Code**:

```bash
claude mcp add --transport http mediarr https://mediarr.example.com/api/v1/mcp \
  --header "Authorization: Bearer mdr_your-token-here"
```

**Claude Desktop** — add Mediarr as a [custom
connector](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp)
in the app's settings: enter the endpoint URL, choose the API key sign-in
method, and send the token as `Authorization: Bearer`. Its
`claude_desktop_config.json` file is for local servers only. Custom connectors
connect from Anthropic's cloud, not from your computer, so they cannot reach a
Mediarr that is only available on your own network; use a client that runs
locally, such as Claude Code, for that.

**Other clients** — any MCP client that supports Streamable HTTP with custom
headers works the same way: point it at the endpoint URL and send the bearer
header. Many read a JSON config along these lines; the exact keys vary by
client:

```json
{
  "mcpServers": {
    "mediarr": {
      "type": "http",
      "url": "https://mediarr.example.com/api/v1/mcp",
      "headers": {
        "Authorization": "Bearer mdr_your-token-here"
      }
    }
  }
}
```

An invalid or revoked token is refused with `401`.

## Tools

The read tools answer with the same shapes the web UI and REST API use, and
are available to any signed-in user's token:

| Tool | What it answers |
|---|---|
| `search_library` | Text search across the tracked libraries: TV series, movies, music artists and albums, book authors and books. |
| `get_item` | Full detail for one tracked entity, by module and library id. |
| `get_calendar` | TV episodes airing inside a date window. The other media types are only on the calendar page and its REST route. |
| `get_missing` | Monitored TV episodes that are past their air date and still missing a file. |
| `search_metadata` | The metadata provider search of a module — TMDB for TV and movies, MusicBrainz for artists, OpenLibrary for authors and books. |
| `search_releases` | Indexer releases for a module. Download links are left out because they can carry indexer credentials; each hit carries a `releaseHandle` that `grab_release` consumes. |
| `get_library_stats` | Library statistics — the cross-module overview by default, or one module's stat set when `module` names it. The overview's libraries list is admin-only, like the REST route. For TV, the per-series list is paged with `limit` and `offset`. |

The tools below are **admin-only** — the token's user must be an admin:

| Tool | What it does |
|---|---|
| `add_series` | Track a new TV series from TMDB, seeding its episodes. |
| `add_movie` | Track a new movie from TMDB. |
| `add_artist` | Track a music artist from MusicBrainz, seeding its release groups as albums. |
| `set_artist_mbid` | Give a tracked artist its MusicBrainz id — the id `add_artist`'s `title_conflict` asks for. MusicBrainz has to know the id. An artist identified already keeps its id, unless `replace` is `true`. |
| `add_author` | Track a book author from OpenLibrary, seeding their works as books. |
| `add_book` | Track a new book from OpenLibrary by work key. |
| `set_monitored` | Set or clear an entity's monitored flag — the toggle the library pages use. |
| `assign_quality_profile` | Assign a quality profile; clearing it resets the entity to its module's default. |
| `list_quality_profiles` | List a module's quality profiles — ids, names, defaults, and accepted qualities. |
| `trigger_import` | Queue a module's library import. |
| `trigger_metadata_refresh` | Queue a metadata-refresh sweep (TV and movies). |
| `trigger_regrade` | Queue a re-grade sweep of the tracked files. |
| `grab_release` | Push a `search_releases` hit into the module's download client. |

The add and manage tools run the same services the web UI's own actions run,
so what an agent does is exactly what an admin can do by hand. `search_releases`
hands out `releaseHandle`s that `grab_release` resolves back to the full
release: the credential-bearing download link never appears in tool output,
and a handle expires 30 minutes after the search — a grab answering
`release_expired` means search again.

Tool failures answer static reason codes (`not_found`, `forbidden`,
`provider_not_configured`, …) rather than raw internals.

## Security notes

- **Tokens are high-entropy machine secrets.** They are stored as SHA-256
  digests — the plaintext exists only in the one creation response. Treat a
  leaked token like a leaked password: revoke it and mint a replacement.
- **A token is its user.** It carries no permissions of its own; the user's
  role is re-read per request, and state-changing tools are admin-gated on
  top of that.
- **Revocation is immediate** and cascades with user deletion. The
  last-used tracking (written at most hourly) shows which tokens are still
  in use.
- **Tool output never carries indexer credentials.** Release search strips
  the credential-bearing download link; the grab flow works through the
  opaque, user-bound `releaseHandle` instead.
- **No configuration.** The endpoint and the token system need no
  environment variables or compose changes — see the [configuration
  reference](/configuration) for what Mediarr does ask you to set.