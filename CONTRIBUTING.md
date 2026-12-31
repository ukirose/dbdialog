# Contributing to DBdialog

Bug reports and ideas go to [issues](https://github.com/ukirose/dbdialog/issues).
For a larger change, open an issue before you write it. A vulnerability goes to
[SECURITY.md](SECURITY.md) instead.

## Set up

You need Node.js 24.11 or later (`.nvmrc`; 22.18 and later works too), and Chrome
for the browser tests. The build tools do not support Node.js 23 and 25.

```sh
npm ci
cp test/fixtures/library.sql /tmp/schema.sql
npm run dev -- /tmp/schema.sql
```

Use `npm ci`, not `npm install`: some versions of npm rewrite
`package-lock.json`. The other commands are in the
[README](README.md#development).

## What a change keeps to

- An edit changes only its target. Every other byte of `schema.sql` stays.
- Nothing that MySQL refuses is written. The rules are in
  `src/core/tableRules.ts`; check a new one with `npm run verify:mysql`, which
  asks a real MySQL 8.0 and needs Docker.
- The page works at a width of 680px, beside a conversation.
- Every text on the page is in both English and Japanese (`src/locales/`).

## Send it

1. Branch from `main` and name the branch after the change, like `feat/side-pane`.
2. Make small commits: `type(scope): subject`, for example
   `fix(web): keep the top bar on one line`.
3. Run `npm run lint`, `npm run typecheck` and `npm test`. When the page changes,
   run `npm run test:e2e` too, and use the page yourself.
4. Open a pull request. `main` takes changes only through one, and only when the
   four checks pass.

After a change to the packages the page bundles, run `npm run notices`. It
rewrites `THIRD-PARTY-NOTICES.md`, and CI checks it.

## Release

1. Set the version with `npm version <version> --no-git-tag-version`, add it to
   `CHANGELOG.md`, and merge both through a pull request.
2. Run the **Publish** workflow by hand on `main`. It runs the checks and packs
   the package, but publishes nothing.
3. Publish a GitHub release on `main` with the new tag `v<version>`. The same
   workflow then publishes the package to npm.

npm trusts this workflow (`.github/workflows/publish.yml`, environment `npm`), so
there is no npm token. If only the job **Publish to npm** fails, run the failed
job again.
