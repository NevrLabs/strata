/** A reader as built by middleware. Level 1 sees public pages only. */
export interface Reader {
  kind: 'anonymous' | 'user' | 'agent' | 'system';
  sub: string | null;
  clearance: number;
  perms: readonly string[];
}

export const anonymousReader: Reader = { kind: 'anonymous', sub: null, clearance: 1, perms: [] };

/** What the sidebar and page list need. */
export interface PageSummary {
  id: number;
  path: string;
  title: string;
  order: number;
}

/** A page plus the published revision Strata renders. */
export interface Page extends PageSummary {
  body_md: string;
  level: number;
}
