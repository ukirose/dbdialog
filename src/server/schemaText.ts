// The one place that reads a schema file. Bytes that are not UTF-8 (Shift_JIS,
// UTF-16) come out as U+FFFD: enough to look at, but not to be written back.

import { isUtf8 } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { OpError, positionOf } from '../core/index';

export interface SchemaText {
  text: string;
  /** The first line that is not UTF-8; null: the whole file is. */
  notUtf8: number | null;
}

export function readSchema(path: string): SchemaText {
  const bytes = readFileSync(path);
  const text = bytes.toString('utf8');
  return { text, notUtf8: isUtf8(bytes) ? null : lineOfChange(bytes, Buffer.from(text)) };
}

/** The line of the first byte that is not the same in both. */
function lineOfChange(a: Buffer, b: Buffer): number {
  let at = 0;
  while (a[at] === b[at]) at++;
  return positionOf(a.toString('latin1', 0, at), at).line;
}

/** The text, for what needs every character of it. `file`: its name for the user. */
export function wholeText({ text, notUtf8 }: SchemaText, file: string): string {
  if (notUtf8 === null) return text;
  throw new OpError(
    'not-utf8',
    `${file} is not UTF-8 (line ${notUtf8}). Save it as UTF-8 and try again.`,
    { file, line: notUtf8 },
  );
}
