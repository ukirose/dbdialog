// The pins of comments and suggested edits: on a row, a listed key or the head
// of a box, on the line of a foreign key, at the corner of an area, and on an
// empty place of the diagram.

import { CommentIcon, FileDiffIcon } from '@primer/octicons-react';
import { useReactFlow, useViewportStore, ViewportPortal } from '@xyflow/react';
import { type ReactNode, useContext, useLayoutEffect, useState } from 'react';
import type { Place } from '../../core/things';
import { DiagramContext } from '../diagram/context';
import { t } from '../i18n';
import { type Pin, spotText } from './spots';
import { elementsOf } from './targets';

/** A pin is never drawn smaller than this part of its size, however small the diagram is. */
const PIN_LEAST = 0.75;

/** A pin, which opens what it stands for. The "…" of a row stands beside it, and grows with it. */
export function PinPlace(props: { pin: Pin | undefined; children?: ReactNode }) {
  const { pin } = props;
  const act = useContext(DiagramContext);
  // In steps, so that pins are not drawn again at every frame of a zoom.
  const grow = useViewportStore((s) =>
    pin ? Math.max(1, Math.round((PIN_LEAST / s.transform[2]) * 4) / 4) : 1,
  );
  const Icon = pin?.suggestion ? FileDiffIcon : CommentIcon;
  const label = pin && t(pin.answered ? 'talk.pinAnswered' : 'talk.pin', { n: pin.ids.length });
  return (
    <span className="pin-place" style={grow > 1 ? { transform: `scale(${grow})` } : undefined}>
      {pin && (
        <button
          type="button"
          className={`pin nodrag nopan${pin.answered ? ' is-answered' : ''}`}
          aria-label={`${label}: ${spotText(pin.spot)}`}
          data-tip={label}
          onClick={(e) => act?.openPin(e.currentTarget, pin)}
          onMouseEnter={() => act?.pointAt(pin)}
          onMouseLeave={() => act?.pointAt(null)}
        >
          {pin.ids.length > 1 ? pin.ids.length : <Icon size={12} />}
        </button>
      )}
      {props.children}
    </span>
  );
}

/** The upper right corner of where the things of an area are now, on the diagram. */
function cornerOf(pin: Pin, toDiagram: (p: { x: number; y: number }) => { x: number; y: number }) {
  const canvas = document.querySelector('.canvas');
  const rects = canvas
    ? elementsOf(pin.spot.things, canvas).map((el) => el.getBoundingClientRect())
    : [];
  if (rects.length === 0) return null;
  return toDiagram({
    x: Math.max(...rects.map((r) => r.right)),
    y: Math.min(...rects.map((r) => r.top)),
  });
}

/**
 * The pins that are on no box and no line. `layout`: changes when boxes move or
 * change. `writing`: the empty place a new comment is being written about.
 */
export function LoosePins(props: { pins: Pin[]; layout: unknown; writing: Place | null }) {
  const { pins, layout, writing } = props;
  const { screenToFlowPosition } = useReactFlow();
  const [corners, setCorners] = useState<Record<string, { x: number; y: number }>>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: `layout` says when to look at the boxes again
  useLayoutEffect(() => {
    const next: typeof corners = {};
    for (const pin of pins) {
      const at =
        pin.spot.place ?? cornerOf(pin, (p) => screenToFlowPosition(p, { snapToGrid: false }));
      if (at) next[pin.ids.join()] = { x: Math.round(at.x), y: Math.round(at.y) };
    }
    setCorners((had) => (JSON.stringify(had) === JSON.stringify(next) ? had : next));
  }, [pins, layout, screenToFlowPosition]);
  return (
    <ViewportPortal>
      {pins.map((pin) => {
        const at = corners[pin.ids.join()];
        return (
          at && (
            <div
              key={pin.ids.join()}
              className={`loose-pin${pin.spot.place ? ' is-place' : ''}`}
              style={{ left: at.x, top: at.y }}
            >
              <PinPlace pin={pin} />
            </div>
          )
        );
      })}
      {writing && (
        <div className="loose-pin is-place" style={{ left: writing.x, top: writing.y }}>
          <span className="pin is-answered">
            <CommentIcon size={12} />
          </span>
        </div>
      )}
    </ViewportPortal>
  );
}
