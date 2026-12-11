# Security policy

## Reporting a vulnerability

Do not open a public issue. Report it privately through [GitHub's private vulnerability reporting](https://github.com/alfpricot/tree-sitter-tools/security/advisories/new), and include what you found, how to reproduce it, and the impact you expect.

## Scope

This policy covers the composite actions under `actions/` and the Node scripts under `scripts/` and `lib/`. The alfpricot tree-sitter grammar repos run them in their CI and release jobs, so a flaw here reaches those jobs too: a check that passes when it should fail, a package check that lets an untracked or forbidden file ship, or an install of gitleaks or actionlint that skips its checksum check. A problem in one grammar's own workflow or publish steps belongs to that grammar's repo.

## Supported versions

Only the latest release receives fixes. A fix ships as a new `vX.Y.Z` release cut from `main`, and the `v1` tag moves to it, so a grammar calling `@v1` picks it up on its next run. A grammar pinned to an exact tag or commit gets the fix only when it bumps that pin.

## Practices

- Pass action inputs to scripts through `env`, never by expanding them into the script text.
- Keep the scripts on Node built-ins only, and pin each development tool to an exact version.
- Pin third-party actions to a commit SHA with the version in a comment.
- Never move or delete an exact `vX.Y.Z` tag once pushed.
