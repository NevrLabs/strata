import type { PageSummary } from './types';

export interface SidebarLink {
  label: string;
  link: string;
}

export interface SidebarGroup {
  label: string;
  items: SidebarEntry[];
}

/** The subset of Starlight's sidebar entry shapes Strata emits. */
export type SidebarEntry = SidebarLink | SidebarGroup;

export const pageUrl = (path: string) => (path === '/' ? '/docs/' : '/docs' + path);

interface Node {
  segment: string;
  page?: PageSummary;
  children: Map<string, Node>;
}

const labelOf = (node: Node) => (node.page ? pageLabel(node.page) : node.segment);

/** K2 teaser: a teaser entry is marked with its level in every listing. */
export const pageLabel = (page: PageSummary) =>
  page.teaser ? `${page.title} (level ${page.level ?? ''})`.trim() : page.title;

const byOrder = (a: Node, b: Node) =>
  (a.page?.order ?? Number.MAX_SAFE_INTEGER) - (b.page?.order ?? Number.MAX_SAFE_INTEGER) ||
  labelOf(a).localeCompare(labelOf(b));

const toEntry = (node: Node): SidebarEntry => {
  const items: SidebarEntry[] = [];
  if (node.page) items.push({ label: pageLabel(node.page), link: pageUrl(node.page.path) });
  items.push(...render(node.children));
  return node.children.size === 0 ? (items[0] as SidebarEntry) : { label: labelOf(node), items };
};

function render(children: Map<string, Node>): SidebarEntry[] {
  return [...children.values()].sort(byOrder).map(toEntry);
}

/**
 * §3 sidebar, built from exactly the pages this reader can see: each path
 * segment is a group labelled by its index page's title (or the segment name),
 * and the index page is the group's first link. Siblings sort by `order`, then
 * `title`; Starlight derives prev/next from the same order.
 */
export function buildSidebar(pages: readonly PageSummary[]): SidebarEntry[] {
  const root: Node = { segment: '', children: new Map() };

  for (const page of pages) {
    const segments = page.path.split('/').filter(Boolean);
    let node = root;
    for (const segment of segments) {
      let child = node.children.get(segment);
      if (!child) {
        child = { segment, children: new Map() };
        node.children.set(segment, child);
      }
      node = child;
    }
    node.page = page;
  }

  const entries: SidebarEntry[] = [];
  if (root.page) entries.push({ label: pageLabel(root.page), link: pageUrl(root.page.path) });
  entries.push(...render(root.children));
  return entries;
}
