/**
 * R3 — the rehearsal's read of the registry for the K16 scan: the sites and
 * their token hashes only, the audit rows and the sealed secrets table, into
 * one JSON capture. The store's Bun facade owns the connection; the rehearsal
 * script passes the file paths.
 */
import { writeFileSync } from 'node:fs';

import { closeBunDb, openBunDb } from '../../src/store/bun-db';

const dbFile = process.env.DB_FILE;
const outFile = process.env.OUT_FILE;
if (!dbFile || !outFile) throw new Error('DB_FILE and OUT_FILE are required');
const db = openBunDb(dbFile);
try {
  const sites = await db
    .prepare(
      `SELECT slug, name, domain, runtime, target, db_ref, files_ref, oidc_issuer, oidc_client_ref,
              operator_token_sha256, provisioned_at
         FROM sites ORDER BY id`,
    )
    .all();
  const audits = await db
    .prepare(`SELECT action, status, detail_json, trace_id FROM registry_audit ORDER BY id`)
    .all();
  const secrets = await db.prepare(`SELECT kind, name, ciphertext FROM secrets ORDER BY id`).all();
  const attempts = await db
    .prepare(`SELECT id, trace_id, state, created_dir, data_ref FROM provision_attempts ORDER BY id`)
    .all();
  writeFileSync(
    outFile,
    `${JSON.stringify(
      {
        sites: sites.results,
        audits: audits.results,
        secrets: secrets.results,
        attempts: attempts.results,
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
} finally {
  closeBunDb(db);
}
