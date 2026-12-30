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
  // UTF-16 without a BOM can be valid UTF-8 too, but it has a NUL in every ASCII character.
  const at = isUtf8(bytes) ? bytes.indexOf(0) : firstChange(bytes, Buffer.from(text));
  return { text, notUtf8: at < 0 ? null : positionOf(bytes.toString('latin1', 0, at), at).line };
}

/** Where the first byte is that is not the same in both. */
function firstChange(a: Buffer, b: Buffer): number {
  let at = 0;
  while (a[at] === b[at]) at++;
  return at;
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
