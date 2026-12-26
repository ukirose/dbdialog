import { type FSWatcher, watch } from 'node:fs';
import { basename, dirname } from 'node:path';

/** What looks at each watched file again. */
const looks = new Set<() => void>();
const SETTLED_MS = 200;
let settling: ReturnType<typeof setTimeout> | undefined;

/**
 * On macOS all watches of a process share one stream of events. It starts anew
 * when a watch starts or stops, and what changes just then may never be reported.
 * So each file is looked at once more after that.
 */
function lookAgain() {
  clearTimeout(settling);
  settling = setTimeout(() => {
    for (const look of looks) look();
  }, SETTLED_MS);
  settling.unref();
}

/**
 * Calls onChange shortly after the file changes, and now and then when it has
 * not. The folder is watched, not the file: editors often save by writing a new
 * file and renaming it over the old one, and a watch on the old file would stop
 * seeing changes.
 */
export function watchFile(path: string, onChange: () => void, delayMs = 30): () => void {
  const name = basename(path);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = () => {
    clearTimeout(timer);
    timer = setTimeout(onChange, delayMs);
  };
  const watcher: FSWatcher = watch(dirname(path), (_event, filename) => {
    if (!filename || filename.toString() === name) look();
  });
  looks.add(look);
  lookAgain();
  return () => {
    looks.delete(look);
    clearTimeout(timer);
    watcher.close();
    lookAgain();
  };
}
