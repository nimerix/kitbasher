# Pull requests

- Follow [CONTRIBUTING.md](CONTRIBUTING.md). Use `(<type>) <Sentence-case summary>` for PR titles, for example `(fix) Add viewport-aligned rotation to Transform`. Use the same format for commit subjects that will become PR titles.
- Set the PR title explicitly when publishing. Before opening or updating a PR, validate the exact title and description with `PR_TITLE='<title>' PR_BODY_FILE='<body-file>' node scripts/check-pull-request.mjs`.

## Local verification

- Follow [Check locally](CONTRIBUTING.md#check-locally) on the latest commit. Run `npm run build`
  and affected tests for code changes. For UI or VR changes, exercise the relevant browser flows
  and say which hardware or emulation you used. Check changed links and commands for documentation.
- Before review, merge or handoff, include the SHA, environment, exact commands and observed
  results with counts or a short excerpt under Testing. Repeat after relevant edits. Identify
  failures, skips, reasons and remaining risks. Redact private data and credentials.
- Keep GitHub Actions disabled. When merging older branches, leave out any retired workflows
  under `.github/workflows/`. Check builds, tests and PR edits locally.
