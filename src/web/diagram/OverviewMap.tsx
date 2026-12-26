import { MiniMap, useReactFlowStoreApi } from '@xyflow/react';
import { useCallback, useSyncExternalStore } from 'react';

/** The map of the whole diagram. It covers a corner, so it shows only while a box is out of sight. */
export function OverviewMap() {
  const { nodesStore, viewportStore } = useReactFlowStoreApi();
  const subscribe = useCallback(
    (changed: () => void) => {
      const stops = [nodesStore.subscribe(changed), viewportStore.subscribe(changed)];
      return () => {
        for (const stop of stops) stop();
      };
    },
    [nodesStore, viewportStore],
  );
  const needed = useSyncExternalStore(subscribe, () => {
    const { transform, width, height } = viewportStore.getState();
    const [x, y, zoom] = transform;
    return [...nodesStore.getState().nodeLookup.values()].some(({ internals, measured }) => {
      // By its middle: a box that is only cut at the edge needs no map.
      const cx = x + (internals.positionAbsolute.x + (measured.width ?? 0) / 2) * zoom;
      const cy = y + (internals.positionAbsolute.y + (measured.height ?? 0) / 2) * zoom;
      return cx < 0 || cy < 0 || cx > width || cy > height;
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
