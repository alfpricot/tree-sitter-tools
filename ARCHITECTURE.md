# tree-sitter-tools architecture

tree-sitter-tools holds the CI and release checks that every alfpricot tree-sitter grammar runs, so each grammar's workflows call one shared copy instead of carrying their own. Grammars call the checks as GitHub composite actions at the moving `v1` tag. Each action runs one Node script from this repo against the grammar checkout it is given.

The scripts use only Node built-ins, so a grammar's runner can run them without an `npm install`. Everything that differs between grammars comes from the grammar's own manifests, or from an optional `tree-sitter-tools.json` in its root.

The grammar repos own their workflows and their publish steps. npm and PyPI trusted publishing is tied to the workflow file in the grammar repo, so this repo decides whether a release may go ahead, and the grammar's `release.yml` does the publishing.

## Major components

### [actions/](actions/)

One composite action per check: `changes`, `verify-result`, `versions`, `install-checkers`, `package-check`, `prebuild-check`, `release-resolve`, and `release-check-npm`. Every action except `install-checkers` runs `node "$GITHUB_ACTION_PATH/../../scripts/<script>.mjs"` in its `working-directory` input, so it finds the script that shipped with the same tag. `install-checkers` is plain shell: it downloads gitleaks and actionlint, checks each against its release's checksums file, and caches them in `~/.local/bin`.

### [scripts/](scripts/)

The entry points the actions run: `ci-policy.mjs`, `release-policy.mjs`, `package-check.mjs`, and `prebuild-check.mjs`. Each imports the Node version guard first, then hands its command-line argument to the matching module in `lib/`.

### [lib/](lib/)

The implementation, one module per concern:

- `ci-policy.mjs` plans which Verify jobs a change needs, checks the aggregate job results against that plan, and runs the version check.
- `release-policy.mjs` resolves a release tag, checks that the version files agree, and decides whether the npm publish may attest provenance.
- `package-check.mjs` lists what `cargo package` and `npm pack --dry-run` would ship and checks it against the tracked files.
- `prebuild-check.mjs` checks that the npm tarball carries the Linux and Windows x64 addons.
- `config.mjs` validates `tree-sitter-tools.json`, fills in its defaults, and reads the facts the grammar's manifests state (the crate name, whether it has Python bindings or builds wheels).
- `toml.mjs` reads a string key from one named TOML table, which is all the checks need.
- `node-version.mjs` stops a script on a Node older than 24 with a message naming the version it found.

### [test/](test/)

The `node:test` suites for the `lib/` modules, plus two more. `actions.test.mjs` checks that every `action.yml` is a well-formed composite action whose inputs and outputs are declared and described, and `scripts.test.mjs` runs the entry points. Fixtures are built in temporary directories by `test/helpers.mjs`.

## External systems and data flow

A grammar workflow checks out the grammar, sets up Node, and calls an action. The action sets the script's working directory to the grammar root and passes its inputs as environment variables. The script reads the grammar's files (`Cargo.toml`, `package.json`, `tree-sitter.json`, `pyproject.toml`, `.gala.toml`, and `tree-sitter-tools.json`) and the GitHub Actions variables it needs (`GITHUB_EVENT_NAME`, `GITHUB_EVENT_PATH`, `GITHUB_REF`, `GITHUB_SHA`). It writes its results to `GITHUB_OUTPUT`, or fails the step with an assertion message.

The scripts shell out to `git` (changed paths, tags, `origin/main`, tracked files), `cargo package --list`, and `npm pack --dry-run`. `install-checkers` downloads release assets from the gitleaks and actionlint GitHub releases. The scripts publish nothing and read no credentials.

## Build, test, release, and deploy

The Verify workflow (`.github/workflows/verify.yml`) runs on every pull request and on pushes to `dev` and `main`. Its `Tests, lint, and format` job runs `npm test`, `npm run lint` (oxlint and a `tsc` type check of the JavaScript), and `npm run format:check` (oxfmt) on Node 26.x. It then installs actionlint through this repo's own `install-checkers` action and lints the workflows. Its `PR title` job checks pull request titles against Conventional Commits.

There is no release workflow. Pull requests are squash-merged into `dev`, and a release promotes `dev` to `main` through a merge-commit pull request. An admin then tags `main` by hand with an exact `vX.Y.Z` tag and moves the `v1` tag to the same commit, as [CONTRIBUTING.md](CONTRIBUTING.md#cutting-a-release) describes. Nothing is deployed; grammars pick up a release the next time their jobs resolve `@v1`.

Dependabot opens weekly updates for the actions this repo uses, in its workflows and in every action under `actions/`, and for the npm development tools.

## Where things live

| Path | Holds |
| --- | --- |
| `actions/<name>/action.yml` | The composite actions grammars call |
| `scripts/` | The entry point each action runs |
| `lib/` | The checks themselves |
| `test/` | The `node:test` suites and their fixture helpers |
| `.github/workflows/verify.yml` | This repo's own CI |
| `.github/dependabot.yml` | Weekly updates for actions and npm development tools |
| `.oxlintrc.json`, `.oxfmtrc.json`, `tsconfig.json` | Lint, format, and type-check settings |
