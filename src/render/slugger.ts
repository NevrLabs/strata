/** Starlight's `headings` shape: the table of contents and the rendered ids agree. */
export interface Heading {
  depth: number;
  slug: string;
  text: string;
}

const slugify = (text: string): string =>
  text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-');

/**
 * One slugger for a document: it writes the heading ids and produces the
 * `headings` list, so the table of contents can never point at a missing id.
 */
export function createSlugger(): (text: string) => string {
  const seen = new Map<string, number>();
  return (text: string) => {
    const base = slugify(text) || 'section';
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
  };
}
