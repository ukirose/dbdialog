// The menus of the diagram: of a table and of a row, by "…" or a right-click, and
// by a right-click of a line, of boxes framed together, and of an empty place.

import { ActionList, ActionMenu } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import { type ReactNode, type RefObject, useMemo } from 'react';
import type { ColumnPatch, Op } from '../../core/ops';
import type { ViewColumn, ViewForeignKey, ViewSchema, ViewTable } from '../../core/view';
import type { CanStep, History } from '../history';
import { t } from '../i18n';
import type { Run } from '../panel/TablePanel';
import { problemOf, sourceAround, why } from '../possible';
import type { EditField } from './context';
import { allowsNull } from './marks';

export type MenuTarget =
  | { kind: 'box'; table: string; column: string | null }
  | { kind: 'line'; table: string; fk: ViewForeignKey }
  /** Boxes framed together. */
  | { kind: 'boxes'; tables: string[] }
  /** An empty place, where the pointer is. */
  | { kind: 'place'; x: number; y: number };

/** The keys that do the same, at the end of an item. */
const keys = (k: string) => (
  <ActionList.TrailingVisual>
    <KeybindingHint keys={k} />
  </ActionList.TrailingVisual>
);

const ref = (x: { id: string; text: string }) => ({ id: x.id, text: x.text });
const lower = (s: string) => s.toLowerCase();
/**
 * After the menu has closed and given the focus back to its button: an input
 * opened before that would lose the focus at once.
 */
const later = (f: () => void) => setTimeout(f, 50);

/** Takes a column into the primary key, or out of it. */
function primaryOps(tbl: ViewTable, c: ViewColumn): Op[] {
  const pk = tbl.primaryKey?.columns ?? [];
  if (c.primaryKey)
    return [
      {
        op: 'key.setPrimary',
        table: tbl.name,
        columns: pk.filter((x) => lower(x) !== lower(c.name)),
      },
    ];
  const key: Op = { op: 'key.setPrimary', table: tbl.name, columns: [...pk, c.name] };
  // A primary key column must be NOT NULL; MySQL refuses one declared NULL.
  if (c.nullable !== true) return [key];
  const set: Op = {
    op: 'column.update',
    table: tbl.name,
    column: c.name,
    set: { nullable: false },
    expect: { nullable: true },
  };
  return [set, key];
}

/** Makes a UNIQUE key of one column, or deletes it. */
function uniqueOp(tbl: ViewTable, c: ViewColumn): Op {
  const k = tbl.keys.find(
    (x) =>
      x.kind === 'unique' && x.columns.length === 1 && lower(x.columns[0] ?? '') === lower(c.name),
  );
  return k
    ? { op: 'key.delete', table: tbl.name, target: ref(k) }
    : { op: 'key.add', table: tbl.name, kind: 'unique', columns: [c.name], name: null };
}

/** The switches of a column; dimmed, with the reason, when MySQL would refuse what they do. */
function Switches(props: { schema: ViewSchema; tbl: ViewTable; c: ViewColumn; run: Run }) {
  const { schema, tbl, c, run } = props;
  const items = useMemo(() => {
    const source = sourceAround(schema, [tbl.name]);
    const update = (set: ColumnPatch, expect: ColumnPatch): Op[] => [
      { op: 'column.update', table: tbl.name, column: c.name, set, expect },
    ];
    const item = (label: string, on: boolean, ops: Op[], off = false) => ({
      label,
      on,
      ops,
      off,
      problem: off ? null : problemOf(source, ops),
    });
    return [
      item(
        t('menu.allowNull'),
        allowsNull(c),
        update({ nullable: !allowsNull(c) }, { nullable: c.nullable }),
      ),
      item(t('menu.primaryKey'), c.primaryKey, primaryOps(tbl, c)),
      item('UNIQUE', c.unique, [uniqueOp(tbl, c)], c.primaryKey),
      item(
        'AUTO_INCREMENT',
        c.autoIncrement,
        update({ autoIncrement: !c.autoIncrement }, { autoIncrement: c.autoIncrement }),
      ),
    ];
  }, [schema, tbl, c]);
  return (
    <ActionList.Group selectionVariant="multiple">
      {items.map((x) => (
        <ActionList.Item
          key={x.label}
          selected={x.on}
          disabled={x.off || x.problem !== null}
          data-tip={x.problem ? why(x.problem) : undefined}
          onSelect={() => run(x.ops)}
        >
          {x.label}
        </ActionList.Item>
      ))}
    </ActionList.Group>
  );
}

