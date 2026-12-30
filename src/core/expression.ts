// Which words of an expression name a column. Expressions are not parsed: the
// words around a word tell. The rules were checked against MySQL 8.0.46.

import { isTrivia, lex, type Token } from './lexer';
import type { Span } from './model';
import { isReservedWord, unquoteIdent } from './sqltext';

/** The words that a value follows. After any other comes a unit, a type, a character set… */
const BEFORE_VALUE = new Set(
  `AND OR XOR NOT BETWEEN IN LIKE RLIKE REGEXP DIV MOD BINARY CASE WHEN THEN ELSE INTERVAL FROM FOR
  LEADING TRAILING BOTH`.split(/\s+/),
);

/** Functions with an argument that is a unit or a type, and which one it is. */
const KEYWORD_ARGUMENT: Record<string, number> = {
  EXTRACT: 0,
  GET_FORMAT: 0,
  TIMESTAMPADD: 0,
  TIMESTAMPDIFF: 0,
  CONVERT: 1,
};

/** The tokens of an expression that name a column. */
export function columnTokens(src: string, s: Span): Token[] {
  const toks = lex(src, s.start, s.end).filter((t) => !isTrivia(t));
  const upper = (i: number) => toks[i]?.text.toUpperCase() ?? '';
  /** The open parentheses: the word before each one, and the argument it has come to. */
  const calls: { word: string; argument: number }[] = [];
  return toks.filter((tok, i) => {
    const [prev, next, call] = [toks[i - 1], toks[i + 1], calls.at(-1)];
    if (tok.text === '(') calls.push({ word: upper(i - 1), argument: 0 });
    if (tok.text === ')') calls.pop();
    if (tok.text === ',' && call) call.argument++;
    if (tok.kind !== 'ident' && tok.kind !== 'qident') return false;
    // A function, a qualifier, or the type of a literal: DATE '2026-01-01'.
    if (next?.text === '(' || next?.text === '.' || next?.kind === 'string') return false;
    if (prev?.text === '.') return true;
    if (tok.kind === 'ident' && isReservedWord(tok.text)) return false;
    if (!prev || prev.text === '(' || prev.text === ',')
      return !call || KEYWORD_ARGUMENT[call.word] !== call.argument;
    if (prev.kind === 'op') return prev.text !== '{';
    return (
      prev.kind === 'ident' &&
      BEFORE_VALUE.has(upper(i - 1)) &&
      toks[i - 2]?.text !== '.' && // a column named like one of them: t.interval DAY
      !(upper(i - 2) === 'IS' && upper(i - 1) === 'NOT') // IS NOT UNKNOWN
    );
  });
}

/** The names of the columns that an expression uses, in lower case. */
export function columnsIn(src: string, s: Span): Set<string> {
  return new Set(columnTokens(src, s).map((t) => unquoteIdent(t.text).toLowerCase()));
}
