// The comment mode. What is pointed at is outlined; a click comments on it
// instead of doing what it does, a drag draws an area around several things,
// and words selected in the SQL are commented on as they are.

import { type RefObject, useEffect, useRef, useState } from 'react';
import type { Place, Thing } from '../../core/things';
import type { ThreadSpot } from '../../core/threads';
import { on, tableThing } from './spots';
import { elementsOf, enclosed, mark, quoteAt, type Rect, targetAt } from './targets';

/** What keeps working as it does: the pins, and what is not part of the schema. */
const LEFT_ALONE =
  '.pin, .canvas-toolbar, .react-flow__minimap, .react-flow__attribution, .is-new, .empty';

/** How far the pointer moves before a click is a drag. */
const SLOP = 5;

/** Beside what the card opens: the box a thing is in, at its height, so that it covers neither. */
function besideOf(el: Element, at: DOMRect): DOMRect {
  if (el instanceof SVGElement) return at;
  const { left, top, width, height } = el.getBoundingClientRect();
  const box = el.closest('.tnode')?.getBoundingClientRect();
  return box
    ? new DOMRect(box.left, top, box.width, Math.min(height, box.bottom - top))
    : new DOMRect(left, top, width, height);
}

/** The element under an event when the mode takes it: all of the diagram, and things in the sidebar. */
function taken(e: Event): Element | null {
  const el = e.target as Element;
  if (el.closest(LEFT_ALONE)) return null;
  return el.closest('.canvas') || el.closest('.panel :is([data-about], .sql)') ? el : null;
}

export function CommentMode(props: {
  /** Holds the diagram and the sidebar. */
  root: RefObject<HTMLElement | null>;
  /** A card is open: nothing is being pointed at. */
  busy: boolean;
  placeAt: (x: number, y: number) => Place;
  onPick: (spot: ThreadSpot, at: DOMRect) => void;
}) {
  const [area, setArea] = useState<Rect | null>(null);
  const latest = useRef(props);
  latest.current = props;

  useEffect(() => {
    const root = props.root.current;
    if (!root) return;
    let from: { x: number; y: number; el: Element } | null = null;
    let drawn: Rect | null = null;

    const canvas = root.querySelector('.canvas') ?? root;
    const inside = (area: Rect): [Thing[], Element[]] => {
      const things = enclosed(area, canvas);
      return [things, elementsOf(things, canvas)];
    };
    const over = (e: PointerEvent) => {
      if (from) {
        const { x, y } = from;
        const far = Math.hypot(e.clientX - x, e.clientY - y) > SLOP;
        if (!from.el.closest('.canvas') || !(drawn || far)) return;
        drawn = {
          left: Math.min(x, e.clientX),
          top: Math.min(y, e.clientY),
          right: Math.max(x, e.clientX),
          bottom: Math.max(y, e.clientY),
        };
        setArea(drawn);
        mark(inside(drawn)[1]);
      } else if (!latest.current.busy && e.target instanceof Element && !e.target.closest('.pin')) {
        const el = root.contains(e.target) ? taken(e) : null;
        const target = el && !el.closest('.sql') ? targetAt(el) : null;
        mark(target ? [target.el] : []);
      }
    };
    const down = (e: PointerEvent) => {
      const el = e.button === 0 ? taken(e) : null;
      if (!el) return;
      e.stopPropagation();
      from = { x: e.clientX, y: e.clientY, el };
    };
    const up = (e: PointerEvent) => {
      if (!from) return;
      const { el } = from;
      const { onPick, placeAt } = latest.current;
      const sql = el.closest<HTMLElement>('.sql');
      if (drawn) {
        const { left, top, right, bottom } = drawn;
        const [things, els] = inside(drawn);
        const spot = things.length
          ? on(...things)
          : { things, place: placeAt((left + right) / 2, (top + bottom) / 2) };
        // The card opens beside all of what is in it, though an area can cut through rows.
        const sides = els.map((el) => el.getBoundingClientRect());
        const start = Math.min(left, ...sides.map((x) => x.left));
        const end = Math.max(right, ...sides.map((x) => x.right));
        onPick(spot, new DOMRect(start, top, end - start, bottom - top));
      } else {
        const at = new DOMRect(e.clientX, e.clientY);
        const target = sql ? null : targetAt(el);
        if (sql) {
          const quote = quoteAt(sql, e.clientX, e.clientY);
          onPick(on(quote ?? tableThing(sql.dataset.table ?? '')), besideOf(sql, at));
        } else if (target) onPick(on(...target.things), besideOf(target.el, at));
        else onPick({ things: [], place: placeAt(e.clientX, e.clientY) }, at);
      }
      from = null;
      drawn = null;
      setArea(null);
    };
    const drop = () => {
      from = null;
      drawn = null;
      setArea(null);
    };
    // Before the diagram, its boxes and the fields of the sidebar hear of it.
    const swallow = (e: Event) => {
      const el = taken(e);
      if (!el) return;
      e.stopPropagation();
      // Words are selected in the SQL as anywhere.
      if (!(e.type === 'mousedown' && el.closest('.sql'))) e.preventDefault();
    };
    const swallowed = ['mousedown', 'touchstart', 'click', 'dblclick', 'contextmenu'] as const;
    root.addEventListener('pointerdown', down, true);
    for (const type of swallowed) root.addEventListener(type, swallow, true);
    window.addEventListener('pointermove', over);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', drop);
    return () => {
      root.removeEventListener('pointerdown', down, true);
      for (const type of swallowed) root.removeEventListener(type, swallow, true);
      window.removeEventListener('pointermove', over);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', drop);
      mark([]);
    };
  }, [props.root]);

  return (
    area && (
      <div
        className="comment-area"
        style={{
          left: area.left,
          top: area.top,
          width: area.right - area.left,
          height: area.bottom - area.top,
        }}
      />
    )
  );
}
