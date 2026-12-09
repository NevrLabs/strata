import { getDiff } from '../store/revisions';
import type { Reader, Revision } from '../store/types';
import { parseId } from './http';

export interface DiffLine {
  kind: 'equal' | 'add' | 'remove';
  text: string;
}

/**
 * ponytail: LCS over a full table, O(n·m) memory; pages are wiki-sized. Swap in
 * Myers if a 5000-line pagers ever show up.
 */
const MAX_LINES = 5000;

/** §6 line diff, no dependency: 30 lines of LCS is all a revision view needs. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length > MAX_LINES || b.length > MAX_LINES) {
    return [{ kind: 'equal', text: `diff omitted: ${a.length}×${b.length} lines is over the ${MAX_LINES}-line cap` }];
  }

  const table: Uint32Array[] = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'equal', text: a[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      lines.push({ kind: 'remove', text: a[i] });
      i += 1;
    } else {
      lines.push({ kind: 'add', text: b[j] });
      j += 1;
    }
  }
  while (i < a.length) lines.push({ kind: 'remove', text: a[i++] });
  while (j < b.length) lines.push({ kind: 'add', text: b[j++] });
  return lines;
}

export interface DiffView {
  before: Revision;
  after: Revision;
  lines: DiffLine[];
}

/**
 * §2: a diff is visible only when both revisions are, and both sides must be
 * revisions of one page. Anything else is `null`, which the route renders as the
 * K2 404, so a hidden pair and a missing pair are indistinguishable.
 */
export async function diffFor(reader: Reader, a: string | undefined, b: string | undefined): Promise<DiffView | null> {
  const before = parseId(a);
  const after = parseId(b);
  if (before === null || after === null) return null;

  const pair = await getDiff(reader, before, after);
  if (!pair) return null;
  return { ...pair, lines: lineDiff(pair.before.body_md, pair.after.body_md) };
}
