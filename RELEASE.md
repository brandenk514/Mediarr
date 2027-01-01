# Releases: what "stable" actually promises

Mediarr is pre-1.0: until a 1.0 ships, every release can change anything. This
document is the standard the project is moving to, so that "stable" means
something before anyone depends on it.

Semantic versioning (semver) is `MAJOR.MINOR.PATCH`:

- **PATCH** (`1.0.0` → `1.0.1`): bug fixes only. Always safe to take.
- **MINOR** (`1.0.1` → `1.1.0`): new features, nothing existing breaks.
- **MAJOR** (`1.1.0` → `2.0.0`): something breaks, and you need to read the
  notes before upgrading.

## Release cycle

Every version goes through up to three stages. The name says what to expect:

| Stage | Tag | What goes in | Who it is for |
|---|---|---|---|
| Beta | `v0.12.0-beta.1` | New features are still going in | Anyone who wants to try them and can live with changes |
| Release candidate | `v0.12.0-rc.1` | Only fixes; the features are finished | Anyone who wants to help test the next stable version |
| Stable | `v0.12.0` | Nothing new since the last candidate | Everyone |

**Beta.** Release one whenever there is something worth trying, about once a
week, and always after a risky change, such as one to the database or to
existing libraries. Unfinished features stay hidden. A version can skip its
betas when everything planned for it is already done.

**Release candidate.** Release `rc.1` when the version's milestone is done. It
runs on a real install, with a real library, for about a week. Every fix in that
week means a new candidate (`rc.2`, `rc.3`); only a big fix restarts the week.

**Stable.** When the week ends without a serious bug, release the last candidate
again under the final version number, with no other changes.

**Urgent fixes** to a stable version come out right away as `v0.12.1`, `v0.12.2`
and so on, without a beta or candidate. Only the newest stable version gets
them. If an older one is released anyway, `latest` stays on the newest.

### What each release publishes

The release workflow goes by the tag: one with a `-` in it is a pre-release.

