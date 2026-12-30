# Changelog

## 0.3.0

### Changed

- Boxes move by whole rows (24px, before 8px), and the background is plain. While a box is moved, lines show where it can go, and an outline where it will. A layout saved before opens on the new grid. Its lines may run behind boxes until _Auto layout_ routes them anew.
- A box let go on another one goes to the nearest free place, and one moved with the keys stops beside it.
- A box that grows, because of a new column or a wider box, pushes the others away. So does one that overlaps another in a saved layout.
- A new table appears where it was written, not at the right of the diagram.
- While a box is moved, it does not show its buttons, so its real size can be seen.

### Fixed

- Editing a file that wasn't UTF-8 permanently replaced every unreadable character with `U+FFFD` on save. The diagram shows what DBdialog can read. It shows tables for Shift_JIS files but none for UTF-16 files. You can't edit the file, undo changes, or create or apply suggested edits. `dbdialog lint`, `dbdialog mermaid`, and `dbdialog snapshot` now reject files that aren't UTF-8 and exit with code `1`.
- Renaming `date` to `held_on` could change `CAST(c AS DATE)` to `CAST(c AS held_on)`. DBdialog now updates only column references, including references it used to miss, such as `t.day`. The same rule prevents false errors in `dbdialog lint` and misplaced `CHECK` markers in the diagram.
- Renaming a column left its old name in `PARTITION BY`. DBdialog now updates column references in `PARTITION BY` and `SUBPARTITION BY`, including those in `mysqldump` comments such as `/*!50100 PARTITION BY … */`. Partition names stay unchanged.
- DBdialog now blocks deletions that used to leave invalid references in another column's `DEFAULT` expression or in `PARTITION BY` and tells you what uses the column. For generated columns, DBdialog already blocked deletion even if you answered yes to "Delete the constraints that use it as well?" DBdialog now asks only when deleting the constraints would let you delete the column.
- Deleting the last column could erase a `--` comment on the previous line. Neighboring comments could also disappear when definitions shared a line or a line began with a comma. Deleting a column, key, or constraint now removes only that definition's own comments directly above it or after it on the same line.
- If a coding agent or editor changed `schema.sql` just after you edited the diagram, the change could disappear from the diagram until the file changed again. The file stayed correct, and DBdialog now keeps the change visible.

## 0.2.0

DBdialog is now made to be used beside a conversation with your agent, in a window about 680px wide, and you can comment to the agent on the diagram.

### New

- **Comments to the agent.** Press _Comment_ (or <kbd>C</kbd>) and click a table, a column, a line or an empty place, or drag over an area. The agent reads and answers with the new command `dbdialog comments`; `--wait` waits for the next one. `dbdialog hook` hands new comments over with your next message.
- **Suggested edits.** In the _Suggest_ mode an edit waits with its diff until you or the agent apply it. The _View_ mode turns editing off.
- **Undo and redo** for edits, deletions and moved boxes. They take back only what you did on the page, not what the agent wrote.
- **Foreign keys in two clicks.** _+ Foreign key_ on a selected table, then the table it references. The column is made when there is none, and the diagram shows the result before the second click.
- **Mouse and keyboard.** A right-click opens a menu on anything, the right button moves the diagram, and most things have a key. The "?" lists them. For a touchpad, choose _Touchpad_ there: two fingers then move the diagram instead of zooming.
- **Only what MySQL takes.** The page does not offer an edit that MySQL 8.0 refuses, and says why.
- Boxes and lines keep to a grid. The map shows only while a box is out of sight. Zoomed out below 50%, a box shows only its name.

### Changed

- Foreign keys are no longer made by drawing a line from a dot beside a column.
- **Deleting asks less.** Deleting a table or a column, and _Auto layout_, go ahead without a question; only what a foreign key or another constraint still uses is asked about. <kbd>Delete</kbd> or <kbd>Backspace</kbd> deletes what is selected. <kbd>⌘</kbd><kbd>Z</kbd> or <kbd>Ctrl</kbd><kbd>Z</kbd> takes it back.
- The arrow keys go through the rows and tables instead of moving the selected box; <kbd>Shift</kbd> and an arrow moves it.
- What the page called comments (`COMMENT` in the SQL) is now called descriptions. A comment is now a note to the agent.
- A box placed with 0.1.0 can show up to 4px beside its old place, on the grid.
- The sidebar stays closed until you choose something. Notation, auto layout and descriptions are under _Display_ in the bottom bar, the language in the "?".
- Changing the type of a column changes it on every column joined to it by a foreign key.
- `dbdialog lint` reports more of what MySQL refuses, so a file that passed with 0.1.0 can fail now.
- `POST /api/ops` answers 422 (`impossible`) to an edit that MySQL would refuse.

### Fixed

- On macOS, a change made to the file just as DBdialog started could stay out of the diagram until the next change.

Your `schema.sql` and `schema.sql.layout.json` need no change. Comments are kept in `~/.dbdialog/comments/`, never in the repository.

## 0.1.0

First public release: a MySQL 8.0 `schema.sql` as a live ER diagram that you and your coding agent edit together, with `dbdialog lint`, `mermaid`, `snapshot` and `hook`.
