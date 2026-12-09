import { env } from 'cloudflare:workers';

/**
 * Test-only K1 exception (like `test/setup.ts`): the store has no archive path
 * reachable before something exists to archive, and P4 owns the git sync write,
 * so the archived and `repo` halves of the visibility rules are staged here with
 * the one statement each real path will run.
 */
export async function archive(path: string): Promise<void> {
  await env.DB.prepare(`UPDATE pages SET status = 'archived' WHERE path = ?`).bind(path).run();
}

/** Stage a page as synced from git (P4 writes this in the cron reconcile). */
export async function asRepo(path: string): Promise<void> {
  await env.DB.prepare(`UPDATE pages SET source = 'repo', origin_repo = 'acme/docs' WHERE path = ?`).bind(path).run();
}