| | Beta and candidate | Stable |
|---|---|---|
| Image tags | Only its own, such as `0.12.0-rc.1` | Its own, such as `0.12.0`, and `latest` |
| GitHub Release | Marked as a pre-release | Shown as "Latest" |
| [Documentation site](https://brandenk514.github.io/Mediarr/) | Replaced by this version's | Replaced by this version's |

So an install that follows `latest` never gets a beta or candidate. To try one,
set `MEDIARR_VERSION` in `.env` to its image tag and take a backup first.

Going back to an older version needs [a restore](#upgrades--rollbacks), also from
a beta of the next version to a fix for the current one. An install that tests a
candidate should therefore not take a beta of the next version in the same week.

### Branches

- Betas are tagged on `main`.
- `rc.1` starts the version's own branch, such as `release/v0.12`. All its
  candidates, the stable version and its urgent fixes are tagged there, so new
  features can keep going into `main`.
- CI runs on `main` and on `release/*` branches. The release workflow refuses a
  tag whose commit is on neither `main` nor the release branch of that same
  version, or whose checks are not all green.
- `release/*` branches need the same protection as `main`: changes only through a
  pull request, no force pushes and no deletion. The release workflow publishes
  what is on them, so a direct push could be released without a review.
- A fix goes into `main` first, then into the release branch: a pull request
  with `git cherry-pick -x -m 1 <merge commit>` (without `-m 1` if it was
  squashed). Fix it only on the release branch if `main` no longer has the code.
- **Keep database migrations off the release branch.** The migrator applies only
  migrations that are newer than the last one it ran. If a release branch gets a
  migration that is newer than one already on `main`, upgrading from that
  release silently skips the one from `main`. If a fix can't do without a
  migration:
  - **`main` has no other migrations that the release branch lacks:** cherry-pick
    the fix with its migration, unchanged, like any other fix.
  - **`main` has others, and the version is still a candidate:** merge `main` into
    the release branch with a pull request (a merge commit, not a squash) and tag
    the next candidate there. The version then also contains everything else that
    is new on `main`, so the week starts again.
  - **`main` has others, and the version is already stable:** the fix can't come
    out as an urgent fix. Release the next version early instead, from `rc.1`.

### Making a release

1. **For `rc.1` only:** create the branch from the commit on `main` that is to be
   released, for example `git push origin <commit>:refs/heads/release/v0.12`.
2. Open a pull request titled `chore: release v0.12.0-rc.1` that sets the version
   in `package.json`, `apps/server/package.json` and `package-lock.json`. A beta's
   goes into `main`, any other into the release branch. Merge it once it is green.
3. Write the release notes: what is new, what to do before upgrading, and known
   limits. A stable version's notes cover everything since the last stable one,
   not only since the last candidate.
4. Tag the merge commit and push the tag:

   ```bash
   git tag -a v0.12.0-rc.1 <merge commit> -m v0.12.0-rc.1
   git push origin v0.12.0-rc.1
   ```

5. **Merge nothing else into that branch until the release run's `gate` job has
   passed.** A newer merge cancels the CI run of the tagged commit, and the gate
   then refuses the release.
6. When the run is done, put the notes above the list of pull requests that the
   workflow wrote into the GitHub Release.

If a release fails because of the workflow itself, re-running it does not pick up
a later fix: a re-run uses the workflow as it was at the tag. Release the next
number instead. To try the workflow without releasing anything, start it by hand
on the branch; that publishes only `dryrun-*` images.

## Stability contract

The semver rules above only mean something if "breaks" is defined. This is
that definition — the compatibility promise Mediarr makes **from `1.0.0`
onward**. Until then the pre-1.0 policy applies: every release can change
anything.

From 1.0, the surfaces below do not break within a major version. Breaking
one requires a MAJOR release, and the release notes must say what changed
and how to migrate. Additive changes — new endpoints, new optional
variables, new DTO fields, new error codes — are MINOR and need no special
treatment.

### Public API

- The `/api/v1` prefix is stable. Existing route paths keep answering at
  the same URL; new routes may be added under any existing prefix.
- Wire shapes are the zod DTOs exported from `@mediarr/shared`
  (`packages/shared/src/api.ts`). Existing fields keep their name, type,
  and meaning across MINOR releases; new fields may be added. Renaming,
  removing, or reinterpreting a field is a MAJOR change.
- Errors answer `{ "error": "<reason_code>" }` with a static reason code.
  The envelope is stable; reason codes are only added, never repurposed.
- The session contract is stable: the `mediarr_session` cookie (httpOnly,
  7-day TTL) and the `admin`/`user` role model. So is the response shape
  of `GET /api/v1/health`.
- New media types arrive as modules mounted at `/api/v1/modules/:id`
  implementing `@mediarr/module-api`; module ids and the descriptor shape
  are part of the contract.

### Configuration and environment

- Every environment variable documented in the README configuration table
  keeps its name, meaning, and default: `NODE_ENV`, `PORT`, `DATABASE_URL`,
  `REDIS_URL`, `LOG_LEVEL`, `TRUST_PROXY_HOPS`, `ALLOW_INSECURE_HTTP`, the four `LOGIN_*`
  throttling variables, `ADMIN_USERNAME`/`ADMIN_PASSWORD`, `CREDENTIAL_KEY`
  (64-hex-char), and `TMDB_API_KEY`. Renaming, removing, or changing the
  default of an existing variable is a MAJOR change; new variables are always optional
  and arrive in MINOR releases.
- `MEDIARR_VERSION` pins the image tag in `.env` (default `latest`);
  release images bake in the tag they were built from, and the health
  endpoint reports it.
- The compose deployment contract is part of the promise: the required and
  optional `.env` variables, the GHCR image names
  (`ghcr.io/brandenk514/mediarr-server` and `ghcr.io/brandenk514/mediarr-web`),
  and the Postgres 18 / Redis 8 minimums.

### Database upgrades

- The startup migration described in the next section is the only supported
  upgrade mechanism, and CI's `upgrade-path` job exercises it on every pull
  request — the promise is built on tested reality, not hope.
- MINOR upgrades never drop or rename existing user data. Added tables and
  columns are routine; drops and renames require a MAJOR release and an
  entry in the release notes.
- Migrations stay forward-only; rolling back is a restore, not a migration.

### What is not promised

- Internals: the non-DTO exports of `packages/*`, queue job names, Postgres
  table and column names, and the Redis key layout are implementation
  details and can change in any release.
- The web UI's markup, routes, and behavior. The UI ships with the server
  at the same version; it is not an API.

## Upgrades & rollbacks

**Upgrading** means pulling a newer release image (`docker compose pull &&
docker compose up -d`). On boot the server applies pending Drizzle migrations
before it serves traffic — that startup migration is the only supported
upgrade mechanism.

**Migrations are forward-only.** Drizzle Kit does not generate down
migrations, so there is no automatic way back. Rolling back an upgrade is a
restore, not a migration:

1. Stop the stack (`docker compose down`).
2. Restore the Postgres backup you took *before* upgrading (`pg_dump` /
   `pg_restore`).
3. Start the previous image again — set `MEDIARR_VERSION` in `.env` to the
   previous release and `docker compose up -d`.

Running an older build against a migrated database is unsupported: the schema
can contain tables and columns the older code has never seen. Take the
backup first — it is the rollback.

**The upgrade path is tested, not assumed.** On every pull request, CI's
`upgrade-path` job builds the latest stable release tag's schema with that tag's own
migrator, upgrades it with the current code, and boots the server against the
result: the health endpoint, an admin login round-trip through the migrated
schema, and the migration journal are all checked (issue #55).

## Verifying a release

Release images are multi-arch manifest lists (`linux/amd64` + `linux/arm64`)
built by CI from the exact tagged commit — whose check runs must all be green
before anything is published — and signed keylessly with
[cosign](https://github.com/sigstore/cosign): the signing certificate binds
this repository, the release workflow, and the tag, and the signature is
recorded in the [Rekor transparency log](https://rekor.sigstore.dev). Each
image also carries an SBOM attestation (SPDX-JSON, generated from the image
with [syft](https://github.com/anchore/syft)); the SBOMs are attached to the
GitHub Release as readable files.

Install cosign (`brew install cosign`, or see the
[sigstore installation docs](https://docs.sigstore.dev/cosign/installation/)),
then verify a release — swapping the version and image for the one you
pulled:

```bash
VERSION=0.8.0
IMAGE=ghcr.io/brandenk514/mediarr-server

# The signature: built by THIS repo's release workflow, from THIS tag,
# logged in Rekor.
cosign verify "$IMAGE:$VERSION" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github.com/brandenk514/Mediarr/.github/workflows/release.yml@refs/tags/v0.8.0$'

# The SBOM attestation (same identity checks; the payload decodes to the
# SPDX document).
cosign verify-attestation --type spdxjson "$IMAGE:$VERSION" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github.com/brandenk514/Mediarr/.github/workflows/release.yml@refs/tags/v0.8.0$'
```

The same commands apply to `mediarr-web`. `docker buildx imagetools inspect
<image>` shows the per-platform manifests behind the list.
