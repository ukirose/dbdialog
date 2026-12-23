import { MiniMap, useStore } from '@xyflow/react';

/** The map of the whole diagram. It covers a corner, so it shows only while a box is out of sight. */
export function OverviewMap() {
  const needed = useStore((s) => {
    const [x, y, zoom] = s.transform;
    return [...s.nodeLookup.values()].some(({ internals, measured }) => {
      // By its middle: a box that is only cut at the edge needs no map.
      const cx = x + (internals.positionAbsolute.x + (measured.width ?? 0) / 2) * zoom;
      const cy = y + (internals.positionAbsolute.y + (measured.height ?? 0) / 2) * zoom;
      return cx < 0 || cy < 0 || cx > s.width || cy > s.height;
    });
  });
  return (
    <MiniMap
      pannable
      zoomable
      position="bottom-left"
      className={needed ? '' : 'is-idle'}
      style={{ width: 160, height: 104 }}
    />
  );
}
