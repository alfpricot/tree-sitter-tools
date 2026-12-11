# Contributing

This repo holds the GitHub composite actions, and the dependency-free Node scripts behind them, that the alfpricot tree-sitter grammar repositories call for CI and releases.

## Before you start

Branch from `dev`. `main` is the release branch, and it only moves when `dev` is promoted (see [Cutting a release](#cutting-a-release)). You need Node 24 or later (CI uses Node 26.x), plus actionlint on `PATH` for the workflow check.

## Layout

- `lib/` holds the implementation; each module exports its functions for the tests.
- `scripts/` holds the entry points the actions run, one per tool.
- `actions/<name>/action.yml` holds the composite actions. Each one except `install-checkers` runs `node "$GITHUB_ACTION_PATH/../../scripts/<script>.mjs"` with `shell: bash`. Every action passes its inputs through `env`, never by expanding them into the script text.
- `test/` holds the `node:test` suites. Tests build their fixtures in temporary directories and never read a grammar repository.

## Checks

Install the development tools with `npm ci`, then run:

```sh
npm test
npm run lint
npm run format:check
actionlint -ignore 'SC[0-9]+:(info|style):' .github/workflows/*.yml
```

`npm run format` rewrites the files `format:check` reports. The Verify workflow runs the same checks on every pull request and every push to `dev` and `main`.

Keep the scripts dependency-free: they run on a grammar's runner without an `npm install`, so they may import only Node built-ins and each other. Development tools belong in `devDependencies`, pinned to an exact version.

A test that makes scratch git commits passes `-c commit.gpgsign=false -c core.hooksPath=/dev/null` (see `test/helpers.mjs`), so a signing key or global hooks on the developer's machine never touch it.

## Pull requests

- Open pull requests against `dev`; they are squash-merged.
- Use a Conventional Commit title (`feat:`, `fix:`, `docs:`, `chore:`, `test:`, `ci:`, and so on). The `PR title` job in Verify checks it.
- Keep each pull request to one change, and link the issue it resolves in the description.

## How a change reaches a grammar

A grammar calls the actions at the moving `v1` tag, so a change here reaches every grammar when `v1` moves to a release that contains it, not when it merges. A grammar pinned to an exact tag or commit gets it only when that pin is bumped. A change that breaks a grammar workflow (a removed input or output, a new required input, a stricter check) needs a new major tag (`v2`) rather than a move of `v1`.

## Cutting a release

A release promotes `dev` to `main` through a pull request merged with a merge commit, then tags `main`: an exact `vX.Y.Z` tag plus the moving major tag. After the promotion is merged and Verify passed on `main`:

```sh
git switch main && git pull --ff-only
git tag -m v1.0.1 v1.0.1 && git tag -f -m v1 v1
git push origin v1.0.1 && git push -f origin v1
```

The tags are annotated (`-m`), so they work when the local Git config signs tags. Only a repository admin can create, move, or delete a `v*` tag; a ruleset blocks everyone else. Never move or delete an exact `vX.Y.Z` tag once pushed; only the major tag moves.
