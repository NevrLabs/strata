/** N3 (L6): the guard admits exactly one DELETE FROM audit — N3's retention statement, in src/store/audit.ts alone. */
export const purge = 'DELETE FROM audit WHERE at < ?'; // expect: none
// A second delete, anywhere, is still reported.
export const second = 'DELETE FROM audit WHERE id = 1'; // expect: K12
// So is a wider statement that only starts like the admitted one: the admission is the exact text.
export const wider = 'DELETE FROM audit WHERE at < ? OR 1 = 1'; // expect: K12
// And a template-literal spelling of the admitted text outside a string of its own is not admitted either.
export const joined = 'DELETE FROM audit ' + 'WHERE at < ?'; // expect: K12
