# DBdialog

An ER diagram of a `schema.sql` (MySQL 8.0), edited by a person in the browser and
by an agent in the file. The file is the only source of truth.

`README.md` says how it works and lists the commands (Development).

## What to keep to

- **It is used beside a conversation**, in a pane about 680px wide. The diagram
  comes first: no chat of its own, few words, no text that explains the obvious.
- **An edit changes only its target.** Every other byte of the file stays.
- **Nothing MySQL refuses is written.** The diagram does not offer it, and says
  why. The rules are in `src/core/tableRules.ts`; check a new one against a real
  MySQL with `npm run verify:mysql`.
- **Undo rather than ask.** What can be undone needs no confirmation.
- **A foreign key takes two clicks**, from "+ Foreign key" on a selected table or
  a row's menu, and creates the column when there is none. No drawing lines by
  hand. The result shows in the diagram before the second click.
- **Columns joined by a foreign key change type together.**
- **Boxes and lines sit on the 8px grid.** A line keeps its color when others
  come and go.
- **The wheel zooms.** Right click opens a menu, right drag moves the diagram.
- **Comments go on anything in the diagram**, or on an area, and reach the agent.
  There are three modes: edit, suggest and view.
- Every text on the page is in both English and Japanese (`src/locales/`).

## How a change gets in

`main` is protected: a pull request and four checks, no direct push.

1. Work on a branch from `main`, in a worktree at
   `../dbdialog-worktrees/<branch>`. Inside the repository, Biome would read the
   files twice. Run `npm ci` there. Name the branch after the change, like
   `feat/side-pane`, without `claude/`.
2. Make small commits, one per item: `type(scope): subject`.
3. When the page or what is written to the file changes, use the `verify` skill
   before you commit. A Stop hook runs lint, types and unit tests.
4. Open a pull request with a short description in English.
5. Have another Claude, one that did not write the change, use that version and
   write pass or fail on the pull request. Skip this when only wording changed.
6. When the checks and that review pass, merge and delete the branch.

The maintainer does not follow along: do all of this without asking, and report
the result in a few lines. Ask when the direction of the product is at stake, and
before what cannot be taken back: publishing to npm, deleting data, force push.
