import type { Tx } from '@credalent/db/client';
import { uuidv7 } from '@credalent/db/uuidv7';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { IntakeStore } from '../application/applications.ts';
import type { SheetStore } from '../application/sheetImports.ts';
import type { UploadLinkStore } from '../application/uploadLinks.ts';
import { assertMayMove, NOT_YET_ASSESSED, type Source, type Stage } from '../domain/application.ts';
import { application, applicationSource, importBatch, sheetImport, uploadLink } from './schema.ts';

/**
 * The intake store over a workspace-scoped transaction. The `workspace_id` filter here is the first layer; row-level
 * security on the transaction's `app.workspace_id` is the second (ADR-005).
 */
export function intakeStore(tx: Tx): IntakeStore {
  return {
    async insertOrGetApplication(values) {
      // ON CONFLICT waits for a concurrent insert of the same person and job, so two arrivals at once share one row.
      const [inserted] = await tx
        .insert(application)
        .values(values)
        .onConflictDoNothing({ target: [application.workspaceId, application.personId, application.jobId] })
        .returning();
      if (inserted) return inserted;
      const [existing] = await tx
        .select()
        .from(application)
        .where(
          and(
            eq(application.workspaceId, values.workspaceId),
            eq(application.personId, values.personId),
            eq(application.jobId, values.jobId),
          ),
        );
      if (!existing) throw new Error('application conflict but no application for this person and job');
      return existing;
    },
    async insertSource(values) {
      await tx.insert(applicationSource).values(values);
    },
    async insertBatch(values) {
      // The id is the save's idempotency key: a second confirm of the same save waits for the first, then inserts nothing.
      // The id comes from the browser and the key is global, so a guessed id of another workspace's batch also reads as
      // added: one bit about a random uuid, and only the guesser's own save is refused.
      const inserted = await tx
        .insert(importBatch)
        .values(values)
        .onConflictDoNothing()
        .returning({ id: importBatch.id });
      return inserted.length > 0;
    },
    listForPeople(workspaceId, personIds) {
      if (personIds.length === 0) return Promise.resolve([]);
      return tx
        .select({
          personId: application.personId,
          jobId: application.jobId,
          submittedToClientAt: application.submittedToClientAt,
        })
        .from(application)
        .where(and(eq(application.workspaceId, workspaceId), inArray(application.personId, personIds)))
        .orderBy(asc(application.receivedAt), asc(application.id));
    },
    async findSourceByApplyKey(workspaceId, applyKey) {
      const [row] = await tx
        .select({ id: applicationSource.id })
        .from(applicationSource)
        .where(and(eq(applicationSource.workspaceId, workspaceId), eq(applicationSource.applyKey, applyKey)));
      return row ?? null;
    },
    async hasCareersSource(workspaceId, applicationId) {
      const [row] = await tx
        .select({ id: applicationSource.id })
        .from(applicationSource)
        .where(
          and(
            eq(applicationSource.workspaceId, workspaceId),
            eq(applicationSource.applicationId, applicationId),
            eq(applicationSource.source, 'careers_page'),
          ),
        )
        .limit(1);
      return row !== undefined;
    },
    async hasApplicantConsent(workspaceId, applicationId) {
      const [row] = await tx
        .select({ id: applicationSource.id })
        .from(applicationSource)
        .where(
          and(
            eq(applicationSource.workspaceId, workspaceId),
            eq(applicationSource.applicationId, applicationId),
            eq(applicationSource.applicantConsented, true),
          ),
        )
        .limit(1);
      return row !== undefined;
    },
    async batchOfApplication(workspaceId, applicationId) {
      const [row] = await tx
        .select({ batchId: applicationSource.batchId })
        .from(applicationSource)
        .where(
          and(
            eq(applicationSource.workspaceId, workspaceId),
            eq(applicationSource.applicationId, applicationId),
            isNotNull(applicationSource.batchId),
          ),
        )
        .orderBy(asc(applicationSource.receivedAt), asc(applicationSource.id))
        .limit(1);
      return row?.batchId ?? null;
    },
    async findSource(workspaceId, sourceId) {
      const [row] = await tx
        .select({
          personId: application.personId,
          links: applicationSource.links,
          githubLogin: applicationSource.githubLogin,
          fileIds: applicationSource.fileIds,
          batchId: applicationSource.batchId,
          consented: applicationSource.applicantConsented,
        })
        .from(applicationSource)
        .innerJoin(
          application,
          and(
            eq(application.workspaceId, applicationSource.workspaceId),
            eq(application.id, applicationSource.applicationId),
          ),
        )
        .where(and(eq(applicationSource.workspaceId, workspaceId), eq(applicationSource.id, sourceId)));
      return row ?? null;
    },
    async findApplication(workspaceId, applicationId) {
      const [row] = await tx
        .select()
        .from(application)
        .where(and(eq(application.workspaceId, workspaceId), eq(application.id, applicationId)));
      return row ?? null;
    },
    async findForPersonAndJob(workspaceId, personId, jobId) {
      const [row] = await tx
        .select()
        .from(application)
        .where(
          and(
            eq(application.workspaceId, workspaceId),
            eq(application.personId, personId),
            eq(application.jobId, jobId),
          ),
        );
      return row ?? null;
    },
    async moveStage(workspaceId, applicationId, from, to, by) {
      assertMayMove(to, by);
      const moved = await tx
        .update(application)
        .set({ stage: to })
        .where(
          and(eq(application.workspaceId, workspaceId), eq(application.id, applicationId), eq(application.stage, from)),
        )
        .returning({ id: application.id });
      return moved.length === 1;
    },
    listForJob(workspaceId, jobId) {
      // One row per application: DISTINCT ON keeps its earliest source.
      return tx
        .selectDistinctOn([application.receivedAt, application.id], {
          applicationId: application.id,
          personId: application.personId,
          stage: application.stage,
          receivedAt: application.receivedAt,
          source: applicationSource.source,
        })
        .from(application)
        .innerJoin(
          applicationSource,
          and(
            eq(applicationSource.workspaceId, application.workspaceId),
            eq(applicationSource.applicationId, application.id),
          ),
        )
        .where(and(eq(application.workspaceId, workspaceId), eq(application.jobId, jobId)))
        .orderBy(
          desc(application.receivedAt),
          desc(application.id),
          asc(applicationSource.receivedAt),
          asc(applicationSource.id),
        );
    },

    async deleteAll(workspaceId) {
      // Sources first: they reference both the application and the batch.
      await tx.delete(applicationSource).where(eq(applicationSource.workspaceId, workspaceId));
      await tx.delete(application).where(eq(application.workspaceId, workspaceId));
      await tx.delete(importBatch).where(eq(importBatch.workspaceId, workspaceId));
      await tx.delete(sheetImport).where(eq(sheetImport.workspaceId, workspaceId));
      await tx.delete(uploadLink).where(eq(uploadLink.workspaceId, workspaceId));
    },
    async listNewForJob(workspaceId, jobId) {
      // The inner join drops an application a duplicate merge emptied (AIV-P1-018), as countForJob does.
      const rows = await tx
        .select({
          applicationId: application.id,
          personId: application.personId,
          submittedToClientAt: application.submittedToClientAt,
          source: applicationSource.source,
          receivedAt: applicationSource.receivedAt,
          cvHash: applicationSource.cvHash,
        })
        .from(application)
        .innerJoin(
          applicationSource,
          and(
            eq(applicationSource.workspaceId, application.workspaceId),
            eq(applicationSource.applicationId, application.id),
          ),
        )
        .where(
          and(
            eq(application.workspaceId, workspaceId),
            eq(application.jobId, jobId),
            inArray(application.stage, [...NOT_YET_ASSESSED]),
          ),
        )
        .orderBy(asc(application.id), asc(applicationSource.receivedAt), asc(applicationSource.id));
      const byApplication = new Map<string, Awaited<ReturnType<IntakeStore['listNewForJob']>>[number]>();
      for (const { source, receivedAt, cvHash, ...app } of rows) {
        const found = byApplication.get(app.applicationId) ?? { ...app, arrivals: [] };
        found.arrivals.push({ source, receivedAt, cvHash });
        byApplication.set(app.applicationId, found);
      }
      return [...byApplication.values()];
    },
    async countForJob(workspaceId, jobId) {
      // The inner join drops only an application a duplicate merge emptied (AIV-P1-018), which no longer counts.
      const [row] = await tx
        .select({ total: sql<number>`count(distinct ${application.id})`.mapWith(Number) })
        .from(application)
        .innerJoin(
          applicationSource,
          and(
            eq(applicationSource.workspaceId, application.workspaceId),
            eq(applicationSource.applicationId, application.id),
          ),
        )
        .where(and(eq(application.workspaceId, workspaceId), eq(application.jobId, jobId)));
      return row?.total ?? 0;
    },
    // shortcut: people are read through the application, so a manual merge after the save counts as merged in it;
    // keep the person each arrival was filed under on the source if recruiters find that confusing.
    async latestBatch(workspaceId, jobId) {
      const [batch] = await tx
        .select({ id: importBatch.id, cvs: importBatch.cvs })
        .from(importBatch)
        .where(and(eq(importBatch.workspaceId, workspaceId), eq(importBatch.jobId, jobId)))
        .orderBy(desc(importBatch.confirmedAt), desc(importBatch.id))
        .limit(1);
      if (!batch) return null;
      const people = await tx
        .selectDistinct({ personId: application.personId })
        .from(applicationSource)
        .innerJoin(
          application,
          and(
            eq(application.workspaceId, applicationSource.workspaceId),
            eq(application.id, applicationSource.applicationId),
          ),
        )
        .where(and(eq(applicationSource.workspaceId, workspaceId), eq(applicationSource.batchId, batch.id)));
      return { cvs: batch.cvs, personIds: people.map((p) => p.personId) };
    },
  };
}

