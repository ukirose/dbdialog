// What the keys do, all in one place. Those with ⌘ or Ctrl, and the letters,
// work anywhere on the page; the others act on what is chosen on the diagram.

import { useEffect, useRef } from 'react';

const ARROWS = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
} as const;
export type Side = (typeof ARROWS)[keyof typeof ARROWS];

export type KeyAction =
  | 'undo'
  | 'redo'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'fit'
  | 'help'
  | 'comment'
  | 'addTable'
  // On the diagram only:
  | 'edit'
  | 'addColumn'
  | 'delete'
  | 'leave'
  | Side
  | `move-${Side}`;

type Press = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/** As in other drawing tools: Figma, Miro, Excalidraw. */
export function keyAction(e: Press): KeyAction | null {
  const k = e.key.toLowerCase();
  if (e.altKey) return null;
  if (e.metaKey || e.ctrlKey) {
    if (k === 'z') return e.shiftKey ? 'redo' : 'undo';
    if (k === 'y' && e.ctrlKey) return 'redo';
    // The key of "+" without Shift: "=" on a US keyboard, ";" on a Japanese one.
    if (k === '+' || k === '=' || k === ';') return 'zoomIn';
    if (k === '-') return 'zoomOut';
    if (k === '0') return 'zoomReset';
    return null;
  }
  const side = ARROWS[e.key as keyof typeof ARROWS];
  if (side) return e.shiftKey ? `move-${side}` : side;
  if (k === 'enter') return e.shiftKey ? 'addColumn' : 'edit';
  if (k === '+' || k === '=') return 'zoomIn';
  if (k === '?') return 'help';
  if (e.shiftKey) return e.code === 'Digit1' ? 'fit' : null;
  if (k === '-') return 'zoomOut';
  if (k === 'c') return 'comment';
  if (k === 't') return 'addTable';
  if (k === 'delete' || k === 'backspace') return 'delete';
  if (k === 'escape') return 'leave';
  return null;
}

/** A field that takes back its own typing. */
const TEXT = 'textarea, input:not([type=checkbox], [type=radio])';
const DIAGRAM_ONLY = /^(edit|addColumn|delete|leave|(move-)?(up|down|left|right))$/;
/** Pressed once, not again and again while the key is held. */
const ONCE = /^(edit|addColumn|delete|addTable|comment|help)$/;

/** Calls `act` with what a key does and the element that has the focus; false: not its key. */
export function useKeys(act: (action: KeyAction, focused: HTMLElement) => boolean): void {
  const latest = useRef(act);
  latest.current = act;
  useEffect(() => {
    // With no element focused, the arrows scroll the sidebar once it was pressed.
    let sidebar = false;
    const press = (e: PointerEvent) => {
      sidebar = (e.target as Element).closest('.panel') !== null;
    };
    const key = (e: KeyboardEvent) => {
      const action = e.isComposing ? null : keyAction(e);
      if (!action) return;
      const el = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey) {
        if (el.matches(TEXT) && (action === 'undo' || action === 'redo')) return;
      } else if (
        /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) ||
        el.closest('[role=menu], [role=dialog], [role=alertdialog]')
      )
        return;
      if (DIAGRAM_ONLY.test(action)) {
        if (!(el.closest('.canvas') || (el === document.body && !sidebar))) return;
        if (/^(edit|addColumn)$/.test(action) && el.closest('button, a')) return;
      }
      const done = (e.repeat && ONCE.test(action)) || latest.current(action, el);
      if (done) e.preventDefault();
      // With the arrows, React Flow would move a box, and that would not be saved.
      if (done || ARROWS[e.key as keyof typeof ARROWS]) e.stopPropagation();
    };
    window.addEventListener('pointerdown', press, true);
    // Before React Flow, a card or a menu hears of it.
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('keydown', key, true);
    };
  }, []);
}
