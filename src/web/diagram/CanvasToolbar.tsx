import {
  EyeIcon,
  RedoIcon,
  ScreenFullIcon,
  UndoIcon,
  WorkflowIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from '@primer/octicons-react';
import { ActionList, ActionMenu, Button, IconButton } from '@primer/react';
import { useReactFlow, useViewportStore } from '@xyflow/react';
import type { Notation } from '../../core/view';
import type { CanStep, History } from '../history';
import { t } from '../i18n';

const NOTATIONS: { value: Notation; label: string }[] = [
  { value: 'ie', label: 'IE' },
  { value: 'idef1x', label: 'IDEF1X' },
];

/** The floating bar at the bottom of the canvas: undo, zoom, fit, and a menu for how the diagram is drawn. */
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
  const zoom = useViewportStore((s) => s.transform[2]);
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
      <Button
        size="small"
        variant="invisible"
        className="fit"
        leadingVisual={ScreenFullIcon}
        onClick={props.onFit}
      >
        {t('toolbar.fit')}
      </Button>
      <ActionMenu>
        <ActionMenu.Button size="small" variant="invisible" leadingVisual={EyeIcon}>
          {t('toolbar.display')}
        </ActionMenu.Button>
        <ActionMenu.Overlay align="end" side="outside-top">
          <ActionList>
            <ActionList.Group selectionVariant="multiple">
              <ActionList.Item selected={props.showComments} onSelect={props.onToggleComments}>
                {t('toolbar.descriptions')}
              </ActionList.Item>
            </ActionList.Group>
            <ActionList.Divider />
            <ActionList.Group selectionVariant="single">
              <ActionList.GroupHeading>{t('toolbar.notation')}</ActionList.GroupHeading>
              {NOTATIONS.map((n) => (
                <ActionList.Item
                  key={n.value}
                  selected={props.notation === n.value}
                  onSelect={() => props.onNotation(n.value)}
                >
                  {n.label}
                </ActionList.Item>
              ))}
            </ActionList.Group>
            {props.onRelayout && (
              <>
                <ActionList.Divider />
                <ActionList.Item onSelect={props.onRelayout}>
                  <ActionList.LeadingVisual>
                    <WorkflowIcon />
                  </ActionList.LeadingVisual>
                  {t('toolbar.relayout')}
                </ActionList.Item>
              </>
            )}
          </ActionList>
        </ActionMenu.Overlay>
      </ActionMenu>
    </div>
  );
}