// An application keeps at least one source, except one a duplicate merge emptied into the survivor's application for
// the same job (AIV-P1-018): kept for the undo, it is no longer an application.
const hasSource = sql`exists (select 1 from ${applicationSource} where ${applicationSource.workspaceId} = ${application.workspaceId} and ${applicationSource.applicationId} = ${application.id})`;

/** The jobs a person applied to, for the worker (AIV-P1-027); the workspace filter here, row-level security below. */
export const jobsForCandidate = async (tx: Tx, workspaceId: string, personId: string) =>
  (
    await tx
      .select({ jobId: application.jobId })
      .from(application)
      .where(and(eq(application.workspaceId, workspaceId), eq(application.personId, personId), hasSource))
      // Id order, so the assessment worker takes candidate-and-job locks in one order and never deadlocks (AIV-P1-031).
      .orderBy(application.jobId)
  ).map((r) => r.jobId);

/** An application's person and job, or null for none or one a duplicate merge emptied (AIV-P2-001's interviews). */
export const findApplication = async (tx: Tx, workspaceId: string, applicationId: string) => {
  const [row] = await tx
    .select({ personId: application.personId, jobId: application.jobId })
    .from(application)
    .where(and(eq(application.workspaceId, workspaceId), eq(application.id, applicationId), hasSource));
  return row ?? null;
};

