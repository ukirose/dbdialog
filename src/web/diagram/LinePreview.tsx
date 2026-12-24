// While a foreign key is being made: what it will be, beside the pointer. A
// line is dragged from a dot to a column (React Flow draws it), or the dot is
// clicked and then the column.

import { CircleSlashIcon } from '@primer/octicons-react';
import { getBezierPath, type Handle, Position, useConnection } from '@xyflow/react';
import { useEffect, useRef, useState } from 'react';
import type { ViewSchema } from '../../core/view';
import { fkText, type LineEnd } from '../fkInference';
import { t } from '../i18n';
import { type JoinEnd, joinOf, whyShort } from '../possible';

/** The column a handle of a box stands for: its id is a side and the name. */
export const columnAt = (table: string, handle: string): LineEnd => ({
  table,
  column: handle.slice(2),
});

const endOf = (h: Handle | null) => (h?.id ? columnAt(h.nodeId, h.id) : null);

/** What is under a point of the page: a column of a table, or the table around its columns. */
export function endAt(el: Element | null, from: JoinEnd | null): JoinEnd | null {
  const table = el?.closest('.react-flow__node-table')?.getAttribute('data-id');
  if (!table) return null;
  // The button that began it is on the table itself, which only its header stands for.
  if (from?.column === null && from.table === table && !el?.closest('.thead')) return null;
  return { table, column: el?.closest('.trow')?.getAttribute('data-column') ?? null };
}

interface Point {
  x: number;
  y: number;
}

export function LinePreview(props: {
  schema: ViewSchema;
  /** No column can be joined to the one the line comes from. */
  nowhere: boolean;
  /** What a menu named, or the column whose dot was clicked. */
  from: JoinEnd | null;
  /** What was clicked then; null: nothing that can be joined. */
  onEnd: (to: JoinEnd | null, single: boolean) => void;
}) {
  const { schema, from } = props;
  const line = useConnection();
  // Alt joins one column only, also when it is pressed on the way.
  const [alt, setAlt] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => setAlt(e.altKey);
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', key);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('keyup', key);
    };
  }, []);

  // Where the pointer is when a column is chosen, before it moves again.
  const pointer = useRef<Point>({ x: 0, y: 0 });
  useEffect(() => {
    const move = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener('pointermove', move, true);
    return () => window.removeEventListener('pointermove', move, true);
  }, []);

  const area = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<{ at: Point; to: JoinEnd | null } | null>(null);
  const latest = useRef(props.onEnd);
  latest.current = props.onEnd;
  useEffect(() => {
    if (!from) return;
    const see = (el: Element | null) => {
      const r = area.current?.getBoundingClientRect();
      const { x, y } = pointer.current;
      if (r) setOver({ at: { x: x - r.left, y: y - r.top }, to: endAt(el, from) });
    };
    see(document.elementFromPoint(pointer.current.x, pointer.current.y));
    const move = (e: PointerEvent) => see(e.target as Element);
    const click = (e: MouseEvent) => {
      const el = e.target as Element;
      if (el.closest('.react-flow')) {
        e.preventDefault();
        e.stopPropagation();
      }
      latest.current(endAt(el, from), e.altKey);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('click', click, true);
    };
  }, [from]);

  let label: { at: Point; from: JoinEnd | null; to: JoinEnd | null } | null = null;
  let path = '';
  if (line.inProgress) {
    const at = line.pointer;
    const r = area.current?.getBoundingClientRect();
    const under = r && document.elementFromPoint(at.x + r.left, at.y + r.top);
    label = {
      at,
      from: endOf(line.fromHandle),
      to: endOf(line.toHandle) ?? endAt(under ?? null, null),
    };
  } else if (from && over) {
    label = { at: over.at, from, to: over.to };
    const dot = startOf(area.current, from, over.at);
    if (dot)
      [path] = getBezierPath({
        sourceX: dot.x,
        sourceY: dot.y,
        sourcePosition: dot.side,
        targetX: over.at.x,
        targetY: over.at.y,
        targetPosition: dot.side === Position.Left ? Position.Right : Position.Left,
      });
  }
  const made = label?.from && label.to && joinOf(schema, label.from, label.to, alt);
  return (
    <div ref={area} className="line-area">
      {path && (
        <svg aria-hidden="true">
          <path d={path} className="react-flow__connection-path" />
        </svg>
      )}
      {label && (
        <div
          className={`line-preview${label.at.x > (area.current?.clientWidth ?? 0) / 2 ? ' is-left' : ''}`}
          style={{ left: label.at.x, top: label.at.y }}
        >
          {made?.ok ? (
            <>
              {t('fk.one')}
              <span className="mono">{fkText(made.table, made.fk)}</span>
              {made.columns.length > 0 && (
                <span className="line-new">
                  {t('fk.newColumn', {
                    columns: made.columns.map((c) => `${c.name} ${c.type}`).join(', '),
                  })}
                </span>
              )}
            </>
          ) : made && (made.problem || made.exists) ? (
            <>
              <CircleSlashIcon size={12} />
              {made.problem ? whyShort(made.problem) : t('fk.exists')}
            </>
          ) : props.nowhere ? (
            <>
              <CircleSlashIcon size={12} />
              {t('fk.nowhere')}
            </>
          ) : (
            t(!from ? 'fk.drawing' : from.column === null ? 'fk.pickTable' : 'fk.pick')
          )}
        </div>
      )}
    </div>
  );
}

/** The dot of a column on the side of the pointer; for a table, the end of its header. */
function startOf(area: HTMLElement | null, from: JoinEnd, to: Point) {
  const box = area?.parentElement?.querySelector(
    `.react-flow__node[data-id="${CSS.escape(from.table)}"]`,
  );
  const row = box?.querySelector(
    from.column === null ? '.thead' : `.trow[data-column="${CSS.escape(from.column)}"]`,
  );
  if (!area || !row) return null;
  const [a, r] = [area.getBoundingClientRect(), row.getBoundingClientRect()];
  const left = Math.abs(r.left - a.left - to.x) < Math.abs(r.right - a.left - to.x);
  return {
    x: (left ? r.left : r.right) - a.left,
    y: (r.top + r.bottom) / 2 - a.top,
    side: left ? Position.Left : Position.Right,
  };
}
