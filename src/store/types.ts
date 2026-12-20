/** A reader as built by middleware. Level 1 sees public pages only. */
export interface Reader {
  kind: 'anonymous' | 'user' | 'agent' | 'system';
  sub: string | null;
  /** Display name from the ID token, kept on the session; agents have none. */
  name?: string | null;
  clearance: number;
  perms: readonly string[];
}

export const anonymousReader: Reader = { kind: 'anonymous', sub: null, clearance: 1, perms: [] };

/** What the sidebar and page list need. Teaser entries carry their level (K2 teaser). */
export interface PageSummary {
  id: number;
  path: string;
  title: string;
  order: number;
  /** Set on a teaser entry: a published page above the reader's clearance. */
  level?: number;
  teaser?: boolean;
}

/** A page plus the revision §2 says this reader may render. */
export interface Page extends PageSummary {
  project_id: number;
  revision_id: number;
  status: 'draft' | 'published' | 'archived';
  body_md: string;
  level: number;
  /** The file a repo sync took the page from; `null` for a page written on the web. */
  origin_path?: string | null;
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

/** A search hit. The ids are what K12's read audit needs for a top-level hit. */
export interface SearchHit {
  id: number;
  project_id?: number;
  revision_id: number;
  level: number;
  title: string;
  path: string;
  snippet: string;
  /** Set on a teaser hit: title and level only, never a snippet (K2 teaser, K3). */
  teaser?: boolean;
}
