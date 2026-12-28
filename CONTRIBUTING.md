# Contributing to Mediarr

Thanks for your interest! Mediarr is a large, multi-milestone project; the
ground rules below keep it shippable.

## Ground rules

1. **Everything goes through a PR.** `main` is protected: CI must pass before
   anything merges, and direct pushes are disabled.
2. **Every PR references an issue** (`Fixes #123`). If no issue exists, open
   one first — even for small changes.
3. **Run the gates before pushing:** `npm run preflight` (lint →
   translations → build → typecheck → test → prod-dependency audit). Install
   the pre-push hook with `bash scripts/install-hooks.sh` so git enforces this
   for you.
4. **Every bug gets a test first.** When fixing a bug, add a test that
   reproduces it and fails before the fix lands.
5. **Disclose AI assistance.** If AI tooling wrote part of your change, say so
   in the PR description. It changes review intensity, not welcome-ness.

## Dev setup

```bash
npm ci
docker compose up -d postgres redis
bash scripts/install-hooks.sh
ADMIN_USERNAME=admin ADMIN_PASSWORD=dev-password-only npm run dev:server
npm run dev:web
```

See the [README](README.md) for the full configuration table.

## Conventions

- TypeScript everywhere, ESM, strict mode. No `any` without a comment.
- Database changes go through Drizzle: edit `packages/db/src/schema.ts`, then
  `npm run db:generate` and commit the generated migration. CI verifies
  migrations apply to a clean database.
- New media types are **modules** implementing `@mediarr/module-api`
  (`packages/module-api/src/index.ts`). Read `QWEN.md` for the architecture map.
- Tests live next to the code (`*.test.ts`) and run via root `npm test`
  (vitest). Test decision logic and security-sensitive paths, not plumbing.
- The tests of the library scanner and the file reader also run against Postgres
  when `TEST_DATABASE_URL` is set, as in CI. Those of the file reader need
  `ffmpeg` too, and skip what they cannot run without it. They create a database of their own on
  that server and drop it afterwards.
- Changes to a library import engine are verified against a real database
  with `npm run verify:import` (throwaway `postgres:18-alpine` container;
  needs `npm run build` first). Full deployment-path E2Es live in
  `scripts/e2e/` (see its README).
- CodeQL workflow/config changes must pass `npm run check:codeql` before
  push — the pre-push hook runs it automatically. It catches the wiring
  traps that cost PR #91 four pushes: init's `config` input takes inline
  YAML content while `config-file` takes a path, and a config file no step
  references is silently dead.
- The [stability contract](RELEASE.md#stability-contract) is enforced in
  review: a change that breaks a promised API surface, environment
  variable, or upgrade path requires a MAJOR release and a release-notes
  entry. Additive changes ship within a MINOR.

## Text in the web app

Text that users see, including page titles, error messages and labels for
screen readers, lives in `apps/web/src/locales/en.json`, not in components.

1. Add the text to `en.json`, grouped by page and sorted by key. Write whole
   sentences: word order differs between languages, so don't join parts.
2. Use it with `const { t } = useTranslation()` and `t('signIn.title')`. Values
   go in as `{{name}}`. For a text with a number, add a `_one` and an `_other`
   key and call `t('key', { count })`.
3. Add the component to the hard-coded text rule in `eslint.config.mjs`, so
   that no text slips back in.
4. Run `npm run dev:long-text`. It shows longer text in brackets: a missing
   bracket means the text is cut off, and text without brackets is still
   hard-coded.

`npm run typecheck` fails on a key that `en.json` lacks, and
`npm run check:translations` on missing, unused and unsorted keys. It reads
the code, so write keys out instead of building them from parts. Tests look
for the English text; a plain `render()` has it.

Pages that are not converted yet keep their text in the components until
their part of #439. New pages start with `en.json`.

## Commit style

- Imperative mood, scoped: `server: add session revocation on logout`
- Reference issues in the body (`Fixes #123`), not the subject line.

## Milestones

Features are organized into numbered milestones (M1, M2, …), and fixes into
point-release milestones (v0.9.2, v0.9.3, …); see the issue tracker. Pick
issues from the oldest incomplete milestone unless discussing otherwise.