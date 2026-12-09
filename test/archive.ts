import { env } from 'cloudflare:workers';

/**
 * Test-only K1 exception (like `test/setup.ts`): P1 has no archive path yet
 * (P3 adds it), so the archived halves of K13 and the revision rule are staged
 * here with the one statement P3's archive will run.
 */
export async function archive(path: string): Promise<void> {
  await env.DB.prepare(`UPDATE pages SET status = 'archived' WHERE path = ?`).bind(path).run();
}
