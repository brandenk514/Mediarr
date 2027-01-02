# Security Policy

## Supported versions

Mediarr is pre-1.0. Security fixes apply to the latest release (and the latest
`main` until the first stable tag). Older versions are not patched — upgrade.

## Reporting a vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Use GitHub's private vulnerability reporting instead:

1. Open the [Security tab](https://github.com/brandenk514/Mediarr/security/advisories) of this repository.
2. Click **"Report a vulnerability"** (private vulnerability reporting).

If that option is not available yet, email the repository owner via the contact
address on their GitHub profile instead, and say that it is a security report.

### What to include

- A description of the issue and its impact
- Reproduction steps (PoC code, config, or traffic captures)
- Affected version/commit and deployment method (Docker Compose, source, …)
- Anything you think we should know about exposure in the wild

### What to expect

- Acknowledgement within **3 business days**
- A status update within **7 days**
- Credit in the release notes when the fix ships, unless you prefer otherwise

## Scope notes

- Mediarr stores credentials for your indexers, download clients and mail server.
  They are encrypted at rest (AES-256-GCM, key from `CREDENTIAL_KEY`). Reports
  about key handling, session management, or auth bypass are high priority.
- The `CREDENTIAL_KEY` format and the session-cookie contract are part of the
  [stability contract](RELEASE.md#stability-contract): from 1.0 they change
  only in a MAJOR release, so stored credentials and sessions keep working
  across upgrades.
- Mediarr is **not designed to be exposed directly to the internet**. It should
  run behind a reverse proxy with TLS on a trusted network. The session cookie
  is `Secure` by default; `ALLOW_INSECURE_HTTP=true` turns that off for home
  networks without a certificate, and is off unless someone sets it.
- **Mediarr serves the media files themselves**, to signed-in users only, and only from the
  media folders that an admin added. No request names a path: a player gets a session for
  one title, which nobody else can use. When the user signs out or loses access, a
  file that is being sent stops within seconds, and the session itself ends after five
  minutes without use. Every path is checked again before a file is opened, links in it
  included.
- **Media files and downloads are untrusted input.** The server reads their names, tags
  and contents, and runs ffprobe and ffmpeg on them, without a shell and without passing
  on its environment. They get the open file and are told to open no other file or address.
  That is a setting of theirs and not a sandbox: they run as the same user as the server,
  so a flaw in ffmpeg itself could reach whatever the server can. Reports about a file
  that makes Mediarr read outside the media folders, run something or stop working are
  welcome.
- Request access logs redact the `cookie` and `authorization` headers, so
  session tokens never reach `docker logs` or a log aggregator. Tokens logged
  by deployments updated before this fix expire with the session TTL (7 days).

## Security reviews

**Pre-1.0 review — 2026-12-18 ([issue #53](https://github.com/brandenk514/Mediarr/issues/53)).**
A full self-review of auth, sessions, credential encryption, input validation
and the dependency surface against `main`, plus cross-cutting checks
(request logging, headers, the Docker runtime and CI permissions). The
findings checklist with per-item dispositions lives in the issue; the
substantive fixes ship as fix-forward PRs cut from it. The issue's
external-review clause is recorded as N/A: the project has no external
reviewer yet, and the clause is revisited if one is found before 1.0.

Standing acceptances from that review (revalidated at each release):

- **SSRF-shaped fetches are product-inherent.** Indexer and download-client
  URLs are admin-configured, and the server fetches them (connectivity
  probes, indexer searches) — the same trust model as
  Sonarr/Prowlarr. Stored URLs are normalized (http(s) only; no userinfo,
  query or fragment).
- **bcrypt cost 10, with its universal 72-byte truncation**, is accepted:
  the cost meets current guidance, and tightening the password schema would
  risk locking out existing long-password users.
- **No CREDENTIAL_KEY rotation mechanism.** Rotating the key means
  re-entering every stored credential (indexers, download clients); GCM's
  auth tag makes a wrong-key decrypt fail loudly instead of returning
  garbage.
- **The SPA ships without a Content-Security-Policy.** The app has no
  HTML-injection sinks (no `dangerouslySetInnerHTML`, `innerHTML` or
  `eval`), and a strict CSP would fight the Vite build's inline styles;
  revisit if a sink is ever introduced.
- **Rate limiting covers logins.** User-scoped search endpoints reach
  external providers on behalf of signed-in users — trusted household users
  on a trusted network; revisit if the exposure widens.

Dependency advisories found during the review (the docs-site vite/esbuild
subtree — dev-only) were fixed rather than accepted: a scoped npm override
pins vitepress's vite to 6.4.6 (issue #53), so a full `npm audit` is clean
and the production gate (`npm audit --omit=dev --audit-level=high`) stays
at 0 in CI.

## AI assistance disclosure

This project is built with AI assistance. All security-relevant code paths
(auth, sessions, credential encryption) are covered by automated tests and
scanned by CodeQL (`security-extended`) and dependency audits in CI.