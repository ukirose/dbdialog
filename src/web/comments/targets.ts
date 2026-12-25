// The parts of the page that stand for things of the schema (`data-about`):
// which one is under the pointer, which ones an area encloses, and showing
// which ones a comment is about.

import { findQuote, type Thing } from '../../core/things';

/** Around a point or an area, in the coordinates of the window. */
export type Rect = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;

const read = (el: Element): Thing[] => JSON.parse(el.getAttribute('data-about') ?? '[]');

/** What the element under the pointer stands for, and the element that says so. */
export function targetAt(el: Element): { el: Element; things: Thing[] } | null {
  const target = el.closest('[data-about]');
  return target && { el: target, things: read(target) };
}

/** The elements that stand for one of `things`, whatever the case of their names. */
export function elementsOf(things: Thing[], within: ParentNode = document): Element[] {
  const wanted = new Set(things.map((x) => JSON.stringify([x]).toLowerCase()));
  if (wanted.size === 0) return [];
  return [...within.querySelectorAll('[data-about]')].filter((el) =>
    wanted.has((el.getAttribute('data-about') ?? '').toLowerCase()),
  );
}

/** Whether an area takes a row: its middle line, over a fair part of the narrower of the two. */
function takes(area: Rect, el: Element): boolean {
  const r = el.getBoundingClientRect();
  const middle = (r.top + r.bottom) / 2;
  const width = Math.min(area.right, r.right) - Math.max(area.left, r.left);
  return (
    middle > area.top &&
    middle < area.bottom &&
    width > Math.min(r.width, area.right - area.left) * 0.3
  );
}

/** Whether half of a line or more is in an area. */
function holds(area: Rect, path: SVGPathElement): boolean {
  const toWindow = path.getScreenCTM();
  if (!toWindow) return false;
  const [length, steps] = [path.getTotalLength(), 16];
  let inside = 0;
  for (let i = 0; i <= steps; i++) {
    const p = path.getPointAtLength((length * i) / steps).matrixTransform(toWindow);
    if (p.x > area.left && p.x < area.right && p.y > area.top && p.y < area.bottom) inside++;
  }
  return inside > steps / 2;
}

/**
 * What an area drawn on the diagram is about: whole tables, or else the rows
 * and keys of a table it takes; and the lines in it, unless their table is.
 */
export function enclosed(area: Rect, canvas: Element): Thing[] {
  const out: Thing[] = [];
  const whole = new Set<string>();
  for (const box of canvas.querySelectorAll('.tnode[data-about]')) {
    if (box.classList.contains('is-small')) {
      // Its rows do not show: it is taken as a whole.
      if (takes(area, box)) {
        out.push(...read(box));
        for (const x of read(box)) whole.add(x.table);
      }
      continue;
    }
    const head = box.querySelector('.thead');
    const rows = [...box.querySelectorAll('.trow[data-about], .tkey[data-about]')];
    const taken = rows.filter((x) => takes(area, x));
    const headTaken = head !== null && takes(area, head);
    if (headTaken && (taken.length === rows.length || taken.length === 0)) {
      out.push(...read(box));
      if (taken.length === rows.length) for (const x of read(box)) whole.add(x.table);
    } else out.push(...taken.flatMap(read));
  }
  const lines = new Map<string, Thing[]>();
  for (const line of canvas.querySelectorAll('.react-flow__edge [data-about]')) {
    const path = line.querySelector<SVGPathElement>('.react-flow__edge-path');
    const things = read(line);
    if (path && !things.some((x) => whole.has(x.table)) && holds(area, path))
      lines.set(JSON.stringify(things), things);
  }
  return [...out, ...[...lines.values()].flat()];
}

let marked: Element[] = [];

/** Shows these elements as what a comment is, or would be, about; the ones before no more. */
export function mark(els: Element[]): void {
  for (const el of marked) if (!els.includes(el)) el.removeAttribute('data-target');
  for (const el of els) el.setAttribute('data-target', '');
  marked = els;
}

/** The text of the SQL up to a point in it. */
function lengthTo(sql: Element, node: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(sql);
  range.setEnd(node, offset);
  return range.toString().length;
}

/** The part of a table's SQL that is selected, or else the line at a point. */
export function quoteAt(sql: HTMLElement, x: number, y: number): Thing | null {
  const text = sql.textContent ?? '';
  const code = sql.querySelector('code') ?? sql;
  const selection = window.getSelection();
  let [from, to] = [0, 0];
  if (selection && !selection.isCollapsed && selection.containsNode(code, true)) {
    const range = selection.getRangeAt(0);
    if (!code.contains(range.startContainer) || !code.contains(range.endContainer)) return null;
    from = lengthTo(code, range.startContainer, range.startOffset);
    to = lengthTo(code, range.endContainer, range.endOffset);
  } else {
    const caret = document.caretPositionFromPoint?.(x, y);
    if (!caret || !code.contains(caret.offsetNode)) return null;
    const at = lengthTo(code, caret.offsetNode, caret.offset);
    from = text.lastIndexOf('\n', at - 1) + 1;
    to = text.indexOf('\n', at);
    if (to < 0) to = text.length;
  }
  const quote = text.slice(from, to).trim();
  const start = from + text.slice(from, to).indexOf(quote);
  return quote ? { kind: 'sql', table: sql.dataset.table ?? '', quote, start } : null;
}

/** Shows the words of the SQL that a comment is about, when the sidebar has them. */
export function markQuotes(things: Thing[]): void {
  if (!('highlights' in CSS)) return; // They are on the card too.
  CSS.highlights.delete('quote');
  const ranges = things.flatMap((x) => {
    const code =
      x.kind === 'sql' && document.querySelector(`.sql[data-table="${CSS.escape(x.table)}"] code`);
    if (!code) return [];
    const at = findQuote(code.textContent ?? '', x.quote, x.start);
    if (at < 0) return [];
    const range = document.createRange();
    const texts = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let before = 0;
    let open = false;
    for (let n = texts.nextNode(); n; n = texts.nextNode()) {
      const length = n.textContent?.length ?? 0;
      if (!open && before + length > at) {
        range.setStart(n, at - before);
        open = true;
      }
      if (open && before + length >= at + x.quote.length) {
        range.setEnd(n, at + x.quote.length - before);
        return [range];
      }
      before += length;
    }
    return [];
  });
  if (ranges.length) CSS.highlights.set('quote', new Highlight(...ranges));
}
