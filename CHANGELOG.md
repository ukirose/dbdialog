# Changelog

## 0.2.0

DBdialog is now made to be used beside a conversation with your agent, in a window about 680px wide, and you can comment to the agent on the diagram.

### New

- **Comments to the agent.** Press _Comment_ (or <kbd>C</kbd>) and click a table, a column, a line or an empty place, or drag over an area. The agent reads and answers with the new command `dbdialog comments`; `--wait` waits for the next one. `dbdialog hook` hands new comments over with your next message.
- **Suggested edits.** In the _Suggest_ mode an edit waits with its diff until you or the agent apply it. The _View_ mode turns editing off.
- **Undo and redo** for edits, deletions and moved boxes. They take back only what you did on the page, not what the agent wrote.
- **Foreign keys in two clicks.** _+ Foreign key_ on a selected table, then the table it references. The column is made when there is none, and the diagram shows the result before the second click.
- **Mouse and keyboard.** The wheel zooms, a right-click opens a menu, the right button moves the diagram, and most things have a key. The "?" lists them, and has a setting for touchpads.
- **Only what MySQL takes.** The page does not offer an edit that MySQL 8.0 refuses, and says why.
- Several tables can be framed and moved together. Boxes and lines keep to a grid. A map shows while a box is out of sight. Zoomed far out, a box shows only its name.

### Changed

- Foreign keys are no longer made by drawing a line from a dot beside a column.
- The wheel zooms instead of moving the diagram. For two fingers on a touchpad, choose _Touchpad_ in the "?".
- The sidebar stays closed until you choose something. Notation, auto layout and descriptions are under _Display_ in the bottom bar, the language in the "?".
- Changing the type of a column changes it on every column joined to it by a foreign key.
- `dbdialog lint` reports more of what MySQL refuses, so a file that passed with 0.1.0 can fail now.
- `POST /api/ops` answers 422 (`impossible`) to an edit that MySQL would refuse.

### Fixed

- On macOS, a change made to the file just as DBdialog started could stay out of the diagram until the next change.

Your `schema.sql` and `schema.sql.layout.json` need no change. Comments are kept in `~/.dbdialog/comments/`, never in the repository.

## 0.1.0

First public release: a MySQL 8.0 `schema.sql` as a live ER diagram that you and your coding agent edit together, with `dbdialog lint`, `mermaid`, `snapshot` and `hook`.
