/**
 * R3 — the rehearsal's read of the registry for the K16 scan: the sites and
 * their token hashes only, the audit rows, the sealed secrets table and the
 * provisioning attempts, into one JSON capture. The SQL lives in the store's
 * test support (`readProvisioningLedger`, K1); the rehearsal passes the paths.
 */
import { writeFileSync } from 'node:fs';

import { closeBunDb, openBunDb } from '../../src/store/bun-db';
import { readProvisioningLedger } from '../../src/store/registry/provision';

const dbFile = process.env.DB_FILE;
const outFile = process.env.OUT_FILE;
if (!dbFile || !outFile) throw new Error('DB_FILE and OUT_FILE are required');
const db = openBunDb(dbFile);
try {
  const ledger = await readProvisioningLedger(db);
  writeFileSync(outFile, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600 });
} finally {
  closeBunDb(db);
}