/** The people who applied to a job, for the worker (AIV-P1-027), in id order as above. */
export const candidatesForJob = async (tx: Tx, workspaceId: string, jobId: string) =>
  (
    await tx
      .select({ personId: application.personId })
      .from(application)
      .where(and(eq(application.workspaceId, workspaceId), eq(application.jobId, jobId), hasSource))
      .orderBy(application.personId)
  ).map((r) => r.personId);

/** Whether the person's application to the job was already submitted to a client, for the first pass (AIV-P1-020). */
export const submittedToClient = async (tx: Tx, workspaceId: string, personId: string, jobId: string) =>
  (
    await tx
      .select({ id: application.id })
      .from(application)
      .where(
        and(
          eq(application.workspaceId, workspaceId),
          eq(application.personId, personId),
          eq(application.jobId, jobId),
          isNotNull(application.submittedToClientAt),
        ),
      )
  ).length > 0;

/** What a duplicate merge moved for one person (AIV-P1-018), stored with the merge and read back for its undo. */
const movedSchema = z.strictObject({
  /** Applications now the survivor's. */
  applicationIds: z.array(z.uuid()),
  /** The sources those applications held when they moved; absent on merges stored before it, whose undo moves them whole. */
  applicationSourceIds: z.array(z.uuid()).optional(),
  /** Sources moved into the survivor's application for a job both applied to, each with the application it left. */
  sources: z.array(z.strictObject({ id: z.uuid(), from: z.uuid() })),
});

