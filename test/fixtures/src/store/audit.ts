/** N3 (L6): the guard admits exactly one DELETE FROM audit — N3's retention statement, in src/store/audit.ts alone — by its one declaration and its one prepare (fix 1, M2). */
declare function prepare(sql: string): unknown;
const PURGE_AUDIT_SQL = 'DELETE FROM audit WHERE at < ?'; // expect: none
export const prepared = prepare(PURGE_AUDIT_SQL); // expect: none
// A second delete, anywhere, is still reported — a second identical copy of the literal included.
export const second = 'DELETE FROM audit WHERE at < ?'; // expect: K12
export const other = 'DELETE FROM audit WHERE id = 1'; // expect: K12
// So is a wider statement that only starts like the admitted one: the admission is the exact text.
export const wider = 'DELETE FROM audit WHERE at < ? OR 1 = 1'; // expect: K12
// And a template-literal spelling of the admitted text outside a string of its own is not admitted either.
export const joined = 'DELETE FROM audit ' + 'WHERE at < ?'; // expect: K12
// The name beyond its one prepare: a concatenation onto it, a second prepare, a re-export.
export const concatenated = prepare(PURGE_AUDIT_SQL + ' OR 1=1'); // expect: K12
export const twice = prepare(PURGE_AUDIT_SQL); // expect: K12
export { PURGE_AUDIT_SQL }; // expect: K12
