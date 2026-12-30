import {
  AlertIcon,
  CheckCircleIcon,
  CommentDiscussionIcon,
  CommentIcon,
  DatabaseIcon,
  DotFillIcon,
  PlusIcon,
  QuestionIcon,
  SidebarCollapseIcon,
  SidebarExpandIcon,
  StopIcon,
  TableIcon,
  XIcon,
} from '@primer/octicons-react';
import {
  AnchoredOverlay,
  Button,
  Flash,
  IconButton,
  useConfirm,
  VisuallyHidden,
} from '@primer/react';
import {
  ConnectionMode,
  type EdgeMouseHandler,
  type NodeMouseHandler,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useNodesState,
  useReactFlow,
  useReactFlowStoreApi,
  type Viewport,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ColumnSpec, Op } from '../core/ops';
import { type ThreadMessage, type ThreadSpot, type ViewThread, WHOLE } from '../core/threads';
import type {
  ApiError,
  LayoutRoute,
  Notation,
  Position,
  ViewDiagnostic,
  ViewKey,
  ViewSchema,
  ViewTable,
} from '../core/view';
import {
  type OpResult,
  saveLayout,
  saveNotation,
  saveSelection,
  sendOps,
  talk,
  undoEdit,
  useServerState,
} from './api';
import { CommentMode } from './comments/CommentMode';
import { type Mode, ModeMenu, ReadOnly, storedMode, storeMode } from './comments/mode';
import { LoosePins } from './comments/Pins';
import {
  columnThing,
  fkThing,
  on,
  pinsOf,
  spotText,
  tableThing,
  threadsAt,
} from './comments/spots';
import { TalkCard, type ThreadActions, ThreadList } from './comments/Threads';
import { elementsOf, mark, markQuotes } from './comments/targets';
import { makeRoom, runsInto, shiftToFree } from './diagram/apart';
import { CanvasToolbar } from './diagram/CanvasToolbar';
import { assignFkColors, fkKey, fkMuted } from './diagram/colors';
import { type DiagramActions, DiagramContext, type EditField } from './diagram/context';
import { DiagramMenu, type MenuTarget } from './diagram/DiagramMenu';
import {
  type Box,
  buildEdges,
  type Emphasis,
  FkEdge,
  type FkEdgeType,
  SelfLoopEdge,
} from './diagram/edges';
import { elkLayout, type Measured } from './diagram/elkLayout';
import {
  autoLayout,
  boxBeside,
  boxRows,
  nodeSize,
  placeNew,
  rowCenter,
  SMALL,
  STEP,
  toStep,
} from './diagram/geometry';
import { type Landed, Landing } from './diagram/Landing';
import { LinePreview, usePointer } from './diagram/LinePreview';
import { Markers } from './diagram/Markers';
import { NewTableNode, type NewTableNodeType } from './diagram/NewTableNode';
import { OverviewMap } from './diagram/OverviewMap';
import { useRightButton } from './diagram/rightButton';
import { TableNode, type TableNodeType } from './diagram/TableNode';
import { type Pointing, storedPointing, storePointing, useWheelZoom } from './diagram/wheel';
import { fkText, type LineEnd } from './fkInference';
import { type Places, type Step, useHistory } from './history';
import { applyDefault, chooseLang, getLang, type Lang, t } from './i18n';
import { type Side, useKeys } from './keys';
import { opsOf } from './newColumn';
import { TypeOptions } from './panel/controls';
import { Help, Overview } from './panel/Overview';
import { TablePanel } from './panel/TablePanel';
import {
  addedTo,
  isKey,
  type JoinEnd,
  joinOf,
  possibleEnds,
  problemOf,
  sourceAround,
  tablesWith,
  why,
} from './possible';
import { Search } from './Search';
import type { Hit } from './schemaSearch';
import { TipLayer } from './Tip';
import { valueFlow } from './valueFlow';

const nodeTypes = { table: TableNode, newTable: NewTableNode };
const edgeTypes = { fk: FkEdge, selfLoop: SelfLoopEdge };
/** Room around the whole diagram: at the bottom, for the bar, which has more lines in a narrow window. */
const around = (canvas: HTMLElement | null) => {
  const bar = canvas?.querySelector('.canvas-toolbar')?.clientHeight ?? 0;
  return { x: '6.52%', top: '6.52%', bottom: `${bar + 32}px` } as const;
};
/** The id of the box of a table being written; no table name can contain U+0000. */
const NEW_TABLE = '\u0000new table';
type AnyNode = TableNodeType | NewTableNodeType;

/** What the pointer is over: a table, one foreign key's lines, or a key listed in a box. */
type Hover =
  | { kind: 'table'; name: string }
  | { kind: 'fk'; table: string; fkId: string }
  | { kind: 'key'; table: string; key: ViewKey }
  | null;

interface Toast {
  text: string;
  tone: 'error' | 'info';
  action?: { label: string; run: () => void };
}

const NO_SCHEMA: ViewSchema = {
  file: '',
  version: 0,
  tables: [],
  diagnostics: [],
  otherStatements: [],
};

const TOWARDS: Record<Side, [number, number]> = {
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
};

const SIDEBAR_KEY = 'dbdialog.sidebarWidth';

/** The width it was dragged to; null: the default (styles.css). */
function storedSidebarWidth(): number | null {
  try {
    const n = Number(localStorage.getItem(SIDEBAR_KEY));
    return Number.isFinite(n) && n >= 280 ? n : null;
  } catch {
    return null; // storage can be unavailable; the default still works
  }
}

/** Whether the sidebar opens for what is chosen; the browser remembers it, like the width. */
const SIDEBAR_OPEN_KEY = 'dbdialog.sidebarOpen';
/**
 * How long a click waits before the sidebar opens: it takes room from the
 * diagram, and the second click of a double click must not land on it.
 */
const DOUBLE_CLICK = 300;
/** With less room than this left for the diagram, editing on it closes the sidebar. */
const TIGHT = 480;

function storedSidebarOpen(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_OPEN_KEY) !== 'false';
  } catch {
    return true;
  }
}

const lower = (s: string) => s.toLowerCase();
const KEY_HIGHLIGHT: Record<string, string> = {
  primary: 'var(--bgColor-attention-muted)',
  unique: 'var(--bgColor-done-muted)',
};
const INTEGER = /^(tiny|small|medium|big)?int(eger)?\b/i;

/** The size of a box without the buttons it has while selected. Nothing is painted in between. */
function restingSize(el: HTMLElement): { width: number; height: number } {
  const selected = el.classList.contains('is-selected');
  if (selected) el.classList.add('is-resting');
  const size = { width: el.offsetWidth, height: el.offsetHeight };
  if (selected) el.classList.remove('is-resting');
  return size;
}

/**
 * A box as the page draws it while it is not selected (its rows included), or
 * an estimate when it is not drawn.
 */
function measure(tbl: ViewTable, showComments: boolean): Measured {
  const el = document.querySelector<HTMLElement>(
    `.react-flow__node[data-id="${CSS.escape(tbl.name)}"] .tnode`,
  );
  if (el && el.offsetWidth > 0) {
    const rows: Record<string, number> = {};
    for (const r of el.querySelectorAll<HTMLElement>('.trow[data-column]')) {
      rows[r.dataset.column ?? ''] = r.offsetTop + r.offsetHeight / 2;
    }
    return { ...restingSize(el), rows };
  }
  const size = nodeSize(tbl, showComments);
  return {
    ...size,
    rows: Object.fromEntries(tbl.columns.map((c) => [c.name, rowCenter(tbl, c.name)])),
  };
}

function diagText(d: ViewDiagnostic): string {
  return t(`diag.${d.code}`, d.params);
}

/** Whether what still uses it can be deleted with it: those constraints are counted. */
const cascades = (e: ApiError) => e.code === 'referenced' && e.params?.count !== undefined;

function errorText(e: ApiError): string {
  if (e.code === 'conflict' || e.code === 'not-found' || e.code === 'network')
    return t(`error.${e.code}`);
  if (e.code === 'impossible') return t(`diag.${e.params?.why}`, e.params);
  if (e.code === 'not-utf8') return t('error.not-utf8', e.params);
  if (e.code === 'referenced' && !cascades(e)) return t('error.column-used', e.params);
  if (e.code === 'invalid' || e.code === 'referenced' || e.code === 'exists')
    return t(`error.${e.code}`, { message: e.message });
  return t('error.other', { message: e.message });
}

