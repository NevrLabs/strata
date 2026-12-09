import { getDiff } from '../store/revisions';
import type { Reader, Revision } from '../store/types';
import { parseId } from './http';

export interface DiffLine {
  kind: 'equal' | 'add' | 'remove';
  text: string;
}

/**
 * ponytail: LCS over the changed middle only, O(n·m) memory there; pages are
 * wiki-sized. Swap in Myers if a 5000-line pagers ever show up.
 */
const MAX_CELLS = 2_000_000;

/** §6 line diff, no dependency: 30 lines of LCS is all a revision view needs. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');

  // Trim the common start and end first: the table is only for the middle, so a
  // one-line edit to a long page costs one row, not the whole table.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }

  const head = a.slice(0, start).map((text): DiffLine => ({ kind: 'equal', text }));
  const tail = a.slice(endA).map((text): DiffLine => ({ kind: 'equal', text }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);

  // Cap the product, not each side: 5000×5000 cells is ~100 MB against a 128 MB
  // isolate, and `/_strata/diff` is reachable anonymously.
  if (midA.length * midB.length > MAX_CELLS) {
    return [
      ...head,
      {
        kind: 'equal',
        text: `diff omitted: ${midA.length}×${midB.length} changed lines is over the ${MAX_CELLS}-cell cap`,
      },
      ...tail,
    ];
  }

  const table: Uint32Array[] = Array.from({ length: midA.length + 1 }, () => new Uint32Array(midB.length + 1));
  for (let i = midA.length - 1; i >= 0; i -= 1) {
    for (let j = midB.length - 1; j >= 0; j -= 1) {
      table[i][j] = midA[i] === midB[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  const lines: DiffLine[] = [...head];
  let i = 0;
  let j = 0;
  while (i < midA.length && j < midB.length) {
    if (midA[i] === midB[j]) {
      lines.push({ kind: 'equal', text: midA[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      lines.push({ kind: 'remove', text: midA[i] });
      i += 1;
    } else {
      lines.push({ kind: 'add', text: midB[j] });
      j += 1;
    }
  }
  while (i < midA.length) lines.push({ kind: 'remove', text: midA[i++] });
  while (j < midB.length) lines.push({ kind: 'add', text: midB[j++] });
  return [...lines, ...tail];
}

export interface DiffView {
  before: Revision;
  after: Revision;
  lines: DiffLine[];
}

/**
 * §2: a diff is visible only when both revisions are, and both sides must be
 * revisions of one page. Anything else is `null`, which the route renders as the
 * K2 404, so a hidden pair and a missing pair are indistinguishable. A revision
 * diffed against itself has nothing to show, so it is the same 404 (F6).
 */
export async function diffFor(reader: Reader, a: string | undefined, b: string | undefined): Promise<DiffView | null> {
  const before = parseId(a);
  const after = parseId(b);
  if (before === null || after === null) return null;

  const pair = await getDiff(reader, before, after);
  if (!pair || pair.before.body_md === pair.after.body_md) return null;
  return { ...pair, lines: lineDiff(pair.before.body_md, pair.after.body_md) };
}
