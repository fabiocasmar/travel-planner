# Contributing to Travel Planner

Use English for code, tests and repository documentation. Keep the default
planner useful with no account, server, destination or example data.

## Develop locally

1. Start from a full checkout. Use the Node.js version in `.nvmrc`. With nvm
   installed, run `nvm use` after installing that version.
2. Install Poppler for `pdftotext`. Run `npm ci` and `npx --no-install playwright-core install chromium webkit`. Installing
   tools can require network access. Product tests use synthetic fixtures.
3. Run `npm run build`. Open `dist/index.html` in a fresh browser profile.
   Build output is replaceable. Never store personal files there.
4. Work on a focused branch and add a regression test for the behavior you
   change. Keep shared rules in domain modules. Add UI text in English and Spanish.
   See [architecture](docs/architecture.md) and [product tests](docs/product-tests.md).
5. Review and stage only intended files, including new tests. Run
   `git diff --cached --check` and `npm run verify`. The test without examples
   copies files from the Git file list. Untracked inputs are absent from that copy.

For the other two workflow jobs, install Chromium and WebKit, the locked
cloud dependencies and Java 21. Run `npm run test:mobile` and `npm run test:cloud`.
Follow the [private installation rehearsal](docs/private-installation.md)
for the full setup. No hosted project is needed to run these tests.

Describe the issue, traveler-visible change, tests and limitations when requesting
review. Separate local evidence from live provider checks. Use a private Git
relay identity for author and committer metadata. Avoid mixing feature changes,
history edits, release tags and deployments.

## Link issues to pull requests

Use the current repository's GitHub issue number in the pull request
description. T and R identifiers in the historical roadmap refer to
earlier work. Use the release milestone for the target version and
record the actual version in the [changelog](CHANGELOG.md) after it ships.
See [versioning](docs/versioning.md) for the release procedure.

- For a pull request into `main`, write `Closes #N` for each issue whose
  acceptance criteria have all been verified. Replace `N` with the GitHub
  number. Include the tests and results that support closure.
- If any criterion still needs review, a device trial or another check,
  write `Related to #N`. Describe the outstanding check and how to run it.
  Leave that issue open even if the implementation is merged.

Evaluate each issue separately when one pull request covers several.
See [GitHub's linking rules](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue).

## Protect travelers

- Use synthetic fixtures. Never commit backups, credentials, exact personal
  locations, chat transcripts, reservations, receipts or personal screenshots.
- Preserve explicit consent, local storage isolation and traveler approval.
  Check the [privacy review](docs/privacy.md) before changing imports, exports,
  storage, assistant permissions, assets or package inputs.
- Review dependencies and [attribution](docs/attribution.md) when adding tools,
  assets or services. Keep the MIT notice in distributed builds.
- Use [private reporting](SECURITY.md) for security or privacy incidents.

For ordinary defects or feature proposals, use the corresponding issue template
when you have repository access. Use a small fictional example and specify how
someone else can verify the result.