/**
 * A person's applications for a duplicate merge (AIV-P1-018), in the merge's transaction: listed for its preview, moved
 * to the survivor, and moved back by its undo. When both applied to the same job (one application per person and job),
 * the merged person's sources join the survivor's application and their emptied application is kept for the undo.
 */
export const applicationRecords = {
  async list(tx: Tx, workspaceId: string, personId: string) {
    const rows = await tx
      .select({
        applicationId: application.id,
        jobId: application.jobId,
        stage: application.stage,
        source: applicationSource.source,
      })
      .from(application)
      .innerJoin(
        applicationSource,
        and(
          eq(applicationSource.workspaceId, application.workspaceId),
          eq(applicationSource.applicationId, application.id),
        ),
      )
      .where(and(eq(application.workspaceId, workspaceId), eq(application.personId, personId)))
      .orderBy(asc(application.receivedAt), asc(application.id), asc(applicationSource.receivedAt));
    const byApplication = new Map<string, { jobId: string; stage: Stage; sources: Source[] }>();
    for (const r of rows) {
      const entry = byApplication.get(r.applicationId) ?? { jobId: r.jobId, stage: r.stage, sources: [] };
      if (!entry.sources.includes(r.source)) entry.sources.push(r.source);
      byApplication.set(r.applicationId, entry);
    }
    return [...byApplication.values()];
  },

  async move(tx: Tx, workspaceId: string, fromId: string, toId: string) {
    const ofPerson = (personId: string) =>
      tx
        .select({ id: application.id, jobId: application.jobId })
        .from(application)
        .where(and(eq(application.workspaceId, workspaceId), eq(application.personId, personId)))
        .orderBy(asc(application.id))
        .for('update');
    const survivors = new Map((await ofPerson(toId)).map((a) => [a.jobId, a.id]));
    const moved: z.infer<typeof movedSchema> & { applicationSourceIds: string[] } = {
      applicationIds: [],
      applicationSourceIds: [],
      sources: [],
    };
    for (const app of await ofPerson(fromId)) {
      const into = survivors.get(app.jobId);
      if (!into) {
        await tx
          .update(application)
          .set({ personId: toId })
          .where(and(eq(application.workspaceId, workspaceId), eq(application.id, app.id)));
        moved.applicationIds.push(app.id);
        const held = await tx
          .select({ id: applicationSource.id })
          .from(applicationSource)
          .where(and(eq(applicationSource.workspaceId, workspaceId), eq(applicationSource.applicationId, app.id)));
        moved.applicationSourceIds.push(...held.map((s) => s.id));
        continue;
      }
      const sources = await tx
        .update(applicationSource)
        .set({ applicationId: into })
        .where(and(eq(applicationSource.workspaceId, workspaceId), eq(applicationSource.applicationId, app.id)))
        .returning({ id: applicationSource.id });
      moved.sources.push(...sources.map((s) => ({ id: s.id, from: app.id })));
    }
    return { moved, count: moved.applicationIds.length + new Set(moved.sources.map((s) => s.from)).size };
  },

  /**
   * Moves back exactly what `move` moved. A source that arrived on a moved application after the merge, by either
   * person's identifiers, was filed under the survivor, so it stays theirs: it goes to the survivor's application for
   * that job, made as a new arrival's would be (stage `new`).
   */
  // shortcut: an arrival after the merge by the merged person's own identifiers also stays with the survivor on undo;
  // record the person each arrival matched and split here when recruiters see it (AIV-P1-018 follow-up).
  async restore(tx: Tx, workspaceId: string, fromId: string, toId: string, stored: unknown) {
    const moved = movedSchema.parse(stored);
    const back =
      moved.applicationIds.length === 0
        ? []
        : await tx
            .update(application)
            .set({ personId: fromId })
            .where(
              and(
                eq(application.workspaceId, workspaceId),
                eq(application.personId, toId),
                inArray(application.id, moved.applicationIds),
              ),
            )
            .returning({ id: application.id, jobId: application.jobId });
    const later =
      back.length === 0 || !moved.applicationSourceIds
        ? []
        : await tx
            .select({
              id: applicationSource.id,
              applicationId: applicationSource.applicationId,
              receivedAt: applicationSource.receivedAt,
            })
            .from(applicationSource)
            .where(
              and(
                eq(applicationSource.workspaceId, workspaceId),
                inArray(
                  applicationSource.applicationId,
                  back.map((a) => a.id),
                ),
                notInArray(applicationSource.id, moved.applicationSourceIds),
              ),
            )
            .orderBy(asc(applicationSource.receivedAt), asc(applicationSource.id));
    for (const source of later) {
      const jobId = back.find((a) => a.id === source.applicationId)?.jobId;
      if (!jobId) continue;
      const theirs = await intakeStore(tx).insertOrGetApplication({
        id: uuidv7(),
        workspaceId,
        personId: toId,
        jobId,
        stage: 'new',
        receivedAt: source.receivedAt,
        submittedToClientAt: null,
      });
      await tx
        .update(applicationSource)
        .set({ applicationId: theirs.id })
        .where(and(eq(applicationSource.workspaceId, workspaceId), eq(applicationSource.id, source.id)));
    }
    for (const { id, from } of moved.sources)
      await tx
        .update(applicationSource)
        .set({ applicationId: from })
        .where(and(eq(applicationSource.workspaceId, workspaceId), eq(applicationSource.id, id)));
  },
};

