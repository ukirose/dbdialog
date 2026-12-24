import {
  NoteIcon,
  RedoIcon,
  ScreenFullIcon,
  UndoIcon,
  WorkflowIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from '@primer/octicons-react';
import { Button, IconButton, SegmentedControl } from '@primer/react';
import { useReactFlow, useStore } from '@xyflow/react';
import type { Notation } from '../../core/view';
import type { CanStep, History } from '../history';
import { t } from '../i18n';

const NOTATIONS: { value: Notation; label: string }[] = [
  { value: 'ie', label: 'IE' },
  { value: 'idef1x', label: 'IDEF1X' },
];

/** The floating bar at the bottom of the canvas: undo, zoom, fit, automatic layout, descriptions, notation. */
export function CanvasToolbar(props: {
  showComments: boolean;
  onToggleComments: () => void;
  onFit: () => void;
  /** Null in the view mode: moving boxes writes the layout file. */
  onRelayout: (() => void) | null;
  notation: Notation;
  onNotation: (notation: Notation) => void;
  /** Null in the view mode: there is nothing to take back. */
  history: History | null;
  can: CanStep;
}) {
  const flow = useReactFlow();
  const zoom = useStore((s) => s.transform[2]);
  return (
    <div className="canvas-toolbar" role="toolbar" aria-label={t('toolbar.view')}>
      {props.history && (
        <>
          <IconButton
            icon={UndoIcon}
            aria-label={t('common.undo')}
            keybindingHint="Mod+z"
            size="small"
            variant="invisible"
            disabled={!props.can.undo}
            onClick={() => props.history?.undo()}
          />
          <IconButton
            icon={RedoIcon}
            aria-label={t('common.redo')}
            keybindingHint="Mod+Shift+z"
            size="small"
            variant="invisible"
            disabled={!props.can.redo}
            onClick={() => props.history?.redo()}
          />
          <span className="canvas-toolbar-sep" aria-hidden="true" />
        </>
      )}
      <IconButton
        icon={ZoomOutIcon}
        aria-label={t('toolbar.zoomOut')}
        keybindingHint="Mod+-"
        size="small"
        variant="invisible"
        onClick={() => flow.zoomOut({ duration: 150 })}
      />
      <Button
        size="small"
        variant="invisible"
        className="zoom-level"
        title={t('toolbar.zoomReset')}
        onClick={() => flow.zoomTo(1, { duration: 150 })}
      >
        {Math.round(zoom * 100)}%
      </Button>
      <IconButton
        icon={ZoomInIcon}
        aria-label={t('toolbar.zoomIn')}
        keybindingHint="Mod+Plus"
        size="small"
        variant="invisible"
        onClick={() => flow.zoomIn({ duration: 150 })}
      />
      <span className="canvas-toolbar-sep" aria-hidden="true" />
      <Button size="small" variant="invisible" leadingVisual={ScreenFullIcon} onClick={props.onFit}>
        {t('toolbar.fit')}
      </Button>
      {props.onRelayout && (
        <Button
          size="small"
          variant="invisible"
          leadingVisual={WorkflowIcon}
          onClick={props.onRelayout}
        >
          {t('toolbar.relayout')}
        </Button>
      )}
      <Button
        size="small"
        variant="invisible"
        leadingVisual={NoteIcon}
        aria-pressed={props.showComments}
        onClick={props.onToggleComments}
      >
        {t('toolbar.descriptions')}
      </Button>
      <span className="canvas-toolbar-sep" aria-hidden="true" />
      <span className="canvas-toolbar-label" aria-hidden="true">
        {t('toolbar.notation')}
      </span>
      <SegmentedControl
        aria-label={t('toolbar.notation')}
        size="small"
        onChange={(i) => props.onNotation(NOTATIONS[i]?.value ?? 'ie')}
      >
        {NOTATIONS.map((n) => (
          <SegmentedControl.Button key={n.value} selected={props.notation === n.value}>
            {n.label}
          </SegmentedControl.Button>
        ))}
      </SegmentedControl>
    </div>
  );
}
