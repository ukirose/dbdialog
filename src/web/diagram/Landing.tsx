// While boxes are moved: the grid they move on, and the places they go to.

import { Background, BackgroundVariant, useViewportStore, ViewportPortal } from '@xyflow/react';
import type { Box } from './edges';
import { STEP } from './geometry';

export interface Landed extends Box {
  name: string;
}

/** The least space between two lines on the screen. Closer, they would be one gray area. */
const APART = 12;

export function Landing({ boxes }: { boxes: Landed[] }) {
  const zoom = useViewportStore((s) => s.transform[2]);
  // Zoomed out, a line only at every second step, or every fourth, and so on.
  const gap = STEP * 2 ** Math.max(0, Math.ceil(Math.log2(APART / (STEP * zoom))));
  // As thick on the screen however small the diagram is.
  const thick = 2 / Math.min(zoom, 1);
  return (
    <>
      {/* Half a pixel in: under the borders of the boxes, which are a pixel wide. */}
      <Background variant={BackgroundVariant.Lines} gap={gap} offset={-0.5} />
      <ViewportPortal>
        {boxes.map(({ name, x, y, width, height }) => (
          <div
            key={name}
            className="landing"
            style={{ left: x, top: y, width, height, outlineWidth: thick, outlineOffset: thick }}
          />
        ))}
      </ViewportPortal>
    </>
  );
}