/** The member's link with this hash, unused and unexpired at `at`. */
const openLink = (workspaceId: string, { userId, tokenHash, at }: { userId: string; tokenHash: string; at: Date }) =>
  and(
    eq(uploadLink.workspaceId, workspaceId),
    eq(uploadLink.tokenHash, tokenHash),
    eq(uploadLink.userId, userId),
    isNull(uploadLink.usedAt),
    gt(uploadLink.expiresAt, at),
  );

/** CV upload links (AIV-P1-231) over a workspace-scoped transaction; filtered by workspace, with RLS the second layer. */
export function uploadLinkStore(tx: Tx): UploadLinkStore {
  return {
    async insert(link) {
      await tx.insert(uploadLink).values(link);
    },
    async findOpen(workspaceId, match) {
      const [row] = await tx.select({ jobId: uploadLink.jobId }).from(uploadLink).where(openLink(workspaceId, match));
      return row?.jobId ?? null;
    },
    async use(workspaceId, match) {
      // One statement: of two concurrent confirms, the second waits on the row lock, then finds it used.
      const [row] = await tx
        .update(uploadLink)
        .set({ usedAt: match.at })
        .where(openLink(workspaceId, match))
        .returning({ jobId: uploadLink.jobId });
      return row?.jobId ?? null;
    },
  };
}

/** Sheet imports (AIV-P1-103) over a workspace-scoped transaction; filtered by workspace, with RLS the second layer. */
export function sheetStore(tx: Tx): SheetStore {
  return {
    async insert(values) {
      await tx.insert(sheetImport).values(values);
    },
    async find(workspaceId, id) {
      const [row] = await tx
        .select()
        .from(sheetImport)
        .where(and(eq(sheetImport.workspaceId, workspaceId), eq(sheetImport.id, id)));
      return row ?? null;
    },
    async move(workspaceId, id, from, change) {
      const moved = await tx
        .update(sheetImport)
        .set(change)
        .where(and(eq(sheetImport.workspaceId, workspaceId), eq(sheetImport.id, id), eq(sheetImport.status, from)))
        .returning({ id: sheetImport.id });
      return moved.length > 0;
    },
  };
}
