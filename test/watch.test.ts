import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// A system that reports nothing, as macOS does for a moment after a watch starts or stops.
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  watch: () => ({ close: () => {} }),
}));
const { watchFile } = await import('../src/server/watch');

describe('watchFile, when the system loses a report', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbdialog-watch-'));
  const stops: (() => void)[] = [];
  const open = (name: string) => {
    const path = join(dir, name);
    writeFileSync(path, '');
    const looked = vi.fn();
    const stop = watchFile(path, looked);
    stops.push(stop);
    return { looked, stop };
  };
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
  });

  it('looks at the file once more after the watch has started', async () => {
    const { looked } = open('a.sql');
    await expect.poll(() => looked.mock.calls.length).toBe(1);
  });

  it('looks at every watched file again when another watch starts or stops', async () => {
    const a = open('a.sql');
    await expect.poll(() => a.looked.mock.calls.length).toBe(1);
    const b = open('b.sql');
    await expect.poll(() => a.looked.mock.calls.length).toBe(2);
    b.stop();
    await expect.poll(() => a.looked.mock.calls.length).toBe(3);
    expect(b.looked).toHaveBeenCalledTimes(1);
    rmSync(dir, { recursive: true, force: true });
  });
});
