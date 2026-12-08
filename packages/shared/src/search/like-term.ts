// The ONE place a search term becomes a SQL substring / prefix / suffix test on SQLite (a store's Durable Object and D1).
//
// workerd's SQLite refuses a LIKE / GLOB pattern longer than 50 BYTES when the statement runs ("pattern too complex"), and an
// Arabic letter is two bytes, so a 25-letter Arabic term (a pasted customer name) turned a list into a 500 (Ruling LIKE-LONG-1).
// A short term keeps `LIKE ? ESCAPE '\'` exactly as before (index-friendly arms, ASCII case folding). A term whose pattern would
// be over the limit is tested with instr()/substr() instead: no pattern, no limit, the SAME rows (LIKE folds ASCII case only,
// and so does SQLite's lower(); `%`, `_` and `\` are plain characters to instr, as the escaping made them for LIKE).
// Every runtime search goes through `likeTerm`; tests/unit/like-term-guard.test.ts fails on a LIKE that does not.
import { escapeLike } from './arabic-normalize';

export const LIKE_PATTERN_MAX_BYTES = 50;

export type LikeOp = 'contains' | 'startsWith' | 'endsWith';

const bytes = (s: string) => new TextEncoder().encode(s).length;

export interface LikeTerm {
  /** SQL predicate over `col`; holds exactly one `?` per entry of `params`. */
  sql: string;
  params: unknown[];
}

/**
 * `col` contains / starts with / ends with `term`, literally.
 * `caseSensitive: true` is the Prisma default (no `mode`): exact case. Otherwise ASCII-insensitive, as SQLite LIKE is.
 */
export function likeTerm(
  col: string,
  op: LikeOp,
  term: string,
  opts: { caseSensitive?: boolean } = {}
): LikeTerm {
  const esc = escapeLike(term);
  const pat = op === 'contains' ? `%${esc}%` : op === 'startsWith' ? `${esc}%` : `%${esc}`;
  const exact = opts.caseSensitive === true && term !== '';
  if (bytes(pat) <= LIKE_PATTERN_MAX_BYTES) {
    if (!exact) return { sql: `${col} LIKE ? ESCAPE '\\'`, params: [pat] };
    return {
      sql: `${col} LIKE ? ESCAPE '\\' AND ${substringTest(col, op, term, false).sql}`,
      params: [pat, ...substringTest(col, op, term, false).params],
    };
  }
  return substringTest(col, op, term, !exact);
}

function substringTest(col: string, op: LikeOp, term: string, fold: boolean): LikeTerm {
  const n = [...term].length;
  const c = fold ? `lower(${col})` : col;
  const v = fold ? 'lower(?)' : '?';
  if (op === 'contains') return { sql: `instr(${c}, ${v}) > 0`, params: [term] };
  if (op === 'startsWith')
    return {
      sql: fold ? `lower(substr(${col}, 1, ${n})) = ${v}` : `substr(${col}, 1, ${n}) = ${v}`,
      params: [term],
    };
  return {
    sql: fold ? `lower(substr(${col}, -${n})) = ${v}` : `substr(${col}, -${n}) = ${v}`,
    params: [term],
  };
}
