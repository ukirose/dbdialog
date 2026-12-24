// What a line will write to the file once it is dropped, beside the pointer
// that draws it.

import { type Handle, useConnection, useStore } from '@xyflow/react';
import { useEffect, useState } from 'react';
import type { ViewTable } from '../../core/view';
import { fkText, inferForeignKey, type LineEnd } from '../fkInference';
import { t } from '../i18n';

/** The column a handle of a box stands for: its id is a side and the name. */
export const columnAt = (table: string, handle: string): LineEnd => ({
  table,
  column: handle.slice(2),
});

const end = (h: Handle | null) => (h?.id ? columnAt(h.nodeId, h.id) : null);

export function LinePreview({ tables }: { tables: ViewTable[] }) {
  const line = useConnection();
  const width = useStore((s) => s.width);
  // Alt joins one column only, also when it is pressed on the way.
  const [alt, setAlt] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => setAlt(e.altKey);
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', key);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('keyup', key);
    };
  }, []);
  if (!line.inProgress) return null;
  const from = end(line.fromHandle);
  const to = end(line.toHandle);
  const made = from && to && inferForeignKey(tables, from, to, alt);
  const { x, y } = line.pointer;
  return (
    <div className={`line-preview${x > width / 2 ? ' is-left' : ''}`} style={{ left: x, top: y }}>
      {made?.ok ? (
        <>
          {t('fk.one')} <span className="mono">{fkText(made.table, made.fk)}</span>
        </>
      ) : (
        t(made && made.reason === 'exists' ? 'fk.exists' : 'fk.drawing')
      )}
    </div>
  );
}
