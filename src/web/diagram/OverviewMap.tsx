import { MiniMap, useStore } from '@xyflow/react';

/** The map of the whole diagram. It covers a corner, so it shows only while a box is out of sight. */
export function OverviewMap() {
  const needed = useStore((s) => {
    const [x, y, zoom] = s.transform;
    return [...s.nodeLookup.values()].some(({ internals, measured }) => {
      const left = x + internals.positionAbsolute.x * zoom;
      const top = y + internals.positionAbsolute.y * zoom;
      const right = left + (measured.width ?? 0) * zoom;
      const bottom = top + (measured.height ?? 0) * zoom;
      return left < 0 || top < 0 || right > s.width || bottom > s.height;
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
