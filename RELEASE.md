# Releasing Mediarr

**Status: no releases yet.** Mediarr has no tags and no GitHub releases at
this point. The first planned release is **v0.1.0** — see the open milestones
(v0.1.0 → v0.5.0) and the
[roadmap board](https://github.com/users/brandenk514/projects/8).

The release tooling in this repository is inherited from upstream
[Seerr](https://github.com/seerr-team/seerr) and still targets Seerr's
infrastructure. Retargeting it for Mediarr is planned work:
[#33](https://github.com/brandenk514/Mediarr/issues/33) (CI/CD: multi-container
images and a Mediarr release workflow) and
[#37](https://github.com/brandenk514/Mediarr/issues/37) (release automation:
versioning, changelog and tags). This document describes the pipeline as it
exists today and what has to change before the first Mediarr tag.

## The pipeline (inherited from Seerr)

Pushing a `v*` tag triggers
[`.github/workflows/release.yml`](.github/workflows/release.yml):

```text
git tag vX.Y.Z && git push origin vX.Y.Z
  └── release.yml
      ├── changelog             git-cliff (.github/cliff.toml) generates the
      │                         release notes from Conventional Commits
      ├── create-draft-release  gh release create --draft
      ├── build                 multi-arch image build (linux/amd64,
      │                         linux/arm64; buildx + Actions cache)
      ├── publish               push to Docker Hub (DOCKER_HUB env) and
      │                         ghcr.io/<repo>; semver tags; :latest for
      │                         non-pre-releases
      ├── sign                  cosign signing via GitHub Actions OIDC
      │                         (keyless, Sigstore) plus a Trivy SBOM
      │                         attestation
      ├── verify                cosign verify + verify-attestation against
      │                         the workflow's OIDC identity
      └── publish-release       flip the draft release to published
```

A second workflow,
[`.github/workflows/create-tag.yml`](.github/workflows/create-tag.yml), can
cut the tag for you: dispatch it on `main` and it computes the next version
with `git-cliff --bumped-version`, runs `npm version`, commits the bump, and
pushes the tag — which then triggers `release.yml`. It needs a `COMMIT_KEY`
secret (an SSH key allowed to push).

The main CI workflow, [`.github/workflows/ci.yml`](.github/workflows/ci.yml),
runs on pull requests and on pushes to `main` (this repository's default
branch): lint, `format:check`, typecheck, production build, unit tests, and
an i18n check. The inherited per-architecture image build and publish jobs
were removed along with Seerr's image infrastructure; container builds and
publishing return with the multi-container stack (#33).

## What must change before the first Mediarr release

- **Registry target.** `release.yml` publishes to `DOCKER_HUB: seerr/seerr` —
  Seerr's Docker Hub repository. Retarget to Mediarr's registries (e.g.
  `ghcr.io/brandenk514/mediarr` and/or a Docker Hub repository you control),
  or drop the Docker Hub leg entirely. (#33)
- **Secrets.** This repository currently has **no Actions secrets**. The
  publish and sign jobs need `DOCKER_USERNAME`, `DOCKER_TOKEN_RO`, and
  `DOCKER_TOKEN_RW` (or those jobs get removed/retargeted), and
  `create-tag.yml` needs `COMMIT_KEY`. A tag push today would fail at the
  publish step.
- **Version baseline.** `package.json` carries Seerr's version (`3.5.2`) and
  the repository has no tags, so git-cliff's auto-bump has no Mediarr
  baseline to work from. Decide how the first version is established (the
  roadmap calls it v0.1.0) and where the Conventional Commits history starts.
  (#37)
- **Changelog.** `CHANGELOG.md` is upstream Seerr's generated changelog.
  Decide whether to keep it, reset it at the fork point, or move it. (#37)
- **Stack shape.** Today the build produces a single container from the root
  `Dockerfile`. The roadmap's multi-container stack (app + PostgreSQL +
  Redis) is #13, and the release workflow should match whatever #33 decides.

## Cutting a release

Once the pipeline is retargeted and the registry/secrets items above are
resolved:

```sh
# from a clean checkout of main
git fetch origin --tags
git tag v0.1.0
git push origin v0.1.0
```

or dispatch the **Create tag** workflow (requires `COMMIT_KEY`). Watch the
run:

```sh
gh run list --workflow release.yml
gh run watch <run-id>
```

`release.yml` opens a **draft** release with git-cliff-generated notes and
publishes it automatically once the verify job passes.

## Verifying a release

The workflow signs container images keyless via GitHub Actions OIDC (Sigstore
Fulcio/Rekor). Consumers verify against the workflow identity:

```sh
cosign verify ghcr.io/brandenk514/mediarr:v0.1.0 \
  --certificate-identity "https://github.com/brandenk514/Mediarr/.github/workflows/release.yml@refs/tags/v0.1.0" \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com"
```

An SBOM is generated with Trivy and attached as a build attestation:

```sh
cosign verify-attestation ghcr.io/brandenk514/mediarr:v0.1.0 \
  --type cyclonedx \
  --certificate-identity "https://github.com/brandenk514/Mediarr/.github/workflows/release.yml@refs/tags/v0.1.0" \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com"
```

The exact identity string depends on the tag that triggered the run — the
workflow's own `verify` job computes it the same way, from
`github.workflow_ref`.

## Release notes & changelog

Release notes are generated with
[git-cliff](https://git-cliff.org) using `.github/cliff.toml`, which groups
[Conventional Commits](https://www.conventionalcommits.org/) by type
(features, fixes, security, …) and credits contributors. Security fixes under
embargo are withheld from the notes; the release carries an update warning
instead, and full details go out later as security advisories. This is why
commit and PR titles must follow Conventional Commits — see
[CONTRIBUTING.md](CONTRIBUTING.md).

## Versioning

Semantic Versioning (`MAJOR.MINOR.PATCH`), tags prefixed with `v`. The first
Mediarr release will be `v0.1.0`; later releases track the roadmap milestones
(minor per milestone, patch for fixes in between) — final word pending #37.

## Release log

| Tag        | Date | Result |
| ---------- | ---- | ------ |
| _none yet_ |      |        |

_Record each release here as it ships: tag, date, and a one-line result with
a link to the GitHub release._