import { importPages } from '../../src/store/import';
import { TOP_LEVEL } from '../../src/levels';
import type { Reader } from '../../src/store/types';

/** The install's top level in these tests, from the plugin's virtual module. */
export const TOP = TOP_LEVEL;

/** Seeds through the operator path, so no test touches D1 directly (K1). */
export const operator = (clearance = TOP): Reader => ({
  kind: 'system',
  sub: 'operator',
  clearance,
  perms: ['page:write', 'page:classify', 'space:manage'],
});

export const writer = (clearance: number): Reader => ({
  kind: 'user',
  sub: 'writer',
  clearance,
  perms: ['page:write'],
});

export const readerAt = (clearance: number): Reader => ({
  kind: 'user',
  sub: 'reader',
  clearance,
  perms: [],
});

export async function seed(): Promise<void> {
  await importPages(operator(), [
    { path: '/', title: 'Welcome', level: 1, order: 0, body_md: '# Welcome\n\nPublic page.' },
    { path: '/public', title: 'Public', level: 1, order: 1, body_md: 'A public page.' },
    { path: '/internal', title: 'Internal', level: 2, order: 2, body_md: 'Internal page.' },
    { path: '/secret', title: 'Secret', level: 4, order: 3, body_md: 'Top secret page.' },
    { path: '/secret/deeper', title: 'Deeper', level: 4, order: 4, body_md: 'Nested secret.' },
    { path: '/draft', title: 'Draft', level: 1, order: 5, draft: true, body_md: 'An unpublished draft.' },
  ]);
}
