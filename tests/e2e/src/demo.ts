import { createAudit } from '@credalent/audit/composition';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { databaseUrl } from '../playwright.config.ts';

export const AP = 'ap@example.com';

/** Runs `fn` in AP's "Demo" workspace (seed.ts), as the app does: row-level security on. */
export async function inDemo<T>(fn: Parameters<typeof withWorkspace<T>>[2]) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const [user] = await db.execute<{ id: string }>(sql`select id from identity."user" where email = ${AP}`);
    const workspaceId = (await createWorkspaces(db, createAudit(db)).activeWorkspace(user?.id ?? '')) ?? '';
    return await withWorkspace(db, workspaceId, fn);
  } finally {
    await db.$client.end();
  }
}
