// @ts-nocheck
// K12 negative fixture (G5): a real multiline `INSERT INTO registry_audit ...
// ON CONFLICT` inside one template literal is an audit rewrite, and the guard
// reports the line the statement starts on.
export const auditUpsert = `
  INSERT INTO registry_audit (id, actor_sub, action, status) -- // expect: K12
  VALUES (424242, 'probe', 'probe', 'ok')
  ON CONFLICT (id) DO UPDATE SET action = excluded.action
`;
