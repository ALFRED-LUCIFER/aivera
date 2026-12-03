import type { Tx } from '@credalent/db/client';
import { and, desc, eq } from 'drizzle-orm';
import type { PublicJob, PublicJobLookup } from '../domain/public-job.ts';
import { publicJob } from './schema.ts';

// Only the columns aivera_public is granted (grants.sql): selecting workspace_id or job_id would be refused.
const columns = {
  slug: publicJob.slug,
  title: publicJob.title,
  jobType: publicJob.jobType,
  descriptor: publicJob.descriptor,
  location: publicJob.location,
  payMinMinor: publicJob.payMinMinor,
  payMaxMinor: publicJob.payMaxMinor,
  payCurrency: publicJob.payCurrency,
  competencies: publicJob.competencies,
  postedAt: publicJob.postedAt,
};

type Row = { [K in keyof typeof columns]: (typeof publicJob.$inferSelect)[K] };

const toPublicJob = ({ payMinMinor, payMaxMinor, payCurrency, ...row }: Row): PublicJob => ({
  ...row,
  payBand:
    payMinMinor !== null && payMaxMinor !== null && payCurrency !== null
      ? { minMinor: payMinMinor, maxMinor: payMaxMinor, currency: payCurrency }
      : null,
});

/** Every open job of a workspace that is not suspended, newest first. `tx` runs as aivera_public (composition.ts). */
export const listOpen = async (tx: Tx): Promise<PublicJob[]> =>
  (
    await tx
      .select(columns)
      .from(publicJob)
      .where(and(eq(publicJob.open, true), eq(publicJob.paused, false)))
      .orderBy(desc(publicJob.postedAt), publicJob.slug)
  ).map(toPublicJob);

/**
 * The job at this slug, open or no longer open (a suspended workspace's job reads as no longer open); null when no job
 * ever had it. `tx` runs as aivera_public.
 */
export async function findBySlug(tx: Tx, slug: string): Promise<PublicJobLookup> {
  const [row] = await tx
    .select({ ...columns, open: publicJob.open, paused: publicJob.paused })
    .from(publicJob)
    .where(eq(publicJob.slug, slug));
  if (!row) return null;
  const { open, paused, ...listing } = row;
  return open && !paused ? { open: true, job: toPublicJob(listing) } : { open: false };
}

/** The workspace of an open job at this slug, or null. `tx` runs as aivera_public, which may read this column only for this. */
export async function workspaceOfOpenSlug(tx: Tx, slug: string): Promise<string | null> {
  const [row] = await tx
    .select({ workspaceId: publicJob.workspaceId })
    .from(publicJob)
    .where(and(eq(publicJob.slug, slug), eq(publicJob.open, true), eq(publicJob.paused, false)));
  return row?.workspaceId ?? null;
}

/** The job's id and title for an open slug, in the workspace's scoped transaction (the tenant policy). */
export async function findApplyJob(
  tx: Tx,
  workspaceId: string,
  slug: string,
): Promise<{ jobId: string; title: string } | null> {
  const [row] = await tx
    .select({ jobId: publicJob.jobId, title: publicJob.title })
    .from(publicJob)
    .where(
      and(
        eq(publicJob.workspaceId, workspaceId),
        eq(publicJob.slug, slug),
        eq(publicJob.open, true),
        eq(publicJob.paused, false),
      ),
    );
  return row ?? null;
}