function Diagram() {
  const { state, connection, setState } = useServerState();
  const confirmDialog = useConfirm();
  const [lang, setLangState] = useState<Lang>(getLang());
  const uiLang = state?.ui?.lang;
  // The server says which language to start in (dbdialog --lang); a choice made
  // in this browser (under "?") wins.
  useEffect(() => {
    if (uiLang) setLangState(applyDefault(uiLang));
  }, [uiLang]);
  const [selected, setSelected] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  /** Several tables, framed with Shift and a drag; only while none is chosen by itself. */
  const [group, setGroup] = useState<string[]>([]);
  /** While they are being framed, the diagram itself keeps what is in the frame. */
  const framing = useRef(false);
  const [focusFk, setFocusFk] = useState<{ table: string; fkId: string } | null>(null);
  const [hover, setHover] = useState<Hover>(null);
  /**
   * A foreign key being made: what it starts from, and what the pointer is on;
   * a click there writes it. `single`: with Alt, of that one column only.
   */
  const [linking, setLinking] = useState<{
    from: JoinEnd;
    to: JoinEnd | null;
    single: boolean;
    clicked?: boolean;
  } | null>(null);
  const [editing, setEditing] = useState<{
    table: string;
    field: EditField;
    column: string | null;
  } | null>(null);
  const [colDraft, setColDraft] = useState<{ table: string; after: string | null } | null>(null);
  const [picking, setPicking] = useState<{
    table: string;
    kind: 'unique' | 'index';
    columns: string[];
  } | null>(null);
  const [newTableAt, setNewTableAt] = useState<Position | null>(null);
  /** The open menu; `id` tells it from one opened before, elsewhere. */
  const [menu, setMenu] = useState<{ id: number; target: MenuTarget } | null>(null);
  const menuAnchor = useRef<HTMLElement | null>(null);
  /** Where the menu of a right-click opens. */
  const menuSpot = useRef<HTMLSpanElement>(null);
  const pointer = usePointer();
  const [widths, setWidths] = useState<Record<string, number | null>>({});
  const [toast, setToast] = useState<Toast | null>(null);
  const [mode, setMode] = useState<Mode>(storedMode);
  const viewing = mode === 'view';
  /** The open card: some threads, or a new comment. */
  const [card, setCard] = useState<{
    at: DOMRect;
    /** What it was opened from: a pin, a row of the list, a button. */
    from: HTMLElement | null;
    spot: ThreadSpot;
    /** The threads it opened with, which stay on it when the agent closes them. */
    ids: number[];
    compose: boolean;
  } | null>(null);
  /** The comment mode: a click or a drag says what to comment on. */
  const [commenting, setCommenting] = useState(false);
  /** Counts suggestions: the sidebar's fields go back to what the file says after each. */
  const [suggested, setSuggested] = useState(0);
  const [showComments, setShowComments] = useState(true);
  const [helpOpen, setHelpOpen] = useState(false);
  const [pointing, setPointing] = useState<Pointing>(() => storedPointing() ?? 'mouse');
  const changePointing = useCallback((next: Pointing) => {
    setPointing(next);
    storePointing(next);
  }, []);
  const [sidebarWidth, setSidebarWidth] = useState(storedSidebarWidth);
  const [sidebarOpen, setSidebarOpen] = useState(storedSidebarOpen);
  /** It is open for what is chosen: a click on the diagram asks for it. */
  const [details, setDetails] = useState(false);
  /** Opened by hand: it stays, also with nothing chosen, until it is closed by hand. */
  const [kept, setKept] = useState(false);
  const opening = useRef(0);
  const sidebarShown = !linking && (kept || (sidebarOpen && details && selected !== null));
  const setSidebar = useCallback((open: boolean) => {
    setSidebarOpen(open);
    try {
      localStorage.setItem(SIDEBAR_OPEN_KEY, String(open));
    } catch {
      // Not remembered; it still applies to this page.
    }
  }, []);
  const [nodes, setNodes, onNodesChange] = useNodesState<AnyNode>([]);
  const flow = useReactFlow<AnyNode, FkEdgeType>();
  const { selectionStore } = useReactFlowStoreApi();
  const fitted = useRef(false);
  const [ready, setReady] = useState(false);
  /** A schema opened with no saved layout gets the automatic layout once. */
  const firstLayout = useRef<'pending' | 'auto' | 'done'>('pending');
  /** Lines just routed by the automatic layout, until the server's layout has them. */
  const [localRoutes, setLocalRoutes] = useState<Record<string, LayoutRoute> | null>(null);
  /** Where tables written from the diagram go, until the server's layout has them. */
  const pendingPos = useRef<Record<string, Position>>({});
  const canvas = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  const tables = useMemo(() => state?.schema.tables ?? [], [state]);

  // The foreign key that a click would make now, and the diagram with it.
  const made = useMemo(
    () =>
      state && linking?.to ? joinOf(state.schema, linking.from, linking.to, linking.single) : null,
    [state, linking],
  );
  // As text: from row to row of one table, it is often the same one.
  const plan = made?.ok ? JSON.stringify(opsOf(made)) : null;
  const trial = useMemo(
    () => (state && plan ? tablesWith(state.schema, JSON.parse(plan)) : null),
    [state, plan],
  );
  const shown = trial?.tables ?? tables;
  const painted = useRef<Map<string, number>>(new Map());
  const colors = useMemo(() => {
    painted.current = assignFkColors(shown, undefined, painted.current);
    return painted.current;
  }, [shown]);

  useEffect(() => {
    if (state) document.title = `DBdialog — ${state.schema.file}`;
  }, [state]);

  useEffect(() => {
    if (!selected) setDetails(false);
  }, [selected]);

  // Forget what points at a table that is gone.
  useEffect(() => {
    const has = (name: string) => tables.some((x) => x.name === name);
    if (selected && !has(selected)) setSelected(null);
    if (focusFk && !has(focusFk.table)) setFocusFk(null);
    if (colDraft && !has(colDraft.table)) setColDraft(null);
    if (picking && !has(picking.table)) setPicking(null);
    if (linking && !has(linking.from.table)) setLinking(null);
  }, [tables, selected, focusFk, colDraft, picking, linking]);

  const modeRef = useRef(mode);
  modeRef.current = mode;
  const changeMode = (next: Mode) => {
    setMode(next);
    storeMode(next);
    if (next !== 'view') {
      // A notation tried out while viewing was not saved.
      if (viewing) setPickedNotation(null);
      return;
    }
    setEditing(null);
    setColDraft(null);
    setPicking(null);
    setLinking(null);
    setNewTableAt(null);
    setMenu(null);
    setCard(null);
    setCommenting(false);
  };
  const toggleCommenting = useCallback(() => {
    setHover(null);
    setLinking(null);
    setEditing(null);
    setPicking(null);
    setCard(null);
    setCommenting((v) => !v && modeRef.current !== 'view');
  }, []);
  const cardOpen = card !== null;
  /** Gets the focus when it opens, not its first button: that would look chosen. */
  const help = useRef<HTMLDivElement>(null);

  const threads = useMemo(() => state?.threads ?? [], [state]);
  /** The threads the open card shows. */
  const cardThreads = useMemo(
    () => threads.filter((x) => card?.ids.includes(x.id)),
    [card, threads],
  );
  const pins = useMemo(() => pinsOf(tables, viewing ? [] : threads), [tables, threads, viewing]);
  /**
   * Boxes that others push away (see giveRoom): their own places, and where they
   * are shown. One that is elsewhere by now has been moved: that is its place.
   */
  const aside = useRef<Record<string, { from: Position; to: Position }>>({});
  const ownPlace = (name: string, shown: Position): Position => {
    const p = aside.current[name];
    return p && p.to.x === shown.x && p.to.y === shown.y ? p.from : shown;
  };
  const placesOf = (names: string[]): Places =>
    Object.fromEntries(
      names.flatMap((name) => {
        const shown = flow.getNode(name)?.position;
        if (!shown) return [];
        const { x, y } = ownPlace(name, shown);
        return [[name, { x, y, w: widthOf(name) ?? 0 }]];
      }),
    );
  const place = async (places: Places, lines?: Record<string, LayoutRoute>) => {
    clearTimeout(nudged.current.save);
    nudged.current.names = '';
    for (const name of Object.keys(places)) delete aside.current[name];
    setNodes((prev) =>
      prev.map((n) => {
        const to = places[n.id];
        return to ? { ...n, position: { x: to.x, y: to.y } } : n;
      }),
    );
    const w = Object.entries(places).map(([name, p]) => [name, p.w || null]);
    setWidths((had) => ({ ...had, ...Object.fromEntries(w) }));
    if (lines) setLocalRoutes(lines);
    const saved = await saveLayout(places, lines);
    if (saved) setState(saved);
  };
  const [history, can] = useHistory(async (step) => {
    if (step.kind === 'layout') {
      const back: Step = {
        kind: 'layout',
        places: placesOf(Object.keys(step.places)),
        ...(step.routes && { routes: routes ?? {} }),
      };
      await place(step.places, step.routes);
      return back;
    }
    const r = step.kind === 'edit' ? await undoEdit(step.id) : await talk.resolve(step.id);
    if (!r.ok) {
      const later = r.error.code === 'network' || r.error.code === 'not-utf8';
      setToast({ text: later ? errorText(r.error) : t('undo.blocked'), tone: 'error' });
      return later ? 'later' : null;
    }
    setToast(null);
    setState(r.state);
    return step.kind === 'edit' && r.state.edit !== undefined
      ? { kind: 'edit', id: r.state.edit }
      : null;
  });
  /** Something done that ⌘Z takes back, and so does the button beside `text`, if given. */
  const done = useCallback(
    (step: Step, text?: string) => {
      history.remember(step);
      if (text)
        setToast({
          text,
          tone: 'info',
          action: { label: t('common.undo'), run: () => history.undo(step) },
        });
    },
    [history],
  );

  const threadActions = useMemo<ThreadActions>(() => {
    const took = (r: OpResult) => {
      if (r.ok) setState(r.state);
      else setToast({ text: errorText(r.error), tone: 'error' });
      return r.ok;
    };
    /** Written: the card has done its work. */
    const written = (r: OpResult) => {
      if (r.ok) setCard(null);
      return took(r);
    };
    return {
      create: async (spot, text, send) => written(await talk.create(spot, text, send)),
      reply: async (id, text, send) => written(await talk.reply(id, text, send)),
      resolve: async (id) => took(await talk.resolve(id)),
      apply: async (id) => {
        const r = await history.inTurn(async () => {
          const answer = await talk.apply(id);
          if (answer.ok && answer.state.edit !== undefined)
            done({ kind: 'edit', id: answer.state.edit });
          return answer;
        });
        return took(r);
      },
      clear: async () => took(await talk.clear()),
    };
  }, [setState, done, history]);

  // What the agent says shows at once, also when it closes the thread with it:
  // on the open card, or else in a notice.
  const heard = useRef<number | null>(null);
  const onCard = useRef<number[]>([]);
  onCard.current = cardThreads.map((x) => x.id);
  useEffect(() => {
    if (!state) return;
    const last = threads
      .flatMap((x) => x.messages.filter((m) => m.by === 'agent').map((m) => ({ x, m })))
      .reduce<{ x: ViewThread; m: ThreadMessage } | null>(
        (a, b) => (a && a.m.at >= b.m.at ? a : b),
        null,
      );
    const before = heard.current;
    heard.current = Math.max(before ?? 0, last?.m.at ?? 0);
    if (before === null || !last || last.m.at <= before) return;
    if (modeRef.current === 'view' || onCard.current.includes(last.x.id)) return;
    setToast({
      text: t('talk.said', { spot: spotText(last.x.spot), text: last.m.text }),
      tone: 'info',
    });
  }, [state, threads]);

  const run = useCallback(
    async function runOps(ops: Op[], cascade?: Op[], says?: string): Promise<boolean> {
      const how = modeRef.current;
      if (how === 'view') return false;
      const r = await history.inTurn(async () => {
        const answer = how === 'suggest' ? await talk.suggest(ops) : await sendOps(ops);
        if (!answer.ok) return answer;
        if (how === 'suggest') {
          const id = answer.state.threads.at(-1)?.id;
          if (id !== undefined) done({ kind: 'suggestion', id }, t('suggest.made'));
        } else if (answer.state.edit !== undefined) {
          const deletes = ops.some((op) => op.op.endsWith('.delete'));
          done(
            { kind: 'edit', id: answer.state.edit },
            says ?? (deletes ? t('undo.deleted') : undefined),
          );
        }
        return answer;
      });
      if (r.ok) {
        setState(r.state);
        if (how === 'suggest') setSuggested((n) => n + 1);
        return true;
      }
      if (
        cascades(r.error) &&
        cascade &&
        (await confirmDialog({
          title: t('cascade.title'),
          content: t('cascade.confirm', { message: r.error.message }),
          confirmButtonContent: t('cascade.ok'),
          confirmButtonType: 'danger',
        }))
      ) {
        return runOps(cascade);
      }
      setToast({ text: errorText(r.error), tone: 'error' });
      return false;
    },
    [setState, confirmDialog, done, history],
  );

  const widthOf = useCallback(
    (name: string): number | null =>
      name in widths ? (widths[name] ?? null) : (state?.layout.tables[name]?.w ?? null),
    [widths, state],
  );

  // The foreign key being pointed at: one being made, then a hovered line, then the chosen one.
  const pointed = trial ?? (hover?.kind === 'fk' ? hover : focusFk);

  // The selection, for the agent the user talks to (dbdialog hook): a table, a
  // column of it, or one of its foreign keys.
  const selectedFk = focusFk && focusFk.table === selected ? focusFk.fkId : null;
  const sentSelection = useRef(false);
  useEffect(() => {
    // A page just opened has nothing selected: it leaves another page's selection alone.
    if (!sentSelection.current && !selected) return;
    sentSelection.current = true;
    saveSelection(
      selected ? { table: selected, column: selectedFk ? null : chosen, fkId: selectedFk } : null,
    );
  }, [selected, chosen, selectedFk]);

  const serverRoutes = state?.layout.routes;
  useEffect(() => {
    if (serverRoutes) setLocalRoutes(null);
  }, [serverRoutes]);
  const routes = localRoutes ?? serverRoutes ?? null;

  // IE or IDEF1X, kept in the layout file; a switch shows at once, before the server answers.
  const [pickedNotation, setPickedNotation] = useState<Notation | null>(null);
  const serverNotation = state?.layout.notation ?? 'ie';
  useEffect(() => {
    if (pickedNotation === serverNotation) setPickedNotation(null);
  }, [pickedNotation, serverNotation]);
  const notation = pickedNotation ?? serverNotation;
  const changeNotation = useCallback(
    async (n: Notation) => {
      setPickedNotation(n);
      if (modeRef.current === 'view') return; // Only on this page: viewing writes nothing.
      const saved = await saveNotation(n);
      if (saved) setState(saved);
    },
    [setState],
  );

  // The chosen column's values, followed through foreign keys across tables.
  const linkFrom = linking?.from ?? null;
  const flowOf = useMemo(
    () => (selected && chosen && !linkFrom ? valueFlow(tables, selected, chosen) : null),
    [tables, selected, chosen, linkFrom],
  );
  const flowTables = useMemo(() => new Set(flowOf?.columns.map((c) => c.table)), [flowOf]);

  // While a foreign key is being made: the columns it can end at.
  const ends = useMemo(
    () => (linkFrom && state ? possibleEnds(state.schema, linkFrom) : null),
    [linkFrom, state],
  );

  // While the columns of a key are picked: those that can be in it.
  const keyable = useMemo(() => {
    const x = picking && tables.find((y) => y.name === picking.table);
    if (!x) return null;
    const key = (column: string): Op => ({
      op: 'key.add',
      table: x.name,
      kind: picking.kind,
      columns: [column],
    });
    const can = x.columns.map((c) => c.name).filter((c) => !problemOf(x.sql, [key(c)]));
    return new Map([[x.name, new Set(can)]]);
  }, [picking, tables]);

  // While the pointer is over a table or a line, everything unrelated to it fades.
  // A chosen column's flow is not undone by pointing at a table (the pointer is
  // usually still on the box just clicked); pointing at a line still is.
  const spot = useMemo(() => {
    if (!hover || hover.kind === 'key' || linkFrom) return null;
    if (flowOf && hover.kind === 'table') return null;
    const names = new Set<string>();
    const fks = new Set<string>();
    for (const x of tables) {
      for (const fk of x.foreignKeys) {
        const on =
          hover.kind === 'table'
            ? x.name === hover.name || fk.refTable === hover.name
            : x.name === hover.table && fk.id === hover.fkId;
        if (!on) continue;
        fks.add(fkKey(x.name, fk.id));
        names.add(x.name);
        names.add(fk.refTable);
      }
    }
    if (hover.kind === 'table') names.add(hover.name);
    return { names, fks };
  }, [hover, linkFrom, tables, flowOf]);

  // Turn the server state into boxes, keeping the positions the boxes already have.
  useEffect(() => {
    if (!state) return;
    const problems: Record<string, number> = {};
    for (const d of state.schema.diagnostics) {
      if (d.table && d.severity !== 'info') problems[d.table] = (problems[d.table] ?? 0) + 1;
    }
    const fkColorsOf = (name: string): Record<string, number[]> => {
      const out: Record<string, number[]> = {};
      const x = shown.find((u) => u.name === name);
      for (const fk of x?.foreignKeys ?? []) {
        const color = colors.get(fkKey(name, fk.id));
        if (color === undefined) continue;
        for (const c of fk.columns) out[lower(c)] = [...(out[lower(c)] ?? []), color];
      }
      return out;
    };
    const highlight = (name: string): Record<string, string> => {
      const out: Record<string, string> = {};
      if (hover?.kind === 'key') {
        if (hover.table === name) {
          const bg = KEY_HIGHLIGHT[hover.key.kind] ?? 'var(--bgColor-neutral-muted)';
          for (const c of hover.key.columns) out[lower(c)] = bg;
        }
        return out;
      }
      if (flowOf) {
        for (const c of flowOf.columns)
          if (c.table === name) out[lower(c.column)] = 'var(--bgColor-accent-muted)';
      }
      if (!pointed) return out;
      const owner = shown.find((x) => x.name === pointed.table);
      const fk = owner?.foreignKeys.find((f) => f.id === pointed.fkId);
      if (!fk) return out;
      const color = colors.get(fkKey(pointed.table, fk.id));
      const bg = color === undefined ? 'var(--bgColor-danger-muted)' : fkMuted(color);
      if (name === pointed.table) for (const c of fk.columns) out[lower(c)] = bg;
      if (name === fk.refTable) for (const c of fk.refColumns) out[lower(c)] = bg;
      return out;
    };
    const reach = (name: string): Set<string> | null => {
      if (!ends || !linkFrom) return keyable?.get(name) ?? null;
      const can = new Set(ends.get(name));
      if (name === linkFrom.table && linkFrom.column) can.add(linkFrom.column);
      if (name === trial?.table) for (const c of trial.columns) can.add(c);
      return can;
    };
    setNodes((prev) => {
      const prevById = new Map(prev.map((n) => [n.id, n]));
      const boxes = prev.filter((n) => n.id !== NEW_TABLE);
      const known: Record<string, Position> = Object.fromEntries(
        boxes.map((n) => [n.id, n.position]),
      );
      const gone = boxes.filter((n) => !tables.some((x) => x.name === n.id));
      const added = tables.filter((x) => !prevById.has(x.name));
      // A table renamed in the file keeps its place.
      if (gone.length === 1 && added.length === 1 && boxes.length > 0) {
        const { id, position } = gone[0] as AnyNode;
        known[(added[0] as ViewTable).name] = aside.current[id]?.from ?? position;
      }
      let placed: Record<string, Position> = {};
      for (const x of tables) {
        const p = known[x.name] ?? pendingPos.current[x.name] ?? state.layout.tables[x.name];
        if (p) placed[x.name] = { x: p.x, y: p.y };
      }
      if (Object.keys(placed).length === 0) {
        placed = autoLayout(tables, showComments);
        if (firstLayout.current === 'pending' && tables.length > 0) firstLayout.current = 'auto';
      } else if (Object.keys(placed).length < tables.length)
        placed = placeNew(tables, placed, showComments);
      const out: AnyNode[] = shown.map(
        (x) =>
          ({
            ...(prevById.get(x.name) ?? {}),
            id: x.name,
            type: 'table',
            position: {
              x: toStep(placed[x.name]?.x ?? 0),
              y: toStep(placed[x.name]?.y ?? 0),
            },
            data: {
              table: x,
              notation,
              fkColors: fkColorsOf(x.name),
              highlight: highlight(x.name),
              // The table being worked on never fades; a hover spot comes before the flow.
              dim:
                x.name !== selected &&
                (spot ? !spot.names.has(x.name) : flowOf ? !flowTables.has(x.name) : false),
              problems: problems[x.name] ?? 0,
              pins: pins.boxes[x.name] ?? {},
              showComments,
              lang,
              width: widthOf(x.name),
              editing:
                editing?.table === x.name ? { field: editing.field, column: editing.column } : null,
              draft: colDraft?.table === x.name ? { after: colDraft.after } : null,
              reach: reach(x.name),
              picking:
                picking?.table === x.name ? { kind: picking.kind, columns: picking.columns } : null,
              alone: selected === x.name,
              chosen: selected === x.name ? chosen : null,
            },
            selected: framing.current
              ? (prevById.get(x.name)?.selected ?? false)
              : selected
                ? x.name === selected
                : group.includes(x.name),
          }) as TableNodeType,
      );
      if (newTableAt) {
        const p = prevById.get(NEW_TABLE);
        out.push({
          ...(p ?? {}),
          id: NEW_TABLE,
          type: 'newTable',
          position: p?.position ?? { x: toStep(newTableAt.x), y: toStep(newTableAt.y) },
          data: { lang },
          selected: false,
        } as NewTableNodeType);
      }
      return out;
    });
  }, [
    state,
    tables,
    shown,
    trial,
    colors,
    selected,
    group,
    linkFrom,
    ends,
    keyable,
    chosen,
    pointed,
    hover,
    spot,
    flowOf,
    flowTables,
    showComments,
    lang,
    notation,
    widthOf,
    editing,
    colDraft,
    picking,
    newTableAt,
    pins,
    setNodes,
  ]);

  // A table that was suggested here and is in the file now: its place is saved with it.
  useEffect(() => {
    if (!state) return;
    const placed = Object.entries(pendingPos.current).filter(
      ([name]) => tables.some((x) => x.name === name) && !state.layout.tables[name],
    );
    if (placed.length > 0) saveLayout(Object.fromEntries(placed));
  }, [state, tables]);

  const layoutInputs = useRef({ tables, showComments });
  layoutInputs.current = { tables, showComments };
  /** The automatic layout (ELK): moves every box and routes the lines around them. */
  const layoutNow = useCallback(async () => {
    const { tables: all, showComments: comments } = layoutInputs.current;
    if (all.length === 0) return;
    try {
      const { positions, routes: next } = await elkLayout(all, (x) => measure(x, comments));
      aside.current = {};
      setNodes((prev) => prev.map((n) => ({ ...n, position: positions[n.id] ?? n.position })));
      setLocalRoutes(next);
      const saved = await saveLayout(positions, next);
      if (saved) setState(saved);
    } catch {
      // ELK could not run: the simple layered layout still puts every box somewhere sensible.
      const auto = autoLayout(all, comments);
      aside.current = {};
      setNodes((prev) =>
        prev.map((n) => ({
          ...n,
          position: {
            x: toStep(auto[n.id]?.x ?? n.position.x),
            y: toStep(auto[n.id]?.y ?? n.position.y),
          },
        })),
      );
      saveLayout(auto);
    }
  }, [setNodes, setState]);

  useEffect(() => {
    if (fitted.current || nodes.length === 0) return;
    fitted.current = true;
    const showAll = () =>
      setTimeout(async () => {
        flushSync(() => latestGiveRoom.current()); // Boxes pushed aside have to be in view too.
        await flow.fitView({ padding: around(canvas.current) });
        setReady(true); // Not before: until then, everything is still about to move.
      }, 60);
    // Opened with no saved layout: lay it out properly once the boxes are measured.
    if (firstLayout.current === 'auto') setTimeout(() => layoutNow().finally(showAll), 80);
    else showAll();
    firstLayout.current = 'done';
  }, [nodes.length, flow, layoutNow]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), toast.action ? 10000 : 7000);
    return () => clearTimeout(id);
  }, [toast]);

  /** What a screen reader says of a box and a line. */
  const ariaLabels = useMemo(
    () =>
      lang && {
        'node.a11yDescription.default': t('controls.box'),
        'node.a11yDescription.keyboardDisabled': t('controls.box'),
        'edge.a11yDescription.default': t('controls.line'),
      },
    [lang],
  );

  // Scrolling as a touchpad does it, for the first time: the other way is one press away.
  const offered = useRef(storedPointing() !== null);
  useWheelZoom(pointing, () => {
    if (offered.current) return;
    offered.current = true;
    storePointing(pointing);
    setToast({
      text: t('pointing.zooms'),
      tone: 'info',
      action: { label: t('pointing.use'), run: () => changePointing('touchpad') },
    });
  });

  // Where each box is and how big the browser drew it: lines leave from the facing side.
  const boxes = useMemo(() => {
    const out: Record<string, Box> = {};
    for (const n of nodes) {
      if (n.type !== 'table') continue;
      const guess = nodeSize(n.data.table, showComments);
      out[n.id] = {
        x: n.position.x,
        y: n.position.y,
        width: n.measured?.width ?? guess.width,
        height: n.measured?.height ?? guess.height,
      };
    }
    return out;
  }, [nodes, showComments]);
  const emphasis = useMemo<Emphasis>(
    () => ({
      active: new Set(pointed ? [fkKey(pointed.table, pointed.fkId)] : []),
      raised: new Set([trial ?? focusFk].flatMap((fk) => (fk ? [fkKey(fk.table, fk.fkId)] : []))),
      spot: spot?.fks ?? null,
      near: selected,
      flow: flowOf?.edges ?? null,
    }),
    [pointed, trial, focusFk, spot, selected, flowOf],
  );
  // Rebuilt on a language change too: the label of an ignored REFERENCES is translated.
  const edges = useMemo(
    () => (lang ? buildEdges(shown, boxes, colors, emphasis, routes, notation, pins.lines) : []),
    [shown, boxes, colors, emphasis, routes, notation, pins, lang],
  );

  // What the open card is about shows on the page.
  const cardThings = useMemo(
    () => (cardThreads.length ? cardThreads.flatMap((x) => x.spot.things) : card?.spot.things),
    [card, cardThreads],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the elements are other ones when the boxes or the sidebar change
  useEffect(() => {
    if (!cardThings) return;
    mark(elementsOf(cardThings));
    markQuotes(cardThings);
    return () => {
      mark([]);
      markQuotes([]);
    };
  }, [cardThings, nodes, selected]);

  // The boxes call back through one stable object; it reads the latest state from here.
  const latest = useRef({
    schema: state?.schema ?? NO_SCHEMA,
    tables,
    pins,
    showComments,
    picking,
    run,
    flow,
    newTableAt,
    mode,
    cardOpen,
    placesOf,
    keyable,
  });
  latest.current = {
    schema: state?.schema ?? NO_SCHEMA,
    tables,
    pins,
    showComments,
    picking,
    run,
    flow,
    newTableAt,
    mode,
    cardOpen,
    placesOf,
    keyable,
  };

  const actions = useMemo<DiagramActions>(() => {
    const now = () => latest.current;
    const toFullSize = (table: string) => {
      const f = now().flow;
      if (f.getZoom() < 0.9)
        // The diagram may just have got the room of the sidebar.
        setTimeout(
          () => f.fitView({ nodes: [{ id: table }], minZoom: 1, maxZoom: 1, duration: 200 }),
          60,
        );
    };
    /** Something is edited on the diagram: the sidebar does not open, and goes if it is in the way. */
    const makeRoom = () => {
      clearTimeout(opening.current);
      if ((canvas.current?.clientWidth ?? 0) < TIGHT) setDetails(false);
    };
    /** The editable cells of a box in Tab order: left to right, top to bottom. */
    const cellsOf = (tbl: ViewTable): [EditField, string | null][] => {
      const order: EditField[] = now().showComments
        ? ['name', 'comment', 'type']
        : ['name', 'type'];
      return [
        ['table-name', null],
        ['table-comment', null],
        ...tbl.columns.flatMap((c) => order.map((f) => [f, c.name] as [EditField, string])),
      ];
    };
    return {
      edit(table, field, column = null) {
        if (now().mode === 'view') return;
        makeRoom();
        toFullSize(table);
        setSelected(table);
        setEditing({ table, field, column });
      },
      finishEdit(table, field, column, value, move) {
        const { tables: all, run: send } = now();
        const tbl = all.find((x) => x.name === table);
        if (!tbl) {
          setEditing(null);
          return;
        }
        const c = column ? tbl.columns.find((x) => x.name === column) : undefined;
        let nextTable = table;
        let renamed: string | null = null;
        if (value !== null) {
          const v = field === 'comment' || field === 'table-comment' ? value : value.trim();
          if (field === 'table-name' && v && v !== tbl.name) {
            // A suggested name is not there yet.
            const written = now().mode === 'edit';
            if (written) nextTable = v;
            send([{ op: 'table.rename', table, to: v }]).then(
              (ok) => ok && written && setSelected(v),
            );
          } else if (field === 'table-comment' && v !== (tbl.comment ?? '')) {
            send([
              {
                op: 'table.setComment',
                table,
                comment: v === '' ? null : v,
                expect: tbl.comment,
              },
            ]);
          } else if (c && field === 'name' && v && v !== c.name) {
            if (now().mode === 'edit') renamed = v;
            send([
              {
                op: 'column.update',
                table,
                column: c.name,
                set: { name: v },
                expect: { name: c.name },
              },
            ]).then(
              // Still the chosen one, under its new name.
              (ok) => ok && renamed && setChosen((was) => (was === c.name ? renamed : was)),
            );
          } else if (c && field === 'type' && v && v !== c.type) {
            const typed = (of: LineEnd): Op => ({
              op: 'column.update',
              ...of,
              set: { type: v },
            });
            const op = typed({ table, column: c.name });
            // Joined by foreign keys, columns have one type: they change together.
            const joined = valueFlow(all, table, c.name)?.columns ?? [];
            const source = sourceAround(now().schema, [table, ...joined.map((x) => x.table)]);
            const alone = joined.length ? problemOf(source, [op]) : null;
            if (alone?.code === 'fk-type-mismatch')
              send(joined.map(typed), undefined, t('type.joined', { n: joined.length }));
            else send([op]);
          } else if (c && field === 'comment' && v !== (c.comment ?? '')) {
            send([
              {
                op: 'column.update',
                table,
                column: c.name,
                set: { comment: v === '' ? null : v },
                expect: { comment: c.comment },
              },
            ]);
          }
        }
        if (value === null || move === 0) {
          setEditing(null);
          return;
        }
        const cells = cellsOf(tbl);
        const next = cells[cells.findIndex(([f, col]) => f === field && col === column) + move];
        if (!next) {
          setEditing(null);
          return;
        }
        // Tab after renaming a column goes on in the same row, under its new name.
        const nextColumn = renamed && next[1] === column ? renamed : next[1];
        setEditing({ table: nextTable, field: next[0], column: nextColumn });
      },
      openMenu(anchor, table, column) {
        if (now().mode === 'view') return;
        clearTimeout(opening.current);
        menuAnchor.current = anchor;
        setMenu({ id: Date.now(), target: { kind: 'box', table, column } });
      },
      link(table, column) {
        if (now().mode === 'view' || now().picking) return;
        clearTimeout(opening.current);
        setDetails(false); // The other end may be under it.
        setSelected(table);
        setChosen(column);
        setGroup([]);
        setFocusFk(null);
        setHover(null);
        setToast(null);
        setLinking({ from: { table, column }, to: null, single: false });
      },
      talk(anchor, thing, compose) {
        setToast(null); // It would cover the card.
        const ids = compose ? [] : threadsAt(thing, now().tables, now().pins);
        const at = anchor.getBoundingClientRect();
        setCard({ at, from: anchor, spot: on(thing), ids, compose });
      },
      openPin(anchor, { ids, spot }) {
        setToast(null);
        setCard({ at: anchor.getBoundingClientRect(), from: anchor, spot, ids, compose: false });
      },
      pointAt(pin) {
        if (!now().cardOpen) mark(pin ? elementsOf(pin.things) : []);
      },
      openColumnDraft(table, after) {
        makeRoom();
        toFullSize(table);
        setSelected(table);
        setColDraft({ table, after });
      },
      async addColumn(table, after, v) {
        const column: ColumnSpec = {
          name: v.name.trim(),
          type: v.type.trim(),
          nullable: v.nullable,
          comment: v.comment.trim() === '' ? null : v.comment,
        };
        const written = now().mode === 'edit';
        const ok = await now().run([{ op: 'column.add', table, column, after }]);
        // Inserting below a column: the next one goes below the one just written.
        if (ok && written && after !== null) setColDraft({ table, after: column.name });
        return ok;
      },
      closeColumnDraft() {
        setColDraft(null);
      },
      startPick(table, kind) {
        makeRoom();
        setSelected(table);
        setPicking({ table, kind, columns: [] });
      },
      togglePick(table, column) {
        if (!now().keyable?.get(table)?.has(column)) return;
        setPicking((p) =>
          p && p.table === table
            ? {
                ...p,
                columns: p.columns.includes(column)
                  ? p.columns.filter((x) => x !== column)
                  : [...p.columns, column],
              }
            : p,
        );
      },
      finishPick(create) {
        const p = now().picking;
        setPicking(null);
        if (create && p && p.columns.length > 0)
          now().run([
            { op: 'key.add', table: p.table, kind: p.kind, columns: p.columns, name: null },
          ]);
      },
      hoverKey(table, key) {
        setHover(key ? { kind: 'key', table, key } : null);
      },
      deleteKey(table, key) {
        now().run([{ op: 'key.delete', table, target: { id: key.id, text: key.text } }]);
      },
      setWidth(table, width) {
        done({ kind: 'layout', places: now().placesOf([table]) });
        setWidths((w) => ({ ...w, [table]: width }));
        const at = now().placesOf([table])[table];
        if (at) saveLayout({ [table]: { ...at, w: width ?? 0 } });
      },
      async createTable(name, comment, columns) {
        const pk = columns.filter((c) => c.primaryKey).map((c) => c.name.trim());
        const key = columns.find((c) => c.primaryKey);
        // One integer primary key: a surrogate key, numbered by MySQL.
        const auto = pk.length === 1 && key !== undefined && INTEGER.test(key.type.trim());
        const specs: ColumnSpec[] = columns.map((c) => ({
          name: c.name.trim(),
          type: c.type.trim(),
          nullable: c.primaryKey ? false : c.nullable,
          autoIncrement: auto && c.primaryKey,
          comment: c.comment.trim() === '' ? null : c.comment,
        }));
        const at = now().flow.getNode(NEW_TABLE)?.position ?? now().newTableAt ?? { x: 0, y: 0 };
        const written = now().mode === 'edit';
        // Before it is written: the table is drawn as soon as it is in the file. Also
        // for a suggested table, which appears there once it is applied (see below).
        pendingPos.current[name] = at;
        const ok = await now().run([
          {
            op: 'table.add',
            name,
            comment: comment.trim() === '' ? null : comment,
            columns: specs,
            primaryKey: pk,
          },
        ]);
        if (!ok) delete pendingPos.current[name];
        else {
          setNewTableAt(null);
          if (written) {
            saveLayout({ [name]: { x: at.x, y: at.y } });
            setSelected(name);
          }
        }
        return ok;
      },
      cancelNewTable() {
        setNewTableAt(null);
      },
      zoom() {
        return now().flow.getZoom();
      },
    };
  }, [done]);

  /** Writes the foreign key that two things joined on the diagram stand for. */
  const connect = useCallback(
    async (from: JoinEnd, to: JoinEnd, single: boolean) => {
      const { schema, mode: how, run: send } = latest.current;
      const r = joinOf(schema, from, to, single);
      if (!r.ok) {
        if (r.problem) setToast({ text: why(r.problem), tone: 'error' });
        else if (r.exists) setToast({ text: t('fk.exists'), tone: 'info' });
        return;
      }
      const ops = opsOf(r);
      if (how !== 'edit') {
        send(ops);
        return;
      }
      const fk = fkText(r.table, r.fk);
      const res = await history.inTurn(async () => {
        const answer = await sendOps(ops);
        if (answer.ok && answer.state.edit !== undefined)
          done({ kind: 'edit', id: answer.state.edit }, t('fk.created', { fk }));
        return answer;
      });
      if (!res.ok) {
        setToast({ text: errorText(res.error), tone: 'error' });
        return;
      }
      setState(res.state);
      const [before, after] = [schema, res.state.schema].map((s) =>
        s.tables.find((x) => x.name === r.table),
      );
      const added = before && after && addedTo(before, after);
      setSelected(r.table);
      setChosen(null);
      setFocusFk(added ? { table: r.table, fkId: added.id } : null);
    },
    [setState, done, history],
  );
  /** A click while a foreign key is made; null: on nothing it can end at. */
  const endLink = async (to: JoinEnd | null, single: boolean) => {
    if (!linking || !state) return;
    if (to) {
      const r = joinOf(state.schema, linking.from, to, single);
      // The label has said why not; another column can be clicked.
      if (!r.ok && r.problem) return;
      // The diagram goes on showing it while it is written.
      setLinking({ ...linking, to, single, clicked: true });
      await connect(linking.from, to, single);
    }
    setLinking((now) => (to && !now?.clicked ? now : null)); // Not one begun meanwhile.
  };

  /** What is chosen has its details in the sidebar, which opens for it in a moment. */
  const openSoon = useCallback(() => {
    clearTimeout(opening.current);
    opening.current = window.setTimeout(() => setDetails(true), DOUBLE_CLICK);
  }, []);
  const select = useCallback(
    (name: string | null, column: string | null = null) => {
      setSelected(name);
      setChosen(column);
      setGroup([]);
      setFocusFk(null);
      if (name) openSoon();
      else clearTimeout(opening.current);
    },
    [openSoon],
  );
  const onNodeClick: NodeMouseHandler<AnyNode> = useCallback(
    (e, node) => {
      if (node.type !== 'table') return;
      const col = (e.target as HTMLElement).closest('.trow')?.getAttribute('data-column') ?? null;
      const p = latest.current.picking;
      if (p && p.table === node.id) {
        if (col) actions.togglePick(node.id, col);
        return;
      }
      select(node.id, col);
      // A button of the box does its own thing: the details were not asked for.
      if ((e.target as HTMLElement).closest('button, input')) clearTimeout(opening.current);
    },
    [actions, select],
  );
  const chooseLine = useCallback(
    (table: string, fkId: string) => {
      setSelected(table);
      setChosen(null);
      setGroup([]);
      setFocusFk({ table, fkId });
      openSoon();
    },
    [openSoon],
  );
  const onEdgeClick: EdgeMouseHandler<FkEdgeType> = useCallback(
    (_e, edge) => {
      if (edge.data) chooseLine(edge.data.table, edge.data.fk.id);
    },
    [chooseLine],
  );
  /**
   * Selects what the frame is over at its first move. React Flow clears the
   * selection then, but leaves out a box that was selected before, or that was
   * all the last frame had.
   */
  const selectFramed = () => {
    const frame = selectionStore.getState().userSelectionRect;
    if (!frame) return;
    const { x, y, zoom } = flow.getViewport();
    const under = flow.getIntersectingNodes({
      x: (frame.x - x) / zoom,
      y: (frame.y - y) / zoom,
      width: frame.width / zoom,
      height: frame.height / zoom,
    });
    const names = new Set(under.map((n) => n.id));
    setNodes((prev) => prev.map((n) => ({ ...n, selected: names.has(n.id) })));
  };
  const dragged = useRef<Places>({});
  /** While boxes are moved: where they go if they are let go now. */
  const [landing, setLanding] = useState<Landed[] | null>(null);
  // React Flow does not say that a move is over when the box is deleted in the file meanwhile.
  useEffect(() => {
    setLanding((was) => (was?.every((b) => tables.some((x) => x.name === b.name)) ? was : null));
  }, [tables]);
  const onDragStart = (moving: AnyNode[]) => {
    dragged.current = placesOf(moving.filter((n) => n.type === 'table').map((n) => n.id));
    setLanding(landingOf(moving));
  };
  /** Every box on the page, as it is when not selected. */
  const restingBoxes = () => {
    const drawn = canvas.current?.querySelectorAll<HTMLElement>('.react-flow__node-table') ?? [];
    return [...drawn].flatMap((el) => {
      const name = el.dataset.id ?? '';
      const at = flow.getNode(name)?.position;
      const box = el.querySelector<HTMLElement>('.tnode');
      return at && box ? [{ name, x: at.x, y: at.y, ...restingSize(box) }] : [];
    });
  };
  /** The named boxes, and the others. */
  const parted = (names: string[]) => {
    const all = restingBoxes();
    return [
      all.filter((b) => names.includes(b.name)),
      all.filter((b) => !names.includes(b.name)),
    ] as const;
  };

  // A box that grew pushes the others away: a column was added, or the box or
  // its text got wider. This is only how they are shown: their own places stay
  // in the file, and they go back there when there is room again.
  // Not while something is typed or tried out in a box.
  const settled =
    ready &&
    !editing &&
    !colDraft &&
    !picking &&
    !linking &&
    nodes.every((n) => !n.dragging && n.measured?.width !== undefined);
  const outlines = settled ? JSON.stringify(boxes) : null;
  const giveRoom = () => {
    const all = restingBoxes();
    const own = all.map((b) => ({ ...b, ...ownPlace(b.name, { x: b.x, y: b.y }) }));
    // From the top left on: always the same way, also when the page is opened again.
    // Boxes grow to the right and down, so nearly always the one that grew stays.
    const moved = makeRoom([...own].sort((a, b) => a.x + a.y - b.x - b.y));
    const places = new Map([...own, ...moved].map((b) => [b.name, { x: b.x, y: b.y }]));
    aside.current = Object.fromEntries(
      moved.map(({ name, x, y }) => {
        const { x: fromX, y: fromY } = own.find((b) => b.name === name) as Box;
        return [name, { from: { x: fromX, y: fromY }, to: { x, y } }];
      }),
    );
    if (all.every((b) => places.get(b.name)?.x === b.x && places.get(b.name)?.y === b.y)) return;
    setNodes((prev) => prev.map((n) => ({ ...n, position: places.get(n.id) ?? n.position })));
  };
  const latestGiveRoom = useRef(giveRoom);
  latestGiveRoom.current = giveRoom;
  useEffect(() => {
    if (!outlines) return;
    // The boxes are drawn a moment after the state they show, such as a field that is gone.
    const id = setTimeout(() => latestGiveRoom.current(), 60);
    return () => clearTimeout(id);
  }, [outlines]);
  /**
   * Who moves boxes arranges them among the others as they are shown: those stay
   * there. Returns where they were before, to take that back too.
   */
  const keepAside = (moving: string[]): Places => {
    const others = Object.entries(aside.current).filter(([name]) => !moving.includes(name));
    const were = placesOf(others.map(([name]) => name));
    aside.current = {};
    if (others.length > 0) saveLayout(Object.fromEntries(others.map(([name, p]) => [name, p.to])));
    return were;
  };

  const isElsewhere = ({ id, position }: AnyNode) => {
    const from = dragged.current[id];
    return from !== undefined && (from.x !== position.x || from.y !== position.y);
  };
  /** Boxes let go on others go to the nearest free place; those not moved yet stay. */
  const landingOf = (moving: AnyNode[]): Landed[] => {
    const at = new Map(moving.map((n) => [n.id, n.position]));
    const [now, others] = parted([...at.keys()]);
    const boxes = now.map((b) => ({ ...b, ...at.get(b.name) }));
    const by = moving.some(isElsewhere) ? shiftToFree(boxes, others) : { x: 0, y: 0 };
    return boxes.map((b) => ({ ...b, x: b.x + by.x, y: b.y + by.y }));
  };
  const onDragStop = (moved: AnyNode[]) => {
    setLanding(null);
    const places = dragged.current;
    const moving = moved.filter(isElsewhere);
    if (moving.length === 0) return;
    const to = Object.fromEntries(landingOf(moving).map(({ name, x, y }) => [name, { x, y }]));
    const were = keepAside(moving.map((n) => n.id));
    setNodes((prev) => prev.map((n) => ({ ...n, position: to[n.id] ?? n.position })));
    saveLayout(to);
    // Back where they were: nothing to undo.
    if (moving.some((n) => to[n.id]?.x !== places[n.id]?.x || to[n.id]?.y !== places[n.id]?.y))
      done({ kind: 'layout', places: { ...were, ...places } });
  };

  const selectedTable = tables.find((x) => x.name === selected) ?? null;

  const nudged = useRef({ names: '', at: 0, save: 0 });
  /** Moves boxes by steps of the grid. Steps close together are taken back at once. */
  const nudge = (names: string[], dx: number, dy: number) => {
    const move = (p: Position) => ({ x: p.x + dx * STEP, y: p.y + dy * STEP });
    const [now, others] = parted(names);
    if (runsInto(now, { x: dx * STEP, y: dy * STEP }, others)) return;
    const from = placesOf(names);
    const were = keepAside(names);
    const last = nudged.current;
    const key = names.join('\0');
    if (last.names !== key || Date.now() - last.at > 1000)
      done({ kind: 'layout', places: { ...were, ...from } });
    setNodes((prev) =>
      prev.map((n) => (names.includes(n.id) ? { ...n, position: move(n.position) } : n)),
    );
    clearTimeout(last.save);
    const save = window.setTimeout(() => saveLayout(placesOf(names)), 300);
    nudged.current = { names: key, at: Date.now(), save };
  };

  /** Moves the diagram until a chosen row or box is on the screen. */
  const reveal = (
    name: string,
    moved?: (from: Viewport, to: Viewport, there: Promise<unknown>) => void,
  ) =>
    requestAnimationFrame(() => {
      const area = canvas.current;
      const box = area?.querySelector(`.react-flow__node[data-id="${CSS.escape(name)}"]`);
      if (!area || !box) return;
      const a = area.getBoundingClientRect();
      const r = (box.querySelector('.trow.is-chosen') ?? box).getBoundingClientRect();
      const by = (from: number, to: number, min: number, max: number) =>
        from < min || to - from > max - min ? min - from : Math.min(0, max - to);
      const dx = by(r.left, r.right, a.left + 24, a.right - 24);
      const dy = by(r.top, r.bottom, a.top + 24, a.bottom - 80);
      const from = flow.getViewport();
      const to = { ...from, x: from.x + dx, y: from.y + dy };
      if (!dx && !dy) return;
      const there = flow.setViewport(to, { duration: 150 });
      moved?.(from, to, there);
    });

  // The sidebar opened over what was chosen: the diagram moves to show it, and
  // back when the sidebar closes, unless it was moved in the meantime.
  // `moving`: it is still on its way, and not yet at `to`.
  const pushed = useRef<{ from: Viewport; to: Viewport; moving: boolean } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when it opens or closes
  useEffect(() => {
    if (sidebarShown) {
      if (selected)
        reveal(selected, (from, to, there) => {
          const push = { from, to, moving: true };
          const arrived = () => {
            push.moving = false;
          };
          pushed.current = push;
          there.then(arrived);
          setTimeout(arrived, 1000); // Another move may cut it short: then it never arrives.
        });
      return;
    }
    const was = pushed.current;
    pushed.current = null;
    const { x, y, zoom } = flow.getViewport();
    if (!was) return;
    const stayed = zoom === was.to.zoom && Math.hypot(x - was.to.x, y - was.to.y) < 1;
    if (was.moving || stayed) flow.setViewport(was.from, { duration: 150 });
  }, [sidebarShown]);

  /** The arrow keys: through the rows of a box, and from box to box. */
  const step = (side: Side): boolean => {
    if (!selectedTable) {
      if (group.length) return false;
      const { x, y, zoom } = flow.getViewport();
      const [dx, dy] = TOWARDS[side];
      flow.setViewport({ x: x - dx * 80, y: y - dy * 80, zoom });
      return true;
    }
    const { key, rest } = boxRows(selectedTable);
    // Rows that do not show (TableNode.tsx) are not stepped through.
    const rows = flow.getZoom() < SMALL ? [] : [...key, ...rest].map((c) => c.name);
    const at = rows.indexOf(chosen ?? '');
    const row = side === 'down' ? rows[at + 1] : side === 'up' && at > 0 ? rows[at - 1] : null;
    const here = selectedTable.name;
    const name = row || (side === 'up' && at === 0) ? here : boxBeside(boxes, here, side);
    if (!name) return true;
    select(name, row ?? null);
    reveal(name);
    return true;
  };

  const deleteChosen = () => {
    if (focusFk) {
      const fk = tables
        .find((x) => x.name === focusFk.table)
        ?.foreignKeys.find((f) => f.id === focusFk.fkId);
      if (!fk) return;
      select(focusFk.table);
      run([{ op: 'fk.delete', table: focusFk.table, target: { id: fk.id, text: fk.text } }]);
    } else if (selectedTable && chosen) {
      const { key, rest } = boxRows(selectedTable);
      const rows = [...key, ...rest].map((c) => c.name);
      const at = rows.indexOf(chosen);
      const op: Op = { op: 'column.delete', table: selectedTable.name, column: chosen };
      run([op], [{ ...op, cascade: true }]).then((ok) => {
        // The next row, never the table itself: the key may be pressed again.
        if (ok && mode === 'edit') setChosen(rows[at + 1] ?? rows[at - 1] ?? null);
      });
    } else {
      const ops = (selected ? [selected] : group).map(
        (table): Op => ({ op: 'table.delete', table }),
      );
      if (ops.length)
        run(
          ops,
          ops.map((op) => ({ ...op, cascade: true }) as Op),
        );
    }
  };

  useKeys((action, focused) => {
    const busy = helpOpen || menu !== null || cardOpen || picking !== null;
    switch (action) {
      case 'undo':
      case 'redo':
        if (viewing) return false;
        history[action]();
        return true;
      case 'zoomIn':
      case 'zoomOut':
        flow[action]({ duration: 150 });
        return true;
      case 'zoomReset':
        flow.zoomTo(1, { duration: 150 });
        return true;
      case 'fit':
        showAll();
        return true;
      case 'help':
        setHelpOpen((v) => !v);
        return true;
      case 'comment':
        if (viewing || cardOpen) return false;
        toggleCommenting();
        return true;
    }
    if (busy) return false;
    if (action === 'leave') {
      if (commenting) toggleCommenting();
      else if (linking) setLinking(null);
      else if (selected || group.length) select(null);
      else if (kept) setKept(false);
      else return false;
      return true;
    }
    if (commenting || linking) return false;
    if (action in TOWARDS) return step(action as Side);
    // A box or a line that has the focus is chosen first.
    const id = focused.closest('.react-flow__node, .react-flow__edge')?.getAttribute('data-id');
    const line = edges.find((x) => x.id === id)?.data;
    if (action === 'edit' && line && focusFk?.fkId !== line.fk.id) {
      chooseLine(line.table, line.fk.id);
      return true;
    }
    if (action === 'edit' && id && id !== selected && tables.some((x) => x.name === id)) {
      select(id);
      return true;
    }
    if (viewing) return false;
    if (action === 'addTable') {
      addTable();
      return true;
    }
    const names = selected ? [selected] : group;
    if (names.length === 0) return false;
    if (action === 'delete') deleteChosen();
    else if (action.startsWith('move-')) {
      const [dx, dy] = TOWARDS[action.slice(5) as Side];
      nudge(names, dx, dy);
    } else if (!selected || focusFk) return false;
    else if (action === 'addColumn') actions.openColumnDraft(selected, chosen);
    else actions.edit(selected, chosen ? 'name' : 'table-name', chosen);
    return true;
  });

  useRightButton((x, y, el) => {
    const at = menuSpot.current;
    if (!at || commenting || linking || picking) return;
    const id = el.closest('.react-flow__node, .react-flow__edge')?.getAttribute('data-id');
    if (id === NEW_TABLE) return;
    const line = edges.find((e) => e.id === id)?.data;
    const framed =
      !viewing &&
      group.length > 1 &&
      (el.closest('.react-flow__nodesselection') || group.includes(id ?? ''));
    let target: MenuTarget = { kind: 'place', x, y };
    if (framed) target = { kind: 'boxes', tables: group };
    else if (line) {
      target = { kind: 'line', table: line.table, fk: line.fk };
      chooseLine(line.table, line.fk.id);
    } else if (id) {
      const column = el.closest('.trow')?.getAttribute('data-column') ?? null;
      target = { kind: 'box', table: id, column };
      select(id, column);
    }
    clearTimeout(opening.current); // The menu is what was asked for.
    setHover(null);
    at.style.left = `${x}px`;
    at.style.top = `${y}px`;
    menuAnchor.current = at;
    setMenu({ id: Date.now(), target });
  });

  /** Chosen from a list, not on the diagram: the sidebar opens, and then the diagram goes there. */
  const showChosen = (name: string, column: string | null) => {
    select(name, column);
    clearTimeout(opening.current);
    setDetails(true);
    setTimeout(() => goTo(name), 60);
  };

  const goTo = (...names: string[]) =>
    flow.fitView({
      nodes: names.map((id) => ({ id })),
      duration: 300,
      maxZoom: 1.2,
      padding: names.length > 1 ? '8.33%' : '18.75%',
    });
  const goToSpot = ({ things, place }: ThreadSpot) => {
    const names = things.map((x) => x.table).filter((x) => tables.some((y) => y.name === x));
    if (names.length) goTo(...new Set(names));
    else if (place) flow.setCenter(place.x, place.y, { zoom: flow.getZoom(), duration: 300 });
  };

  /** An empty place of the diagram, and up to two tables that are near it. */
  const placeAt = (clientX: number, clientY: number) => {
    const { x, y } = flow.screenToFlowPosition({ x: clientX, y: clientY }, { snapToGrid: false });
    const away = (b: Box) =>
      Math.hypot(Math.max(b.x - x, 0, x - b.x - b.width), Math.max(b.y - y, 0, y - b.y - b.height));
    const near = Object.entries(boxes)
      .map(([name, b]) => ({ name, d: away(b) }))
      .filter((b) => b.d < 400)
      .sort((a, b) => a.d - b.d)
      .slice(0, 2)
      .map((b) => b.name);
    return { x: Math.round(x), y: Math.round(y), near };
  };

  const showAll = () => {
    flow.fitView({ padding: around(canvas.current), duration: 300 });
  };

  const relayout = async () => {
    const places = placesOf(tables.map((x) => x.name));
    const step: Step = { kind: 'layout', places, routes: routes ?? {} };
    await layoutNow();
    done(step, t('undo.relaid'));
    setTimeout(showAll, 60);
  };

  const addTable = (point?: Position) => {
    if (!newTableAt) {
      const r = canvas.current?.getBoundingClientRect();
      const middle = r && { x: r.left + r.width / 2 - 180, y: r.top + r.height / 4 };
      select(null);
      setNewTableAt(flow.screenToFlowPosition(point ?? middle ?? { x: 0, y: 0 }));
    }
    setTimeout(() => {
      if (flow.getZoom() < 0.9)
        flow.fitView({ nodes: [{ id: NEW_TABLE }], minZoom: 1, maxZoom: 1, duration: 200 });
    }, 60);
  };

  const deleteTable = (name: string) => {
    const op: Op = { op: 'table.delete', table: name };
    run([op], [{ ...op, cascade: true }]);
  };

  const onPick = (hit: Hit) => {
    showChosen(hit.table, hit.column);
    canvas.current?.focus(); // The keys go on from there.
  };

  const onJump = (d: ViewDiagnostic) => {
    if (!d.table) return;
    const tbl = tables.find((x) => x.name === d.table);
    const col = typeof d.params.column === 'string' ? d.params.column : null;
    showChosen(d.table, tbl?.columns.find((c) => lower(c.name) === lower(col ?? ''))?.name ?? null);
  };

  /** Asked for the details: the sidebar is where they are. */
  const showDetails = () => {
    clearTimeout(opening.current);
    setSidebar(true);
    setDetails(true);
  };
  /** What concerns the whole schema: the warnings and the comments. */
  const showOverview = () => {
    select(null);
    setKept(true);
  };
  const toggleSidebar = () => {
    clearTimeout(opening.current);
    if (sidebarShown) setKept(false);
    if (selected) {
      setSidebar(!sidebarShown);
      setDetails(!sidebarShown);
    } else if (!sidebarShown) setKept(true);
  };
  /** Opens a new comment where the menu was. */
  const commentOn = (spot: ThreadSpot) => {
    const from = menuAnchor.current;
    if (!from) return;
    setToast(null); // It would cover the card.
    setCard({ at: from.getBoundingClientRect(), from, spot, ids: [], compose: true });
  };

  const onSidebarResize = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = handle.parentElement?.offsetWidth ?? 0;
    let w = startW;
    const move = (ev: globalThis.PointerEvent) => {
      w = Math.round(
        Math.min(Math.max(280, startW + (startX - ev.clientX)), window.innerWidth * 0.7),
      );
      setSidebarWidth(w);
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      try {
        localStorage.setItem(SIDEBAR_KEY, String(w));
      } catch {
        // Not remembered; it still applies to this page.
      }
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  };

  if (!state) {
    return (
      <div className="splash">
        {connection === 'closed' ? t('app.offline') : t('app.connecting')}
      </div>
    );
  }
  const problemCount = state.schema.diagnostics.filter((d) => d.severity !== 'info').length;
  const errorCount = state.schema.diagnostics.filter((d) => d.severity === 'error').length;
  const openCount = threads.filter((x) => !x.closed).length;
  const fileName = state.schema.file.split(/[\\/]/).pop();

  return (
    <DiagramContext.Provider value={actions}>
      <div className="app" data-lang={lang} data-fitted={ready ? 'true' : 'false'}>
        <TypeOptions />
        <header className="appbar">
          <span className="appbar-brand">
            <DatabaseIcon size={20} />
            DBdialog
          </span>
          <span className="appbar-file" data-tip={state.schema.file}>
            {fileName}
          </span>
          {connection === 'closed' && (
            <span className="offline" role="status">
              <DotFillIcon size={16} />
              {t('toolbar.disconnected')}
            </span>
          )}
          <Search tables={tables} onPick={onPick} />
          <div className="appbar-actions">
            {problemCount > 0 && (
              <Button
                size="small"
                variant="invisible"
                className={`problems ${errorCount > 0 ? 'has-errors' : 'has-warnings'}`}
                leadingVisual={AlertIcon}
                aria-label={t('toolbar.problems', { n: problemCount })}
                onClick={showOverview}
              >
                <span className="when-wide">{t('toolbar.problems', { n: problemCount })}</span>
                <span className="when-narrow">{problemCount}</span>
              </Button>
            )}
            {openCount > 0 && !viewing && (
              <Button
                size="small"
                variant="invisible"
                aria-label={t('talk.count', { n: openCount })}
                leadingVisual={CommentDiscussionIcon}
                onClick={() => {
                  showOverview();
                  setTimeout(() =>
                    document.querySelector('[data-section="talk"]')?.scrollIntoView(),
                  );
                }}
              >
                <span className="when-wide">{t('talk.count', { n: openCount })}</span>
                <span className="when-narrow">{openCount}</span>
              </Button>
            )}
            <AnchoredOverlay
              open={helpOpen}
              onOpen={() => setHelpOpen(true)}
              onClose={() => setHelpOpen(false)}
              focusTrapSettings={{ initialFocusRef: help }}
              width="large"
              align="end"
              renderAnchor={(p) => (
                <IconButton
                  {...p}
                  icon={QuestionIcon}
                  aria-label={t('toolbar.help')}
                  size="small"
                  variant="invisible"
                />
              )}
            >
              <Help
                bodyRef={help}
                notation={notation}
                pointing={pointing}
                onPointing={changePointing}
                lang={lang}
                onLang={(next) => {
                  chooseLang(next);
                  setLangState(next);
                }}
              />
            </AnchoredOverlay>
            {!viewing && (
              <Button size="small" leadingVisual={PlusIcon} onClick={() => addTable()}>
                {t('toolbar.addTable')}
              </Button>
            )}
            {!viewing && (
              <Button
                size="small"
                leadingVisual={CommentIcon}
                aria-pressed={commenting}
                data-tip={t('talk.modeTip')}
                onClick={toggleCommenting}
              >
                {t('talk.mode')}
              </Button>
            )}
            <ModeMenu mode={mode} onChange={changeMode} />
            <IconButton
              icon={sidebarShown ? SidebarCollapseIcon : SidebarExpandIcon}
              aria-label={t(sidebarShown ? 'panel.close' : 'panel.open')}
              aria-expanded={sidebarShown}
              aria-controls="dbdialog-panel"
              size="small"
              variant="invisible"
              onClick={toggleSidebar}
            />
          </div>
        </header>
        {state.missing && (
          <Flash full variant="warning" className="banner">
            <AlertIcon />
            {t('app.missing', { file: state.schema.file })}
          </Flash>
        )}
        {!state.missing && state.notUtf8 !== null && (
          <Flash full variant="warning" className="banner">
            <AlertIcon />
            {t('error.not-utf8', { file: state.schema.file, line: state.notUtf8 })}
          </Flash>
        )}
        <main ref={main} className={`main${commenting ? ' is-commenting' : ''}`}>
          <div
            ref={canvas}
            tabIndex={-1}
            className={`canvas${linking ? ' is-connecting' : ''}${viewing || commenting ? ' is-view' : ''}${group.length > 1 && !selected ? ' has-group' : ''}`}
          >
            <Markers />
            <VisuallyHidden aria-live="polite">
              {[selected, chosen].filter(Boolean).join(' ')}
            </VisuallyHidden>
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              onNodesChange={onNodesChange}
              onNodeClick={onNodeClick}
              onEdgeClick={onEdgeClick}
              onPaneClick={() => select(null)}
              onSelectionStart={() => {
                framing.current = true;
                pushed.current = null; // The sidebar goes, but nothing may move under the frame.
                select(null);
                queueMicrotask(selectFramed);
              }}
              onSelectionEnd={() => {
                // The last move of the frame is still on its way to the boxes.
                setTimeout(() => {
                  framing.current = false;
                  const framed = flow.getNodes().filter((n) => n.type === 'table' && n.selected);
                  if (framed.length === 1) select(framed[0]?.id ?? null);
                  else setGroup(framed.map((n) => n.id));
                });
              }}
              onNodeDragStart={(_e, _n, moving) => onDragStart(moving)}
              onNodeDrag={(_e, _n, moving) => setLanding(landingOf(moving))}
              onNodeDragStop={(_e, _n, moved) => onDragStop(moved)}
              onSelectionDragStart={(_e, moving) => onDragStart(moving)}
              onSelectionDrag={(_e, moving) => setLanding(landingOf(moving))}
              onSelectionDragStop={(_e, moved) => onDragStop(moved)}
              onNodeMouseEnter={(_e, n) =>
                n.type === 'table' && !commenting && setHover({ kind: 'table', name: n.id })
              }
              onNodeMouseLeave={() => setHover(null)}
              onEdgeMouseEnter={(_e, e) =>
                e.data &&
                !commenting &&
                !linking &&
                setHover({ kind: 'fk', table: e.data.table, fkId: e.data.fk.id })
              }
              onEdgeMouseLeave={() => setHover(null)}
              nodesDraggable={!viewing && !linking}
              nodesConnectable={false} // Foreign keys are made by clicks; see `linking`.
              elevateEdgesOnSelect={false} // No line runs over a box; see `raised`.
              connectionMode={ConnectionMode.Loose} // Both ends of a line are the same kind.
              zoomOnDoubleClick={false}
              // What scrolling does without a pinch is worked out in useWheelZoom.
              panOnScroll
              panOnScrollSpeed={1}
              snapToGrid
              selectionMode={SelectionMode.Partial}
              snapGrid={[STEP, STEP]}
              deleteKeyCode={null}
              ariaLabelConfig={ariaLabels}
              minZoom={0.1}
              maxZoom={2}
            >
              {landing && <Landing boxes={landing} />}
              <OverviewMap />
              {linking && !linking.clicked && (
                <LinePreview
                  schema={state.schema}
                  notation={notation}
                  from={linking.from}
                  made={made}
                  nowhere={ends?.size === 0 && !isKey(state.schema, linking.from)}
                  pointer={pointer}
                  onOver={(to, single) =>
                    setLinking((was) => {
                      const same =
                        was?.single === single &&
                        was.to?.table === to?.table &&
                        was.to?.column === to?.column;
                      return was && !same ? { ...was, to, single } : was;
                    })
                  }
                  onEnd={endLink}
                />
              )}
              <LoosePins
                pins={pins.loose}
                layout={nodes}
                writing={card?.compose ? card.spot.place : null}
              />
            </ReactFlow>
            {tables.length === 0 && !newTableAt && (
              <div className="empty">
                <TableIcon size={24} />
                <h2>{t('empty.title')}</h2>
                {!viewing && (
                  <Button variant="primary" leadingVisual={PlusIcon} onClick={() => addTable()}>
                    {t('toolbar.addTable')}
                  </Button>
                )}
              </div>
            )}
            <CanvasToolbar
              showComments={showComments}
              onToggleComments={() => setShowComments((v) => !v)}
              onFit={showAll}
              history={viewing ? null : history}
              can={can}
              onRelayout={viewing ? null : relayout}
              notation={notation}
              onNotation={changeNotation}
            />
          </div>
          <aside
            id="dbdialog-panel"
            className="panel"
            style={sidebarWidth ? { width: sidebarWidth } : undefined}
            hidden={!sidebarShown}
          >
            {/* biome-ignore lint/a11y/noStaticElementInteractions: a drag handle for the mouse; double-click puts the default width back */}
            <div
              className="panel-resizer"
              data-tip={t('panel.resize')}
              onPointerDown={onSidebarResize}
              onDoubleClick={() => {
                setSidebarWidth(null);
                try {
                  localStorage.removeItem(SIDEBAR_KEY);
                } catch {
                  // Nothing remembered to forget.
                }
              }}
            />
            <div className="panel-scroll">
              <ReadOnly value={viewing}>
                {selectedTable ? (
                  <TablePanel
                    key={`${selectedTable.name}:${suggested}`}
                    table={selectedTable}
                    tables={tables}
                    schema={state.schema}
                    colors={colors}
                    diagnostics={state.schema.diagnostics}
                    run={run}
                    column={chosen}
                    onChooseColumn={setChosen}
                    flow={flowOf}
                    focusFk={focusFk?.table === selectedTable.name ? focusFk.fkId : null}
                    onFocusFk={(id) =>
                      setFocusFk(id ? { table: selectedTable.name, fkId: id } : null)
                    }
                    onHoverFk={(id) =>
                      setHover(id ? { kind: 'fk', table: selectedTable.name, fkId: id } : null)
                    }
                    onClose={() => select(null)}
                    onDelete={() => deleteTable(selectedTable.name)}
                    diagText={diagText}
                  />
                ) : (
                  <Overview
                    schema={state.schema}
                    diagText={diagText}
                    onJump={onJump}
                    onClose={() => setKept(false)}
                  >
                    {!viewing && (
                      <ThreadList
                        threads={threads}
                        act={threadActions}
                        onOpen={(anchor, x) => {
                          setToast(null);
                          setCard({
                            at: anchor.getBoundingClientRect(),
                            from: anchor,
                            spot: x.spot,
                            ids: [x.id],
                            compose: false,
                          });
                          goToSpot(x.spot);
                        }}
                        onNew={(anchor) => {
                          const at = anchor.getBoundingClientRect();
                          setCard({ at, from: anchor, spot: WHOLE, ids: [], compose: true });
                        }}
                      />
                    )}
                  </Overview>
                )}
              </ReadOnly>
            </div>
          </aside>
        </main>
        <span ref={menuSpot} className="menu-spot" />
        {menu && (
          <DiagramMenu
            key={menu.id}
            target={menu.target}
            anchor={menuAnchor}
            viewing={viewing}
            schema={state.schema}
            width={menu.target.kind === 'box' ? widthOf(menu.target.table) : null}
            onClose={() => setMenu(null)}
            run={run}
            edit={actions.edit}
            addColumn={actions.openColumnDraft}
            details={(table, column) => {
              select(table, column);
              showDetails();
            }}
            lineDetails={(table, fk) => {
              chooseLine(table, fk.id);
              showDetails();
            }}
            comment={(table, column) =>
              commentOn(on(column ? columnThing(table, column) : tableThing(table)))
            }
            commentOn={(target) => {
              if (target.kind === 'line') commentOn(on(fkThing(target.table, target.fk)));
              else if (target.kind === 'boxes')
                commentOn(on(...target.tables.map((x) => tableThing(x))));
              else if (target.kind === 'place')
                commentOn({ things: [], place: placeAt(target.x, target.y) });
            }}
            startPick={actions.startPick}
            setWidth={actions.setWidth}
            makeFk={actions.link}
            goTo={goTo}
            addTable={addTable}
            history={history}
            can={can}
            showAll={showAll}
            relayout={relayout}
          />
        )}
        {commenting && (
          <CommentMode
            root={main}
            busy={cardOpen}
            placeAt={placeAt}
            onPick={(spot, at) => {
              setToast(null);
              setCard({ at, from: null, spot, ids: [], compose: true });
            }}
          />
        )}
        {card && (
          <TalkCard
            key={`${card.ids.join()}:${JSON.stringify(card.spot)}`}
            at={card.at}
            from={card.from}
            spot={card.spot}
            threads={cardThreads}
            compose={card.compose}
            act={threadActions}
            onClose={() => setCard(null)}
          />
        )}
        {toast && (
          <div
            className={`toast is-${toast.tone}`}
            role={toast.tone === 'error' ? 'alert' : 'status'}
          >
            {toast.tone === 'error' ? (
              <StopIcon size={16} className="toast-icon" />
            ) : (
              <CheckCircleIcon size={16} className="toast-icon" />
            )}
            <span className="toast-text">{toast.text}</span>
            {toast.action && (
              <Button
                size="small"
                className="toast-action"
                onClick={() => {
                  toast.action?.run();
                  setToast(null);
                }}
              >
                {toast.action.label}
              </Button>
            )}
            <IconButton
              icon={XIcon}
              aria-label={t('common.close')}
              size="small"
              variant="invisible"
              className="toast-close"
              onClick={() => setToast(null)}
            />
          </div>
        )}
        <TipLayer />
      </div>
    </DiagramContext.Provider>
  );
}

export function App() {
  return (
    <ReactFlowProvider>
      <Diagram />
    </ReactFlowProvider>
  );
}
