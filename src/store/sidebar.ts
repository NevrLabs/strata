import type { PageSummary } from './types';

export interface SidebarLink {
  label: string;
  link: string;
}

export const pageUrl = (path: string) => (path === '/' ? '/docs/' : '/docs' + path);

/**
 * The sidebar for one reader, from exactly the pages that reader can see.
 * ponytail: flat list; P1 groups by path segment and adds prev/next.
 */
export function buildSidebar(pages: PageSummary[]): SidebarLink[] {
  return [...pages]
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title))
    .map((page) => ({ label: page.title, link: pageUrl(page.path) }));
}
