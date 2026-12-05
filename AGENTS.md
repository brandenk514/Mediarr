# AGENTS.md

Rules for AI agents (and humans) working in this repo.

## What this repo is

Mediarr is a fork of [Seerr](https://github.com/seerr-team/seerr) — a
TypeScript media request manager — being transformed into a self-contained
stack: the Radarr/Sonarr (`*arr`) integrations come out, PostgreSQL + Redis
come in, and the app runs as containers. The transformation is tracked as
GitHub issues #2–#39 across milestones v0.1.0 → v0.5.0 (board:
https://github.com/users/brandenk514/projects/8). Do not add new `*arr`
clients, routes, settings, or UI — that surface is being removed, not
extended. Pick work from the milestone issues and comment on an issue before
starting it.

## Stack & layout

- Frontend: Next.js (pages router) under `src/` — React, Tailwind, SWR,
  react-intl, HeadlessUI, Formik/Yup.
- Backend: Express 5 + TypeORM under `server/`. `server/index.ts` hosts both
  the API (`/api/v1`, Swagger at `/api-docs`, validated against
  `seerr-api.yml`) and Next. Dev server: `pnpm dev` on port 5055.
- Databases: SQLite (default) and PostgreSQL, switched by `DB_TYPE`
  (`server/utils/dbType.ts`). Two migration lineages —
  `server/migration/sqlite` and `server/migration/postgres` — exist until
  #2/#3 consolidate onto Postgres-only: schema changes need a paired
  migration in **both** lineages meanwhile.
- Settings: file-based in `config/settings.json` (`server/lib/settings/`);
  moving them into PostgreSQL is planned (#19), not done.
- Caching: in-process LRU behind a `CacheStore` interface
  (`server/lib/cache.ts`); a Redis-backed store is planned (#5/#6).
- Jobs: in-process `node-schedule` (`server/job/schedule.ts`); a Redis-backed
  queue with workers is planned (#23 onward).
- Tests: unit via node:test (`pnpm test` → `server/test/index.mts`, with
  supertest for API tests), e2e via Cypress (`cypress/`).
- Also in the repo: `docs/` (documentation site), `.github/workflows/`
  (CI and release).

## Gates

CI runs on every pull request and on pushes to `main` (`.github/workflows/`):

- `ci.yml`: `pnpm lint` (ESLint over `server/` and `src/`),
  `pnpm format:check` (Prettier), `pnpm typecheck` (server + client),
  `pnpm build`, `pnpm test` (unit), and an i18n check. The inherited image
  build/publish jobs were removed along with Seerr's image infrastructure;
  container builds and publishing come back with the multi-container stack
  (#33).
- `cypress.yml`: Cypress e2e on PRs touching `src/`, `server/`, `config/`,
  `cypress/`, `cypress.config.ts`, `package.json`, `pnpm-lock.yaml`,
  `next.config.mjs`, or `tsconfig.json` (same path gate on pushes to `main`).
- `pr-validation.yml`: PR titles must be Conventional Commits.

Run the same gates locally before pushing:

```sh
pnpm lint && pnpm format:check && pnpm typecheck && pnpm build && pnpm test
```

Git hooks are installed by `pnpm install` (`bin/prepare.mjs`, skipped in CI):
`pre-commit` runs lint-staged (Prettier over staged files) and `commit-msg`
runs commitlint (Conventional Commits). There is **no pre-push gate** — CI is
the wall. Do not bypass hooks (`--no-verify`) or skip checks to make a red PR
"work". If a gate fails, fix the code and re-run until it passes; never
weaken, skip, or delete a gate to make it pass.

## Tests

- When a bug is reported, first write a test that reproduces it and FAILS.
  Then fix the bug and watch the test pass.
- If a change makes a test fail, fix the code — do not edit the test to match
  the broken behavior. A test file changing in the same commit as the code it
  covers needs an explanation.
- Never add a test that cannot fail (e.g. mocking the very thing under test
  and asserting on the mock's return value).
- Added or changed user-facing strings: run `pnpm i18n:extract` (CI checks
  i18n on PRs).

## Dependencies

- When adding a package (npm), verify it actually exists: check the registry
  page, who publishes it, how old it is, who else uses it. Models sometimes
  invent plausible package names, and attackers register those names waiting
  to be picked up (slopsquatting).
- pnpm only — the `preinstall` script (`only-allow pnpm`) rejects other
  package managers. Never hand-edit `pnpm-lock.yaml`; bumps come from
  `pnpm add`/`pnpm update` reviewed through CI. No dependency bot is
  configured on this repo yet; the inherited Renovate config and its
  helm-hooks workflow were removed as Seerr-only infrastructure. Adding a
  bot (Dependabot or Renovate) is a deliberate decision — the vulnerability
  backlog in the security tab is what should trigger revisiting it.
- Version baseline: `package.json` still carries Seerr's `3.5.2`; the first
  Mediarr release will be v0.1.0 (see RELEASE.md and #37).

## Security & license

- Vulnerabilities go through GitHub private vulnerability reporting (Security
  tab → "Report a vulnerability") per SECURITY.md — never in a public issue,
  PR, discussion, or commit message.
- Keep secrets out of code, logs, and commits; never commit `.env` or
  credential files.
- The project is licensed GPL-3.0-only (see LICENSE) and is a fork of
  MIT-licensed Seerr: preserve the upstream copyright and permission notice
  (see NOTICE) when copying or modifying upstream code.

## Governance docs

CONTRIBUTING.md (how to contribute, AI policy), RELEASE.md (release process
and current blockers), SECURITY.md (vulnerability reporting),
CODE_OF_CONDUCT.md (community standards). This file covers the engineering
rules for agents working in the repo.