export function DiagramMenu(props: {
  target: MenuTarget;
  anchor: RefObject<HTMLElement | null>;
  /** Only what does not change anything. */
  viewing: boolean;
  schema: ViewSchema;
  width: number | null;
  onClose: () => void;
  run: Run;
  edit: (table: string, field: EditField, column?: string | null) => void;
  addColumn: (table: string, after: string | null) => void;
  details: (table: string, column: string | null) => void;
  comment: (table: string, column: string | null) => void;
  startPick: (table: string, kind: 'unique' | 'index') => void;
  setWidth: (table: string, width: number | null) => void;
  makeFk: (table: string, column: string | null) => void;
  goTo: (table: string) => void;
  /** The foreign key in the sidebar. */
  lineDetails: (table: string, fk: ViewForeignKey) => void;
  commentOn: (target: MenuTarget) => void;
  addTable: (at: { x: number; y: number }) => void;
  history: History;
  can: CanStep;
  showAll: () => void;
  relayout: () => void;
}) {
  const { target, run, viewing, schema } = props;
  const menu = (body: ReactNode) => (
    <ActionMenu
      open
      anchorRef={props.anchor}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <ActionMenu.Overlay width="auto">
        <ActionList>{body}</ActionList>
      </ActionMenu.Overlay>
    </ActionMenu>
  );

  if (target.kind === 'place') {
    const { undo, redo } = props.history;
    const { can } = props;
    return menu(
      <>
        {!viewing && (
          <>
            <ActionList.Item onSelect={() => later(() => props.addTable(target))}>
              {t('menu.newTable')}
              {keys('t')}
            </ActionList.Item>
            <ActionList.Item onSelect={() => later(() => props.commentOn(target))}>
              {t('menu.commentHere')}
            </ActionList.Item>
            <ActionList.Divider />
            <ActionList.Item disabled={!can.undo} onSelect={() => undo()}>
              {t('common.undo')}
              {keys('Mod+z')}
            </ActionList.Item>
            <ActionList.Item disabled={!can.redo} onSelect={() => redo()}>
              {t('common.redo')}
              {keys('Mod+Shift+z')}
            </ActionList.Item>
            <ActionList.Divider />
          </>
        )}
        <ActionList.Item onSelect={props.showAll}>
          {t('toolbar.fit')}
          {keys('Shift+1')}
        </ActionList.Item>
        {!viewing && (
          <ActionList.Item onSelect={props.relayout}>{t('toolbar.relayout')}</ActionList.Item>
        )}
      </>,
    );
  }

  if (target.kind === 'boxes') {
    const n = target.tables.length;
    const op = (table: string): Op => ({ op: 'table.delete', table });
    return menu(
      <>
        <ActionList.Item onSelect={() => later(() => props.commentOn(target))}>
          {t('menu.commentTables', { n })}
        </ActionList.Item>
        <ActionList.Divider />
        <ActionList.Item
          variant="danger"
          onSelect={() =>
            run(
              target.tables.map(op),
              target.tables.map((x) => ({ ...op(x), cascade: true }) as Op),
            )
          }
        >
          {t('menu.deleteTables', { n })}
          {keys('Delete')}
        </ActionList.Item>
      </>,
    );
  }

  const tbl = schema.tables.find((x) => x.name === target.table);
  if (!tbl) return null;

  if (target.kind === 'line') {
    const { fk } = target;
    return menu(
      <>
        <ActionList.Item onSelect={() => props.goTo(fk.refTable)}>
          {t('menu.toParent', { table: fk.refTable })}
        </ActionList.Item>
        <ActionList.Item onSelect={() => props.goTo(tbl.name)}>
          {t('menu.toChild', { table: tbl.name })}
        </ActionList.Item>
        <ActionList.Divider />
        {!viewing && (
          <ActionList.Item onSelect={() => later(() => props.commentOn(target))}>
            {t('talk.menu')}
          </ActionList.Item>
        )}
        <ActionList.Item onSelect={() => props.lineDetails(tbl.name, fk)}>
          {t('menu.details')}
        </ActionList.Item>
        {!viewing && (
          <>
            <ActionList.Divider />
            <ActionList.Item
              variant="danger"
              onSelect={() => run([{ op: 'fk.delete', table: tbl.name, target: ref(fk) }])}
            >
              {t('menu.deleteFk')}
              {keys('Delete')}
            </ActionList.Item>
          </>
        )}
      </>,
    );
  }

  const c = target.column ? tbl.columns.find((x) => x.name === target.column) : undefined;
  if (viewing)
    return menu(
      <ActionList.Item onSelect={() => props.details(tbl.name, target.column)}>
        {t('menu.details')}
      </ActionList.Item>,
    );

  const body = c ? (
    <>
      <Switches schema={schema} tbl={tbl} c={c} run={run} />
      <ActionList.Divider />
      <ActionList.Item onSelect={() => later(() => props.edit(tbl.name, 'name', c.name))}>
        {t('menu.rename')}
        {keys('Enter')}
      </ActionList.Item>
      <ActionList.Item onSelect={() => later(() => props.edit(tbl.name, 'type', c.name))}>
        {t('menu.type')}
      </ActionList.Item>
      <ActionList.Item onSelect={() => later(() => props.edit(tbl.name, 'comment', c.name))}>
        {t('menu.writeComment')}
      </ActionList.Item>
      <ActionList.Item onSelect={() => later(() => props.addColumn(tbl.name, c.name))}>
        {t('menu.insertBelow')}
        {keys('Shift+Enter')}
      </ActionList.Item>
      <ActionList.Item onSelect={() => later(() => props.makeFk(tbl.name, c.name))}>
        {t('menu.makeFk')}
      </ActionList.Item>
      <ActionList.Divider />
      <ActionList.Item onSelect={() => later(() => props.comment(tbl.name, c.name))}>
        {t('talk.menu')}
      </ActionList.Item>
      <ActionList.Item onSelect={() => props.details(tbl.name, c.name)}>
        {t('menu.details')}
      </ActionList.Item>
      <ActionList.Divider />
      <ActionList.Item
        variant="danger"
        onSelect={() => {
          const op: Op = { op: 'column.delete', table: tbl.name, column: c.name };
          run([op], [{ ...op, cascade: true }]);
        }}
      >
        {t('column.delete')}
        {keys('Delete')}
      </ActionList.Item>
    </>
  ) : (
    <>
      <ActionList.Item onSelect={() => later(() => props.edit(tbl.name, 'table-name'))}>
        {t('menu.rename')}
        {keys('Enter')}
      </ActionList.Item>
      <ActionList.Item onSelect={() => later(() => props.edit(tbl.name, 'table-comment'))}>
        {t('menu.writeComment')}
      </ActionList.Item>
      <ActionList.Item onSelect={() => later(() => props.addColumn(tbl.name, null))}>
        {t('table.addColumn')}
        {keys('Shift+Enter')}
      </ActionList.Item>
      <ActionList.Item onSelect={() => later(() => props.makeFk(tbl.name, null))}>
        {t('menu.makeFk')}
      </ActionList.Item>
      <ActionList.Item onSelect={() => props.startPick(tbl.name, 'unique')}>
        {t('menu.addUnique')}
      </ActionList.Item>
      <ActionList.Item onSelect={() => props.startPick(tbl.name, 'index')}>
        {t('menu.addIndex')}
      </ActionList.Item>
      {props.width !== null && (
        <ActionList.Item onSelect={() => props.setWidth(tbl.name, null)}>
          {t('menu.autoWidth')}
        </ActionList.Item>
      )}
      <ActionList.Item onSelect={() => later(() => props.comment(tbl.name, null))}>
        {t('talk.menu')}
      </ActionList.Item>
      <ActionList.Item onSelect={() => props.details(tbl.name, null)}>
        {t('menu.details')}
      </ActionList.Item>
      <ActionList.Divider />
      <ActionList.Item
        variant="danger"
        onSelect={() => {
          const op: Op = { op: 'table.delete', table: tbl.name };
          run([op], [{ ...op, cascade: true }]);
        }}
      >
        {t('table.delete')}
        {keys('Delete')}
      </ActionList.Item>
    </>
  );

  return menu(body);
}
