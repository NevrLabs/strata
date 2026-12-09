import { TOP_LEVEL } from '../levels';

/** A reader as built by middleware. Level 1 sees public pages only. */
export interface Reader {
  kind: 'anonymous' | 'user' | 'agent' | 'system';
  sub: string | null;
  clearance: number;
  perms: readonly string[];
}

export const anonymousReader: Reader = { kind: 'anonymous', sub: null, clearance: 1, perms: [] };

/**
 * The reader that owns cron-only work (git sync in, P4). It sits at the top
 * level so it may write a synced page at any classification, and carries the
 * permissions every system write path checks.
 */
export const systemReader: Reader = {
  kind: 'system',
  sub: 'system',
  clearance: TOP_LEVEL,
  perms: ['page:write', 'page:classify', 'space:manage'],
};

/** What the sidebar and page list need. */
export interface PageSummary {
  id: number;
  path: string;
  title: string;
  order: number;
}

/** A page plus the revision §2 says this reader may render. */
export interface Page extends PageSummary {
  revision_id: number;
  status: 'draft' | 'published' | 'archived';
  body_md: string;
  level: number;
}

/** One stored revision. `level` is the revision's own classification. */
export interface Revision {
  id: number;
  page_id: number;
  body_md: string;
  title: string;
  level: number;
  author_sub: string;
  author_name: string;
  created_at: string;
}

export interface Attachment {
  id: number;
  page_id: number;
  r2_key: string;
  sniffed_type: string;
  bytes: number;
  sha256: string;
  level: number;
}

export interface SearchHit {
  title: string;
  path: string;
  snippet: string;
}
