// What ⌘Z takes back: the user's own steps on this page, the latest first. What
// an agent or an editor wrote to the file meanwhile stays.

import { useMemo, useRef } from 'react';
import type { LayoutRoute } from '../core/view';

/** Where boxes are, and how wide (0: as wide as their content). */
export type Places = Record<string, { x: number; y: number; w: number }>;

export type Step =
  /** An edit of the file, by the number the server gave it. */
  | { kind: 'edit'; id: number }
  | { kind: 'suggestion'; id: number }
  /** Boxes that moved: where they were. `routes`: the lines before an automatic layout. */
  | { kind: 'layout'; places: Places; routes?: Record<string, LayoutRoute> };

const MOST_STEPS = 100;

/**
 * `takeBack` undoes a step, and resolves to the step that undoes that, or to
 * null when there is none; 'later' when it could not be tried now.
 */
export function useHistory(takeBack: (step: Step) => Promise<Step | null | 'later'>) {
  const latest = useRef(takeBack);
  latest.current = takeBack;
  return useMemo(() => {
    let past: Step[] = [];
    let future: Step[] = [];
    // One after the other: keys come faster than the server answers.
    let last: Promise<unknown> = Promise.resolve();
    const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
      const next = last.then(work, work);
      last = next;
      return next;
    };
    return {
      /** For an edit and its remember(): a key pressed before the answer waits for it. */
      inTurn,
      /** Whether there is something to take back, or to do again. */
      get can() {
        return { undo: past.length > 0, redo: future.length > 0 };
      },
      remember(step: Step) {
        past = [...past.slice(1 - MOST_STEPS), step];
        future = [];
      },
      /** Takes back the last step, or the given one if it still stands. */
      undo: (which?: Step) =>
        inTurn(async () => {
          const step = which ?? past.at(-1);
          if (!step || !past.includes(step)) return;
          const back = await latest.current(step);
          if (back === 'later') return;
          past = past.filter((x) => x !== step);
          if (back) future = [...future, back];
        }),
      redo: () =>
        inTurn(async () => {
          const step = future.at(-1);
          const back = step && (await latest.current(step));
          if (!step || back === 'later') return;
          future = future.slice(0, -1);
          if (back) past = [...past, back];
        }),
    };
  }, []);
}
