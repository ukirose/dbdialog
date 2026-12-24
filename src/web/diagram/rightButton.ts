// The right button of the mouse: pressed, it opens the menu of what is under
// the pointer; held and moved, it moves the diagram, from over a box too.

import { useReactFlow } from '@xyflow/react';
import { useEffect, useRef } from 'react';

/** Less than this is a press with an unsteady hand. */
const SLOP = 4;

export function useRightButton(open: (x: number, y: number, on: Element) => void): void {
  const flow = useReactFlow();
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    const onDiagram = (e: Event) => {
      const el = e.target as Element;
      // A field has the browser's own menu, to paste and to correct.
      return el.closest('.react-flow') && !el.closest('input, textarea') ? el : null;
    };
    let from: { x: number; y: number; on: Element; view: { x: number; y: number } } | null = null;
    let moved = false;
    // Some systems ask for the menu when the button goes down, some when it goes up.
    let pressed = false;
    const down = (e: PointerEvent) => {
      const on = e.button === 2 ? onDiagram(e) : null;
      pressed = on !== null;
      moved = false;
      from = on && { x: e.clientX, y: e.clientY, on, view: flow.getViewport() };
    };
    const move = (e: PointerEvent) => {
      if (!from) return;
      const [dx, dy] = [e.clientX - from.x, e.clientY - from.y];
      if (!moved && Math.hypot(dx, dy) < SLOP) return;
      moved = true;
      from.on.closest('.canvas')?.classList.add('is-moving');
      flow.setViewport({ x: from.view.x + dx, y: from.view.y + dy, zoom: flow.getZoom() });
    };
    const drop = () => {
      from?.on.closest('.canvas')?.classList.remove('is-moving');
      from = null;
    };
    const up = (e: PointerEvent) => {
      if (!from || e.button !== 2) return;
      const { on } = from;
      drop();
      if (!moved) latest.current(e.clientX, e.clientY, on);
    };
    const menu = (e: MouseEvent) => {
      const on = onDiagram(e);
      if (!on) return;
      e.preventDefault();
      // Not the button's: Ctrl and a click, a long touch, the menu key.
      if (!pressed) latest.current(e.clientX, e.clientY, on);
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', drop, true);
    window.addEventListener('contextmenu', menu, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', drop, true);
      window.removeEventListener('contextmenu', menu, true);
    };
  }, [flow]);
}
