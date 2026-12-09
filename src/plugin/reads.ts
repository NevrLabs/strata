import { getPage } from '../store/pages';
import { canonicalPath } from '../store/paths';
import { editorTarget, type EditTarget } from '../store/write';
import { diffFor, type DiffView } from './diff';
import { auditTopRead } from './http';

/**
 * K12: every HTML surface that shows a top-level body audits it in the same
 * function that loads it, so a new route cannot forget the row. These two are
 * the editor GET, the diff page and the editor's 409 body (in `edit-write`).
 */

export interface EditorView {
  target: EditTarget | null;
  /**
   * F5: a page this writer can see (its published revision) whose head is above
   * their clearance. The editor says "You can't edit this page" rather than
   * "New page", which would confirm a hidden higher-level draft exists.
   */
  blind: boolean;
}

export async function editorView(locals: App.Locals, method: string, path: string): Promise<EditorView> {
  const canonical = canonicalPath(path);
  if (canonical === '') return { target: null, blind: false };

  const target = await editorTarget(locals.reader, canonical);
  if (target && target.head_revision_id !== null && target.level !== null) {
    await auditTopRead(locals, method, {
      id: target.id,
      revision_id: target.head_revision_id,
      level: target.level,
    });
  }

  // Only a missing editor target needs the extra look-up: a visible page with an
  // invisible head is the one case that is neither "new" nor editable.
  const blind = target === null && (await getPage(locals.reader, canonical)) !== null;
  return { target, blind };
}

/** The diff page shows both revisions' full text, so each side is audited. */
export async function diffView(
  locals: App.Locals,
  method: string,
  a: string | undefined,
  b: string | undefined,
): Promise<DiffView | null> {
  const view = await diffFor(locals.reader, a, b);
  if (!view) return null;
  for (const side of [view.before, view.after]) {
    await auditTopRead(locals, method, { id: side.page_id, revision_id: side.id, level: side.level });
  }
  return view;
}
