# Contributing

## Layout

- `lib/` holds the implementation; each module exports its functions for the tests.
- `scripts/` holds the entry points the actions run, one per tool.
- `actions/<name>/action.yml` holds the composite actions. Each runs `node "$GITHUB_ACTION_PATH/../../scripts/<script>.mjs"` with `shell: bash` and passes its inputs through `env`, never by expanding them into the script text.
- `test/` holds the `node:test` suites. Tests build their fixtures in temporary directories and never read a grammar repository.

## Checks

Install the development tools with `npm ci`, then run:

```sh
npm test
npm run lint
npm run format:check
actionlint -ignore 'SC[0-9]+:(info|style):' .github/workflows/*.yml
```

`npm run format` rewrites the files `format:check` reports. The Verify workflow runs the same checks on every pull request.

Keep the scripts dependency-free: they run on a grammar's runner without an `npm install`, so they may import only Node built-ins and each other. Development tools belong in `devDependencies`, pinned to an exact version.

A test that makes scratch git commits passes `-c commit.gpgsign=false -c core.hooksPath=/dev/null` (see `test/helpers.mjs`), so a signing key or global hooks on the developer's machine never touch it.

## How a change reaches a grammar

A grammar calls the actions at the moving `v1` tag, so a change here reaches every grammar when `v1` moves to a release that contains it, not when it merges. A grammar pinned to an exact tag or commit gets it only when that pin is bumped. A change that breaks a grammar workflow (a removed input or output, a new required input, a stricter check) needs a new major tag (`v2`) rather than a move of `v1`.

## Cutting a release

Releases are tags on `main`: an exact `vX.Y.Z` tag plus the moving major tag. After the release commit is on `main` and Verify passed on it:

```sh
git switch main && git pull --ff-only
git tag v1.0.0 && git tag -f v1
git push origin v1.0.0 && git push -f origin v1
```

Never move or delete an exact `vX.Y.Z` tag once pushed; only the major tag moves.
