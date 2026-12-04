import type { Tx } from '@credalent/db/client';
import { desc, eq, sql } from 'drizzle-orm';
import type { WorkspacePack } from '../application/workspacePacks.ts';
import { pack, packMember, packShare } from './schema.ts';

/** The cross-job list (AIV-P1-219): each pack with its member count and its links by state, newest first. */
export async function listWorkspacePacks(tx: Tx, workspaceId: string, now: Date): Promise<WorkspacePack[]> {
  const at = sql`${now.toISOString()}::timestamptz`;
  const members = tx
    .select({ packId: packMember.packId, count: sql<number>`count(*)::int`.as('count') })
    .from(packMember)
    .where(eq(packMember.workspaceId, workspaceId))
    .groupBy(packMember.packId)
    .as('members');
  // As shareState: revoked wins over expired, and a link expires at its `expires_at`.
  const links = tx
    .select({
      packId: packShare.packId,
      active:
        sql<number>`count(*) filter (where ${packShare.revokedAt} is null and ${packShare.expiresAt} > ${at})::int`.as(
          'active',
        ),
      expired:
        sql<number>`count(*) filter (where ${packShare.revokedAt} is null and ${packShare.expiresAt} <= ${at})::int`.as(
          'expired',
        ),
      revoked: sql<number>`count(*) filter (where ${packShare.revokedAt} is not null)::int`.as('revoked'),
    })
    .from(packShare)
    .where(eq(packShare.workspaceId, workspaceId))
    .groupBy(packShare.packId)
    .as('links');
  const rows = await tx
    .select({
      id: pack.id,
      jobId: pack.jobId,
      name: pack.name,
      status: pack.status,
      preparedAt: pack.preparedAt,
      members: sql<number>`coalesce(${members.count}, 0)`,
      active: sql<number>`coalesce(${links.active}, 0)`,
      expired: sql<number>`coalesce(${links.expired}, 0)`,
      revoked: sql<number>`coalesce(${links.revoked}, 0)`,
    })
    .from(pack)
    .leftJoin(members, eq(members.packId, pack.id))
    .leftJoin(links, eq(links.packId, pack.id))
    .where(eq(pack.workspaceId, workspaceId))
    .orderBy(desc(pack.preparedAt), desc(pack.id));
  return rows.map(({ active, expired, revoked, ...p }) => ({ ...p, links: { active, expired, revoked } }));
}
