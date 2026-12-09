/**
 * The two session statements the K6 test needs, in memory. The prod code still
 * talks to D1; this only stands in for it in vitest.
 */

interface Row {
  id_hash: string;
  sub: string;
  name: string | null;
  clearance: number;
  perms_json: string;
  refresh_enc: string | null;
  id_token_enc: string | null;
  access_exp: number;
  refresh_lock_until: number | null;
  expires_at: number;
}

class FakeStatement {
  private args: unknown[] = [];

  constructor(
    private readonly db: FakeD1,
    private readonly sql: string,
  ) {}

  bind(...args: unknown[]): FakeStatement {
    this.args = args;
    return this;
  }

  async first<T>(): Promise<T | null> {
    const row = this.db.rows.get(this.args[0] as string);
    return row ? ({ ...row } as unknown as T) : null;
  }

  async run(): Promise<{ success: true; meta: { changes: number } }> {
    const [first, second, third, fourth, fifth, sixth, seventh, eighth, ninth] = this.args;
    const sql = this.sql;

    if (sql.startsWith('INSERT INTO sessions')) {
      const id = first as string;
      // Bound in the column order of `COLUMNS` (src/auth/sessions.ts).
      this.db.rows.set(id, {
        id_hash: id,
        sub: second as string,
        name: third as string | null,
        clearance: fourth as number,
        perms_json: fifth as string,
        refresh_enc: sixth as string | null,
        id_token_enc: seventh as string | null,
        access_exp: eighth as number,
        refresh_lock_until: null,
        expires_at: ninth as number,
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (sql.startsWith('DELETE FROM sessions')) {
      return { success: true, meta: { changes: this.db.rows.delete(first as string) ? 1 : 0 } };
    }

    if (sql.includes('SET refresh_lock_until = NULL WHERE')) {
      const row = this.db.rows.get(first as string);
      if (row) row.refresh_lock_until = null;
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }

    if (sql.includes('SET refresh_lock_until = ?')) {
      const row = this.db.rows.get(second as string);
      if (!row || (row.refresh_lock_until !== null && row.refresh_lock_until >= (third as number))) {
        return { success: true, meta: { changes: 0 } };
      }
      row.refresh_lock_until = first as number;
      return { success: true, meta: { changes: 1 } };
    }

    if (sql.includes('SET clearance = ?')) {
      const row = this.db.rows.get(seventh as string);
      if (!row) return { success: true, meta: { changes: 0 } };
      row.clearance = first as number;
      row.perms_json = second as string;
      row.refresh_enc = third as string;
      row.id_token_enc = fourth as string;
      row.access_exp = fifth as number;
      row.expires_at = sixth as number;
      row.refresh_lock_until = null;
      return { success: true, meta: { changes: 1 } };
    }

    throw new Error(`FakeD1: unhandled statement: ${sql}`);
  }
}

export class FakeD1 {
  readonly rows = new Map<string, Row>();

  prepare(sql: string): FakeStatement {
    return new FakeStatement(this, sql);
  }
}
