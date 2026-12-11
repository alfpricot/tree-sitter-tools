# tree-sitter-tools

[![Verify](https://github.com/alfpricot/tree-sitter-tools/actions/workflows/verify.yml/badge.svg?branch=dev)](https://github.com/alfpricot/tree-sitter-tools/actions/workflows/verify.yml)

Shared CI and release scripts for the alfpricot tree-sitter grammar repositories, published as GitHub composite actions. They decide which Verify jobs a change needs, check that the aggregate Verify result has only planned skips, check that every version file agrees, check what the crates and the npm package would ship, and check a release tag before anything is published.

The scripts use only Node built-ins. Everything specific to one grammar comes from its own manifests or from an optional `tree-sitter-tools.json` in the grammar root, so most grammars need no configuration.

## Using the actions

Call an action from a grammar workflow with the moving major tag:

```yaml
- uses: actions/checkout@<sha> # v7.0.1
  with:
    fetch-depth: 0
    persist-credentials: false
- uses: actions/setup-node@<sha> # v7.2.0
  with:
    node-version: '26.x'
- id: paths
  uses: alfpricot/tree-sitter-tools/actions/changes@v1
  with:
    prior-verified: ${{ steps.prior.outputs.conclusion == 'success' }}
```

Every action except `install-checkers` expects the grammar to be checked out already (they do no checkout of their own) and Node 24 or later on `PATH`; run `actions/setup-node` with Node `26.x` first. A script started on an older Node stops with an error naming the version it found.

`v1` moves to each new `v1.x.y` release. To hold a grammar on one exact release, pin the tag (`@v1.0.0`) or its commit SHA instead. Each job resolves `@v1` when it starts. A release run whose jobs start on either side of a `v1` move, or a failed job re-run after one, therefore uses two versions of these actions. Pin the release workflow's actions to an exact tag when its jobs must agree.

Publishing stays in each grammar's own `release.yml`: npm and PyPI trusted publishing is tied to the workflow file in the grammar's repository, so the publish steps cannot move into an action here. Those workflows call `release-resolve`, `release-check-npm`, `package-check`, and `prebuild-check` around their own publish steps.

### Moving a grammar onto the actions

A release re-run (`gh workflow run release.yml --ref <tag> -f tag=<tag>`) runs the `release.yml` stored in the tag. A tag cut before the move still has the old workflow, which runs `tools/release-policy.mjs`, `tools/package-check.mjs`, and `tools/prebuild-check.mjs` from the grammar's `main`. Keep those three files on `main` until no tag cut before the move can need a re-run, then delete them.

## Actions

Every action except `install-checkers` takes a `working-directory` input (default `.`), the grammar root relative to the workspace; the grammar root may be a subdirectory of the checked-out repository. Outputs are the strings `'true'` or `'false'` unless the table says otherwise.

| Action | Inputs | Outputs | What it does |
| --- | --- | --- | --- |
| `changes` | `prior-verified` (default `'false'`) | `build`, `rust`, `scanner`, `windows`, `python`, `wheels` | Plans the Verify jobs (see below). Needs `fetch-depth: 0` so a pull request can be diffed against its base. |
| `verify-result` | `needs` (required, `toJSON(needs)`), `is-draft` (default `'false'`) | none | Fails unless every job in `needs` succeeded or was skipped as planned, and fails for a draft pull request. Run it in the final aggregate job with `if: always()`, after a checkout so the `jobs` map in `tree-sitter-tools.json` is read. |
| `versions` | none | none | Fails unless `package.json`, `tree-sitter.json`, and `pyproject.toml` (when present) carry the `Cargo.toml` `[package]` version. |
| `install-checkers` | `gitleaks`, `actionlint` (default `'true'`), `gitleaks-version` (default `8.30.1`), `actionlint-version` (default `1.7.12`), `gitleaks-sha256`, `actionlint-sha256` (optional) | `bin-dir` (a path) | Installs gitleaks and actionlint on a Linux x64 runner into `~/.local/bin`, cached by version and pin, and adds it to `PATH`. Each download is checked against its release's checksums file, and against the pinned SHA-256 when one is given. |
| `package-check` | none | none | Runs `cargo package --list` for the grammar crate and each companion crate, then `npm pack --dry-run`, and fails when a required file is missing or an untracked or forbidden path would ship. Needs cargo and npm. |
| `prebuild-check` | none | none | Fails when the npm tarball packed from the grammar root has no `prebuilds/linux-x64` or `prebuilds/win32-x64` addon. Run it before `npm publish`. |
| `release-resolve` | `tag` (required) | `commit`, `policy`, `python` | Checks the tag is a stable `vX.Y.Z` tag on `origin/main` whose `Cargo.toml` carries its version. When the tag's `.gala.toml` lists a `[[versionFile]]`, it also checks that `package.json`, `tree-sitter.json`, and `pyproject.toml` (when present) agree. `commit` (a SHA) is the tagged commit, `policy` (a SHA) the commit of the grammar checkout it ran in, which does not pin the version of these actions, and `python` is `'true'` only when the tag's `pyproject.toml` has a `[tool.cibuildwheel]` table. Needs `fetch-depth: 0`. |
| `release-check-npm` | `tag` (required), `release-commit` | `provenance` | Checks `Cargo.toml`, `package.json`, `tree-sitter.json`, and `pyproject.toml` (when present) carry the tag's version. For a tag cut before `.gala.toml` listed a `[[versionFile]]`, it checks only `Cargo.toml` and writes the tag's version into `package.json` and `tree-sitter.json`. `provenance` is `'true'` only on the tag's ref at the release commit. |

### The `changes` plan

- A push or a manual run plans everything except the scanner fuzz and the wheel build. The Windows addon build runs on a push to `main` and on every manual run, but not on a push to another branch: the pull request that brought the change there already ran it when its paths called for it.
- A pull request is planned from the paths it changes:
  - `build` is `'false'` for prose and repository metadata only: `*.md` files at the root or under `docs/`, `NOTICE`, `.github/CODEOWNERS`, and `.github/dependabot.yml`. A `buildPaths` entry never counts as prose.
  - `rust` for paths a crate builds from, plus `buildPaths`.
  - `scanner` for `src/scanner.c`.
  - `windows` for what the Windows addon build sees differently.
  - `python` for what the Python package builds or tests against, plus `pythonPaths`.
  - `wheels` for the Python build itself or any pull request into `main`, unless `build` is `'false'`.
  - A change to `.github/workflows/verify.yml` turns on all of them.
- A title or body edit plans nothing when the last completed Verify run for the same head SHA succeeded (`prior-verified`).
- A change of base branch plans everything except the scanner fuzz, which still follows the paths. It plans the wheel build when the new base is `main` or the Python build changed.
- `python` and `wheels` are written only when the grammar has a `pyproject.toml`; `wheels` stays `'false'` unless it has a `[tool.cibuildwheel]` table.

### `verify-result` rules

The planning job must be named `changes`. For every other job in `needs`:

- `pr-title` must be skipped outside pull requests and succeed on them.
- A job in the `jobs` map must be skipped when `build` is `'false'`, or when its output says so: `'false'` for `build`, `rust`, `windows`, and `python`; anything but `'true'` for `scanner` and `wheels`. Otherwise it must succeed, so a job that ran when the plan skipped it fails the check too.
- Any other job must succeed.

A job in the map that is not in `needs` is ignored.

## Configuration

A grammar can add `tree-sitter-tools.json` to its root. Every key is optional; an unknown key or a value of the wrong type stops `changes`, `verify-result`, and `package-check` (the actions that read the file) with a message naming the file and the key. Paths are written from the grammar root with `/` and no `.` or `..` segments, such as `handlers/`, never `./handlers/`.

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `buildPaths` | array of paths | `[]` | Extra paths that never count as prose and that trigger `rust` (for example a companion crate directory). |
| `pythonPaths` | array of paths | `[]` | Extra paths that trigger `python` (for example a fixture the Python tests read). |
| `companionCrates` | array of `{ "name", "dir", "files" }` | `[]` | More crates for `package-check`. `dir` ends in `/`; `files` are the paths, relative to `dir`, the crate must contain. A crate whose `dir` has no `Cargo.toml` in the checkout is skipped, so an older tag still checks. |
| `jobs` | object of job name to output | see below | Merged over the default map of Verify job to the `changes` output that decides whether it may be skipped. `changes` and `pr-title` cannot be mapped. |
| `allowNpmBindingTests` | boolean | `true` | `false` fails `package-check` when the npm package ships `bindings/node/*_test.js`. |

A path entry ending in `/` matches everything under it; any other entry matches that exact path.

The default `jobs` map:

```json
{
  "verify": "build",
  "node-binding": "build",
  "msrv": "rust",
  "python-binding": "python",
  "python-wheels": "wheels"
}
```

What comes from the grammar's own files:

- The grammar crate name is the `name` in the `Cargo.toml` `[package]` table.
- Python is on when `pyproject.toml` exists: the version check reads it and `changes` writes `python` and `wheels`. Wheels are on when it has a `[tool.cibuildwheel]` table.
- `package-check` requires `src/scanner.c`, `src/node-types.json`, `src/tree_sitter/parser.h`, and `bindings/node/index.d.ts` only when the grammar tracks them, and every tracked `queries/*.scm` file.

An example for a grammar with a companion crate and a fixture its Python tests read:

```json
{
  "buildPaths": ["example-handlers/"],
  "pythonPaths": ["test/fixtures/sample.sql"],
  "companionCrates": [
    {
      "name": "example-handlers",
      "dir": "example-handlers/",
      "files": ["LICENSE", "README.md", "src/lib.rs"]
    }
  ],
  "jobs": { "consumer-pin": "rust" },
  "allowNpmBindingTests": false
}
```

## Running the scripts directly

Each action except `install-checkers` runs one script with the grammar root as the working directory, so the same checks run locally from a grammar checkout:

```sh
node ../tree-sitter-tools/scripts/ci-policy.mjs versions
node ../tree-sitter-tools/scripts/package-check.mjs
```

| Script | Commands |
| --- | --- |
| `scripts/ci-policy.mjs` | `changes`, `verify`, `versions` |
| `scripts/release-policy.mjs` | `resolve`, `check-npm` (also accepted as `prepare-npm`), `versions` |
| `scripts/package-check.mjs` | none |
| `scripts/prebuild-check.mjs` | none |

The commands read their inputs from the environment:

- `changes` reads `GITHUB_EVENT_NAME`, `GITHUB_EVENT_PATH`, `GITHUB_REF`, and `PRIOR_VERIFIED`, and appends to `GITHUB_OUTPUT`.
- `verify` reads `JOB_RESULTS`, `GITHUB_EVENT_NAME`, and `IS_DRAFT`.
- `resolve` reads `TAG` and appends to `GITHUB_OUTPUT`.
- `check-npm` reads `TAG`, `RELEASE_COMMIT`, `GITHUB_REF`, and `GITHUB_SHA`, and appends to `GITHUB_OUTPUT`.

An unknown command fails rather than doing nothing.

## How to contribute

Branch from `dev` and open the pull request against it with a Conventional Commit title. Run `npm ci`, then `npm test`, `npm run lint`, and `npm run format:check` before you push; the Verify workflow runs the same checks plus actionlint. A merged change reaches the grammars only when a release moves `v1`. [CONTRIBUTING.md](CONTRIBUTING.md) covers the layout, the checks, and how a release is cut.

## License

MIT; see [LICENSE](LICENSE).
