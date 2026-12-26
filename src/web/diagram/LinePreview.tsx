// While a foreign key is being made: a line from where it starts to the
// pointer, drawn as the finished ones are, and what a click will write. Over
// something it can end at, the diagram shows the result itself (`tablesWith`).

import { CircleSlashIcon } from '@primer/octicons-react';
import { useReactFlow, useViewport, ViewportPortal } from '@xyflow/react';
import { type RefObject, useEffect, useRef, useState } from 'react';
import type { Notation, ViewSchema } from '../../core/view';
import { fkText } from '../fkInference';
import { t } from '../i18n';
import type { NewReference } from '../newColumn';
import { isKey, type Join, type JoinEnd, whyShort } from '../possible';
import { fkColor } from './colors';
import { DASHED } from './edges';
import { GRID, ROW_H, toGrid } from './geometry';
import { markerId } from './Markers';
import { squarePath } from './pathMid';

interface Point {
  x: number;
  y: number;
}

/** Where the pointer is, also for what starts before it moves again. */
export function usePointer(): RefObject<Point> {
  const at = useRef<Point>({ x: 0, y: 0 });
  useEffect(() => {
    const move = (e: PointerEvent) => {
      at.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener('pointermove', move, true);
    return () => window.removeEventListener('pointermove', move, true);
  }, []);
  return at;
}

/** What is under a point of the page: a column of a table, or the table around its columns. */
function endAt(el: Element | null, from: JoinEnd, schema: ViewSchema): JoinEnd | null {
  const name = el?.closest('.react-flow__node-table')?.getAttribute('data-id');
  const table = schema.tables.find((x) => x.name === name);
  if (!table) return null;
  // The button that began it is on the table itself, which only its header stands for.
  if (from.column === null && from.table === name && !el?.closest('.thead')) return null;
  const column = el?.closest('.trow')?.getAttribute('data-column');
  // A row that shows what will be made is not there yet: it stands for the table.
  return { table: table.name, column: table.columns.find((c) => c.name === column)?.name ?? null };
}

/**
 * The rest of a double click that ended a line is not for what is under it: it
 * would write in the box there.
 */
function dropSecondClick() {
  const drop = (e: MouseEvent) => {
    if (e.detail < 2 || !(e.target as Element).closest('.react-flow')) return;
    e.preventDefault();
    e.stopPropagation();
  };
  const stop = () => {
    window.removeEventListener('click', drop, true);
    window.removeEventListener('dblclick', drop, true);
    window.removeEventListener('mousedown', press, true);
  };
  const press = (e: MouseEvent) => {
    if (e.detail < 2) stop(); // Another click.
  };
  window.addEventListener('click', drop, true);
  window.addEventListener('dblclick', drop, true);
  window.addEventListener('mousedown', press, true);
}

export function LinePreview(props: {
  schema: ViewSchema;
  notation: Notation;
  from: JoinEnd;
  /** What a click makes here; null: there is nothing under the pointer. */
  made: Join | null;
  /** No column can be joined to the one the line comes from. */
  nowhere: boolean;
  pointer: RefObject<Point>;
  onOver: (to: JoinEnd | null, single: boolean) => void;
  onEnd: (to: JoinEnd | null, single: boolean) => void;
}) {
  const { schema, from, made } = props;
  const area = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<{ at: Point; el: Element | null } | null>(null);
  const flow = useReactFlow();
  useViewport(); // Drawn again when the view moves under the pointer.

  const latest = useRef(props);
  latest.current = props;
  useEffect(() => {
    const end = (el: Element | null) => endAt(el, latest.current.from, latest.current.schema);
    const look = (el: Element | null, alt: boolean) => {
      setOver({ at: latest.current.pointer.current, el });
      latest.current.onOver(end(el), alt);
    };
    const lookAgain = (alt: boolean) => {
      const { x, y } = latest.current.pointer.current;
      look(document.elementFromPoint(x, y), alt);
    };
    let pressed: Point | null = null;
    const press = (e: PointerEvent) => {
      pressed = { x: e.clientX, y: e.clientY };
    };
    const move = (e: PointerEvent) => look(e.target as Element, e.altKey);
    // Alt joins one column only, also when it is pressed on the way.
    const key = (e: KeyboardEvent) => lookAgain(e.altKey);
    const click = (e: MouseEvent) => {
      const el = e.target as Element;
      if (el.closest('.react-flow')) {
        e.preventDefault();
        e.stopPropagation();
      }
      // The end of a drag that moved the view is no choice. (`detail` is 0 for a key.)
      const far = pressed ? Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) : 0;
      if (e.detail === 0 || far < GRID) {
        dropSecondClick();
        latest.current.onEnd(end(el), e.altKey);
      }
    };
    lookAgain(false);
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('pointermove', move);
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', key);
    window.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('keydown', key);
      window.removeEventListener('keyup', key);
      window.removeEventListener('click', click, true);
    };
  }, []);

  const place = (p: Point) => flow.screenToFlowPosition(p, { snapToGrid: false });
  const path = over && !made?.ok ? pathTo(from, over.at, over.el, place) : null;
  // A column that nothing can reference, and a new one, are at the child's end.
  const child = from.column === null || !isKey(schema, from);
  const many = props.notation === 'idef1x' ? 'dot' : 'zeroOrMany';
  const r = area.current?.getBoundingClientRect();
  const at = r && over && { x: over.at.x - r.left, y: over.at.y - r.top };
  const side = `${r && at && at.x > r.width / 2 ? ' is-left' : ''}${
    made?.ok && over && at && at.y > 64 && isAbove(made, over.at, over.el) ? ' is-up' : ''
  }`;
  return (
    <div ref={area} className="line-area">
      {path && (
        <ViewportPortal>
          <svg className="new-line" aria-hidden="true">
            <path
              d={path}
              style={{ stroke: fkColor(0), strokeDasharray: DASHED }}
              markerStart={child ? `url(#${markerId(many, 0)})` : undefined}
            />
          </svg>
        </ViewportPortal>
      )}
      {at && (
        <div className={`line-preview${side}`} style={{ left: at.x, top: at.y }}>
          {made?.ok ? (
            <>
              <div>
                {t('fk.one')} <span className="mono">{fkText(made.table, made.fk)}</span>
              </div>
              {made.columns.length > 0 && (
                <div>
                  {t('fk.newColumn', {
                    columns: made.columns.map((c) => `${c.name} ${c.type}`).join(', '),
                  })}
                </div>
              )}
            </>
          ) : made && (made.problem || made.exists) ? (
            <>
              <CircleSlashIcon size={12} /> {made.problem ? whyShort(made.problem) : t('fk.exists')}
            </>
          ) : props.nowhere ? (
            <>
              <CircleSlashIcon size={12} /> {t('fk.nowhere')}
            </>
          ) : (
            t(from.column === null ? 'fk.pickTable' : 'fk.pick')
          )}
        </div>
      )}
    </div>
  );
}

