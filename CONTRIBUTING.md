# Contributing

Before opening or updating a pull request to `main`, check the title and
description locally. Run the type check and build for code, dependency and
build changes. GitHub Actions is disabled for this repository. When merging
an older branch, check that it does not restore a retired workflow.

## Title

Start the title with a type in parentheses, then a space and a sentence-case summary
with no period:

```text
(feat) Add the Warp tool for closing gaps in scanned parts
(fix) Keep Drive connected after a reload
```

| Type       | Use for                             |
| ---------- | ----------------------------------- |
| `feat`     | A new feature                       |
| `fix`      | A bug fix                           |
| `perf`     | A performance improvement           |
| `docs`     | Documentation only                  |
| `refactor` | Code changes with the same behavior |
| `test`     | Tests only                          |
| `build`    | Build, dependencies, or tooling     |
| `ci`       | Continuous integration              |
| `chore`    | Other maintenance                   |

Add `!` after the type, as in `(feat!)`, for a breaking change.

## Description

Use the [pull request template](.github/pull_request_template.md). The description
starts with these sections, in this order:

1. `## Summary`: bullets describing what changed and why.
2. `## Testing` with the tested commit, environment, exact commands and observed
   results. Give counts or short output and list any failures, skipped checks,
   reasons and remaining risks. Rerun affected checks after edits.

You can add other sections, such as a review log, after the summary.

## Version and release notes

The app's version is the short hash of the commit it was built from, as GitHub shows
it. Pull requests do not change a version number.

To tell people about a change, add an entry at the top of `src/docs/changelog.ts`. It
appears on the documentation's What's new page and in the workbench's What's new
button with the commit it shipped in, which the build fills in. Entries are optional.
See
[maintaining the documentation](docs/documentation.md#whats-new).

## Check locally

Use Node 22 and a clean install. Run the relevant tests for the changed behavior
and use the actual title and description file for the format check.

```sh
npm ci
npm run build
npm test
PR_TITLE="(feat) Add pins" PR_BODY_FILE=body.md node scripts/check-pull-request.mjs
```

For user-facing changes, run the relevant Playwright specs (`npm run test:e2e`
or the matching named suite). Record what you observed and distinguish emulation
from hardware and mocks from live accounts. For docs-only edits, check the links
and instructions and explain why a build does not apply. Keep private data out
of logs and screenshots.
