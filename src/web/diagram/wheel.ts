// Scrolling on the diagram: with a mouse it zooms, with a touchpad two fingers
// move the diagram. A page cannot tell the two apart (a tool that smooths the
// wheel of a mouse makes it scroll like a touchpad), so it is a setting.

import { useReactFlow, useReactFlowStoreApi } from '@xyflow/react';
import { useEffect, useRef } from 'react';

export type Pointing = 'mouse' | 'touchpad';

const KEY = 'dbdialog.pointing';

/** The setting, or null while nobody has made it. */
export function storedPointing(): Pointing | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'mouse' || v === 'touchpad' ? v : null;
  } catch {
    return null;
  }
}

export function storePointing(pointing: Pointing): void {
  try {
    localStorage.setItem(KEY, pointing);
  } catch {
    // Not remembered; it still applies to this page.
  }
}

type Scroll = Pick<WheelEvent, 'deltaY' | 'deltaMode'> & { wheelDeltaY?: number };

/**
 * Whether a wheel turned by a step, as those of most mice do: Firefox counts
 * lines then. The others have pixels for everything, but Chrome a whole 120
 * for a step, where a touchpad on a Mac has three for a pixel. Safari has a
 * tenth of a line of 40 pixels, in binary: 4.000244140625.
 */
export function isStep(e: Scroll): boolean {
  const old = e.wheelDeltaY ?? 0;
  const px = Math.abs(e.deltaY);
  return (
    e.deltaMode !== 0 ||
    (old !== 0 && old % 120 === 0 && old !== -3 * e.deltaY) ||
    (px >= 4 && px % 1 > 0 && px % 1 < 0.01)
  );
}

/** How many times one wheel event doubles the zoom; negative: halves it. */
export function doublings(e: Scroll): number {
  return -Math.sign(e.deltaY) * (isStep(e) ? 1 / 4 : Math.abs(e.deltaY) / 400);
}

/**
 * Zooms on scrolling, keeping what is under the pointer in place. The rest is
 * left to React Flow: a pinch (it comes with Ctrl), sideways, and with a
 * touchpad the moving. `onSmooth` hears of scrolling that may be a touchpad's.
 */
export function useWheelZoom(pointing: Pointing, onSmooth: () => void): void {
  const flow = useReactFlow();
  const { optionsStore } = useReactFlowStoreApi();
  const latest = useRef({ pointing, onSmooth });
  latest.current = { pointing, onSmooth };
  useEffect(() => {
    const wheel = (e: WheelEvent) => {
      const step = isStep(e); // Asked first: Firefox answers in lines only then.
      const pane = (e.target as Element).closest('.react-flow__renderer');
      if (!pane || e.ctrlKey || e.shiftKey || e.deltaY === 0) return;
      if (latest.current.pointing === 'touchpad' && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      if (!step) latest.current.onSmooth();
      const { minZoom, maxZoom } = optionsStore.getState();
      const { x, y, zoom } = flow.getViewport();
      const next = Math.min(maxZoom, Math.max(minZoom, zoom * 2 ** doublings(e)));
      const r = pane.getBoundingClientRect();
      const [px, py] = [e.clientX - r.left, e.clientY - r.top];
      flow.setViewport({
        x: px - ((px - x) * next) / zoom,
        y: py - ((py - y) * next) / zoom,
        zoom: next,
      });
    };
    window.addEventListener('wheel', wheel, { capture: true, passive: false });
    return () => window.removeEventListener('wheel', wheel, { capture: true });
  }, [flow, optionsStore]);
}