/** Whether the pointer is above the row of its box that the line will end at. */
function isAbove({ fk }: NewReference, at: Point, el: Element | null): boolean {
  const box = el?.closest('.react-flow__node-table');
  const columns = box?.getAttribute('data-id') === fk.refTable ? fk.refColumns : fk.columns;
  return columns.some((name) => {
    const row = box?.querySelector(`.trow[data-column="${CSS.escape(name)}"]`);
    return !row || row.getBoundingClientRect().top > at.y; // A new one comes last.
  });
}

/** How far a line goes out of a box before it turns: clear of the sign at its end. */
const OUT = 3 * GRID;

/**
 * The line to the pointer, on the dots; or to the row under it, from side to
 * side as finished lines run (`buildEdges`). `place`: from the page to the diagram.
 */
function pathTo(
  from: JoinEnd,
  at: Point,
  el: Element | null,
  place: (p: Point) => Point,
): string | null {
  const own = document.querySelector(`.react-flow__node[data-id="${CSS.escape(from.table)}"]`);
  const row = from.column
    ? own?.querySelector(`.trow[data-column="${CSS.escape(from.column)}"]`)
    : [...(own?.querySelectorAll('.trow, .trow-spacer') ?? [])].at(-1);
  if (!own || !row) return null;
  const sides = (x: Element) => {
    const r = x.getBoundingClientRect();
    const [a, b] = [place({ x: r.left, y: r.top }), place({ x: r.right, y: r.bottom })];
    return { left: a.x, right: b.x, top: a.y, bottom: b.y, middle: (a.y + b.y) / 2 };
  };
  const box = sides(own);
  // A new column comes under the last one, or in place of the gap when there is only the key.
  const under = !from.column && row.classList.contains('trow');
  const y = sides(row)[under ? 'bottom' : 'top'] + ROW_H / 2;
  const p = place(at);

  const other = el?.closest('.react-flow__node-table');
  const near = p.x > (box.left + box.right) / 2 ? 1 : -1;
  let [dir, to, around] = [near, { x: toGrid(p.x), y: toGrid(p.y) }, false];
  if (other === own && !el?.closest('.trow, .thead')) {
    // Still on the button that began it.
    to = { x: (near > 0 ? box.right : box.left) + 2 * OUT * near, y };
  } else if (other) {
    const b = sides(other);
    to = {
      x: 0,
      y: sides(el?.closest('.trow') ?? (other.querySelector('.thead') as Element)).middle,
    };
    if (b.left >= box.right) [dir, to.x] = [1, b.left];
    else if (b.right <= box.left) [dir, to.x] = [-1, b.right];
    else [dir, to.x, around] = [1, b.right, true];
  }
  const start = { x: dir > 0 ? box.right : box.left, y };
  const ahead = (to.x - start.x) * dir;
  const out = around ? Math.max(ahead, 0) + OUT : Math.max(ahead / 2, OUT);
  return squarePath(start, to, toGrid(start.x + out * dir));
}
