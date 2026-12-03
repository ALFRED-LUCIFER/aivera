// pnpm db:seed (AIV-P0-031): the synthetic demo workspace, written through each module's contract, never raw SQL.
import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import type { Db } from '@credalent/db/client';
import { createDecisions } from '@credalent/decisions/composition';
import { createEvidence } from '@credalent/evidence/composition';
import { createIdentity } from '@credalent/identity/composition';
import { createIntake, findApplication, markInterviewStageForSeed } from '@credalent/intake/composition';
import { readModelWriter } from '@credalent/insights/composition';
import { createInterviews } from '@credalent/interviews/composition';
import type { Competency } from '@credalent/jobs';
import { createApprovedRubricReads, createCatalogueReads, createJobs } from '@credalent/jobs/composition';
import type { WorkspaceContext } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import {
  CANDIDATES,
  EVIDENCE,
  PACK,
  HIRING_OWNERS,
  INDUSTRY_JOBS,
  industryRubric,
  INTERVIEWS,
  JOBS,
  RECRUITER,
  WORKSPACE,
  type CastCandidate,
  type CastCompetency,
  type CastUser,
} from './cast.ts';
import { adminSubject, parseAdminEmails } from './admins.ts';
import { COHORTS, DECIDED_PACKS, historyId, INTERVIEW_HISTORY } from './history.ts';

export { parseAdminEmails, SeedAdminEmailInvalid } from './admins.ts';

/** The cast's sign-in method: no real issuer, so no one can sign in as a seeded user. */
// Kept after the Credalent rename: seeded identities on dev are keyed by this issuer; a new one would duplicate them.
export const SEED_ISSUER = 'https://seed.aivera.example';

/** The APP_ENV values that hold synthetic data only (apps/web/src/server/env.ts); anything else, unset too, is refused. */
const SYNTHETIC_ENVS = ['local', 'dev', 'test'];

// AIV-P2-089: the demo is assessed and its pack prepared on the cast's own dates, so a reseed writes the same timeline.
const assessedAt = () => new Date(PACK.assessedAt);
const preparedAt = () => new Date(PACK.preparedAt);

export class SeedRefused extends Error {
  constructor() {
    super('Seeding is not allowed in production');
    this.name = 'SeedRefused';
  }
}

/**
 * Seeds the demo workspace, or tops it up: running it again adds and changes nothing. `reset` first purges the demo
 * workspace (the recruiter's active workspace), which each module refuses unless it is flagged synthetic.
 * `now` sets the day the demo interviews count from. Returns the demo workspace id.
 */
export async function seedDemo(
  db: Db,
  {
    appEnv,
    reset = false,
    now = new Date(),
    adminEmails,
  }: { appEnv: string | undefined; reset?: boolean; now?: Date; adminEmails?: string | undefined },
) {
  // shortcut: trusts APP_ENV, not the database; APP_ENV=local against a pilot DATABASE_URL would add (never purge) a
  // synthetic workspace there. Check the server's environment marker once databases carry one.
  if (!SYNTHETIC_ENVS.includes(appEnv ?? '')) throw new SeedRefused();
  // AIV-P0-931: validated before anything is written.
  const admins = parseAdminEmails(adminEmails);
  const identity = createIdentity(db, { trustedIssuer: SEED_ISSUER });
  const audit = createAudit(db);
  const workspaces = createWorkspaces(db, audit);
  const candidates = createCandidates(workspaces);
  const jobs = createJobs(workspaces, audit);
  const evidence = createEvidence(workspaces, audit);
  const { approvedRubric } = createApprovedRubricReads();
  const intake = createIntake(workspaces, candidates, jobs, displayNamesInWorkspace, audit, () => now);
  const interviews = createInterviews(workspaces, jobs, approvedRubric, findApplication, () => now);
  // Links audited on the assessment's date, so the log reads links before the scores they make.
  const linkEvidence = createEvidence(workspaces, createAudit(db, assessedAt));
  const assessment = createAssessment(workspaces, createAudit(db, assessedAt), jobs, assessedAt);
  const decisions = createDecisions(workspaces, jobs, assessment, createAudit(db, preparedAt), preparedAt);
  const userId = async (u: CastUser) =>
    (
      await identity.upsertUserFromIdToken({
        issuer: SEED_ISSUER,
        subject: u.key,
        email: u.email,
        emailVerified: true,
        displayName: u.displayName,
      })
    ).id;

  const recruiter = await userId(RECRUITER);
  const session = { userId: recruiter };
  // shortcut: the demo is the recruiter's active workspace, so two seeds started at once can create two; find it by the synthetic
  // flag under a lock if concurrent seeding ever matters.
  let workspaceId = await workspaces.activeWorkspace(recruiter);
  if (workspaceId && reset) {
    await workspaces.withWorkspace(session, workspaceId, async (ctx) => {
      // Packs, scores, interviews and applications first: no foreign key across modules would stop them outliving their
      // people and jobs.
      await decisions.purgeSyntheticPacks(ctx);
      await assessment.purgeSyntheticAssessments(ctx);
      await interviews.purgeSyntheticInterviews(ctx);
      await intake.purgeSyntheticApplications(ctx);
      await evidence.purgeSyntheticEvidence(ctx);
      await candidates.purgeSyntheticPeople(ctx);
      await jobs.purgeSyntheticJobs(ctx);
      await workspaces.purgeSyntheticWorkspace(ctx);
    });
    workspaceId = null;
  }
  workspaceId ??= (await workspaces.createWorkspace({ ...WORKSPACE, creatorUserId: recruiter })).id;

  // Read before the transaction below: it holds the seed's one connection (cli.ts max: 1), so a read on `db` inside it
  // would wait for a connection that never frees and the seed would hang.
  const catalogue = await createCatalogueReads(db).getPublishedCatalogue();
  const owners = await Promise.all(HIRING_OWNERS.map(userId));
  // ADR-009 point 4: one user per verified email, so a later real sign-in with that email attaches to this user.
  const adminIds = await Promise.all(
    admins.map(
      async (email) =>
        (
          await identity.upsertUserFromIdToken({
            issuer: SEED_ISSUER,
            subject: adminSubject(email),
            email,
            emailVerified: true,
            displayName: null,
          })
        ).id,
    ),
  );
  const ownerOf = (key: string) => owners[HIRING_OWNERS.findIndex((o) => o.key === key)] ?? null;
  const asRecruiter = <T>(fn: (ctx: WorkspaceContext) => Promise<T>) =>
    workspaces.withWorkspace(session, workspaceId, fn);
  const seeded = await asRecruiter(async (ctx) => {
    // First, though audited before the jobs (AGENTS.md 3.6 asks audit last): a job's hiring owner must already be an
    // active member, and gets the job's grant, audited, as the job is saved (AIV-P1-056).
    // AIV-P2-002: each with their title, which the Interviews list and My desk name them by ("CPO, Payments").
    for (const [i, owner] of owners.entries())
      await workspaces.addSyntheticMember(ctx, owner, 'hiring_owner', HIRING_OWNERS[i]?.title);
    // AIV-P0-931: the listed admins, here only because this is the seed's one membership step.
    for (const id of adminIds) await workspaces.addSyntheticMember(ctx, id, 'admin');
    for (const c of CANDIDATES) await candidates.findOrCreatePerson(ctx, personOf(c));
    // AIV-P1-065: a job is found again by its title; each new one gets its draft rubric v1, audited as `job.created`.
    // shortcut: a demo job renamed in the app is seeded again on the next run; match on a seed key if that matters.
    const jobIds = new Map((await jobs.listJobs(ctx)).map((j) => [j.title, j.id]));
    // Added before the design jobs (1 Nov 2026), so the overview's newest five open jobs are the design jobs.
    const earlier = new Date('2026-11-01T08:00:00Z');
    const industryJobs = createJobs(
      workspaces,
      createAudit(db, () => earlier),
      () => earlier,
    );
    for (const job of INDUSTRY_JOBS)
      if (!jobIds.has(job.title)) {
        const created = await industryJobs.createJobWithDraftRubric(ctx, {
          title: job.title,
          jobType: job.jobType,
          team: job.team,
          location: job.location,
          description: job.description,
          hiringOwnerUserId: ownerOf(job.hiringOwner),
          synthetic: true,
          competencies: industryRubric(job, catalogue),
        });
        jobIds.set(job.title, created.job.id);
      }
    return new Set(jobIds.keys());
  });

  // AIV-P1-067: each design job as the design shows it, on the seed clock so a reseed writes the same dates: added
  // on its own date, each rubric version saved and sent by the recruiter and approved by the job's hiring owner, then moved to its stage.
  // shortcut: one transaction per step (the hiring owner approves in their own), so a seed stopped midway leaves a job
  // part-seeded, which a rerun skips; run with --reset then. Resume from the job's state if that ever bites.
  // Only the jobs module's writes and audit entries take this clock; the hiring owner's grant is audited at real time.
  let seedTime = new Date(0);
  const at = (date: string, hour: number) => (seedTime = new Date(`${date}T${String(hour).padStart(2, '0')}:00:00Z`));
  const clock = () => seedTime;
  const designJobs = createJobs(workspaces, createAudit(db, clock), clock);
  for (const job of JOBS.filter((j) => !seeded.has(j.title))) {
    const owner = ownerOf(job.hiringOwner);
    if (!owner) throw new Error(`No hiring owner ${job.hiringOwner}`);
    const versions = [...(job.supersedes ? [job.supersedes] : []), job.rubric];
    // Each job on its own date and hour, so the demo's timeline does not read as one script run.
    const hour = 8 + JOBS.indexOf(job);
    at(job.addedOn, hour);
    const { job: created } = await asRecruiter((ctx) =>
      designJobs.createJobWithDraftRubric(ctx, {
        title: job.title,
        jobType: job.jobType,
        team: job.team,
        location: job.location,
        description: job.description,
        hiringOwnerUserId: owner,
        synthetic: true,
        competencies: rubricOf(versions[0]?.competencies ?? []),
      }),
    );
    for (const { approvedOn, competencies, ...version } of versions) {
      // Version 1 is the draft above, edited in place; a later one starts the next version.
      const saved = await asRecruiter((ctx) =>
        designJobs.saveRubric(ctx, created.id, {
          successStatement: job.successStatement,
          changeNote: 'changeNote' in version ? version.changeNote : null,
          competencies: rubricOf(competencies),
        }),
      );
      if (!approvedOn) break;
      at(approvedOn, hour + 1);
      await asRecruiter((ctx) => designJobs.submitRubric(ctx, saved.id));
      at(approvedOn, hour + 3);
      await workspaces.withWorkspace({ userId: owner }, workspaceId, (ctx) => designJobs.approveRubric(ctx, saved.id));
    }
    await asRecruiter((ctx) => designJobs.changeStage(ctx, created.id, job.stage));
  }

  // AIV-P1-024: the design candidates' Senior AI Engineer evidence; a rerun skips a candidate who has some.
  // AIV-P2-089: then each item linked to the competency the cast names on the approved rubric, at the level the cast
  // records (a CV line stays a claim: linked at its claimed level, it counts zero), each candidate's application to the
  // job, and their assessment, which assess() computes from the links: the seed writes no score. A rerun links at the
  // same levels (nothing audited), finds the applications and stores no new result, since nothing changed.
  await asRecruiter(async (ctx) => {
    const people = new Map((await candidates.listPeople(ctx)).map((p) => [p.displayName, p.id]));
    const jobId = (await jobs.listJobs(ctx)).find((j) => j.title === 'Senior AI Engineer')?.id;
    if (!jobId) throw new Error('No Senior AI Engineer job');
    const rubric = await approvedRubric(ctx.tx, ctx.workspaceId, jobId);
    if (!rubric) throw new Error('The Senior AI Engineer job has no approved rubric');
    const applied = new Set((await intake.listApplicationsForJob(ctx, jobId)).map((a) => a.displayName));
    for (const name of new Set(EVIDENCE.map((e) => e.candidate))) {
      const candidateId = people.get(name);
      const candidate = CANDIDATES.find((c) => c.displayName === name);
      if (!candidateId || !candidate) throw new Error('A design candidate with evidence is missing from the cast');
      if ((await evidence.listEvidenceForCandidate(ctx, candidateId, jobId)).length === 0)
        for (const { source, items } of EVIDENCE.filter((e) => e.candidate === name))
          await evidence.recordEvidence(ctx, {
            candidateId,
            source: {
              kind: source.kind,
              label: source.label,
              url: source.url ?? null,
              blobFileId: null,
              capturedAt: day(source.capturedOn),
              checkedAt: source.checkedOn ? day(source.checkedOn) : null,
              checkMethod: source.checkMethod ?? null,
            },
            items: items.map((i) => ({
              excerpt: i.excerpt,
              excerptSpan: i.excerptSpan ?? null,
              provenance: i.provenance,
              strength: i.strength,
              limit: i.limit,
            })),
            synthetic: true,
          });
      const recorded = await evidence.listEvidenceForCandidate(ctx, candidateId, jobId);
      for (const i of EVIDENCE.filter((e) => e.candidate === name).flatMap((e) => e.items)) {
        const itemId = recorded.find((r) => r.excerpt === i.excerpt)?.id;
        const competencyId = rubric.competencies.find((c) => c.name === i.competency)?.id;
        if (!itemId || !competencyId) throw new Error('A seeded item or its competency is missing');
        await linkEvidence.linkToCompetency(ctx, itemId, { jobId, competencyId, level: i.level }, 'Demo seed');
      }
      // No batch: the worker never reads the arrival, so the demo's applications cost no AI call.
      if (!applied.has(name))
        await intake.receiveApplication(ctx, { jobId, person: personOf(candidate), source: 'linkedin' });
      await assessment.assessCandidate(ctx, {
        candidateId,
        jobId,
        rubric: { versionId: rubric.id, competencies: rubric.competencies },
        evidence: await evidence.listEvidenceForCandidate(ctx, candidateId, jobId),
      });
    }
    // The pack: prepared by the recruiter, nobody decided, no stage moved and nobody contacted (AGENTS.md 1.5).
    if (!(await decisions.listPacks(ctx, jobId)).some((p) => p.name === PACK.name))
      await decisions.createPack(ctx, {
        jobId,
        name: PACK.name,
        members: PACK.members.map((name) => {
          const candidateId = people.get(name);
          if (!candidateId) throw new Error('A pack member is missing from the cast');
          return { candidateId };
        }),
        reason: PACK.reason,
      });
  });

  // AIV-P2-026, AIV-P2-027: every approved job ranked on 10 applicants (history.ts COHORTS), so the value dashboard's
  // coverage and thin evidence read from real assessments. A candidate with no backed competency cites nothing.
  await asRecruiter(async (ctx) => {
    const people = new Map((await candidates.listPeople(ctx)).map((p) => [p.displayName, p.id]));
    const jobIds = new Map((await jobs.listJobs(ctx)).map((j) => [j.title, j.id]));
    for (const cohort of COHORTS) {
      const jobId = jobIds.get(cohort.job);
      const rubric = jobId ? await approvedRubric(ctx.tx, ctx.workspaceId, jobId) : null;
      if (!jobId || !rubric) throw new Error(`The demo job ${cohort.job} has no approved rubric to rank on`);
      const applied = new Set((await intake.listApplicationsForJob(ctx, jobId)).map((a) => a.displayName));
      for (const [i, name] of cohort.candidates.entries()) {
        const candidateId = people.get(name);
        const candidate = CANDIDATES.find((c) => c.displayName === name);
        if (!candidateId || !candidate) throw new Error('A cohort candidate is missing from the cast');
        for (const lacking of Object.keys(cohort.backed))
          if (!rubric.competencies.some((c) => c.name === lacking))
            throw new Error(`The approved rubric of ${cohort.job} lacks ${lacking}: seed with --reset`);
        const backed = rubric.competencies.filter((c) => i < (cohort.backed[c.name] ?? 0));
        // A person who applies to several jobs has work linked to each job's own competencies.
        const linked = (await evidence.listEvidenceForCandidate(ctx, candidateId, jobId)).some((item) =>
          item.competencies.some((l) => rubric.competencies.some((c) => c.id === l.competencyId)),
        );
        if (backed.length > 0 && !linked)
          await linkEvidence.recordEvidence(ctx, {
            candidateId,
            source: {
              kind: 'repository',
              label: 'Work sample',
              url: `https://code.credalent.example/${candidateId}/${jobId}`,
              blobFileId: null,
              capturedAt: day('2026-11-10'),
              checkedAt: null,
              checkMethod: null,
            },
            items: backed.map((c) => ({
              excerpt: `A synthetic work sample for ${c.name}.`,
              excerptSpan: null,
              provenance: 'submitted' as const,
              strength: 'medium' as const,
              limit: 'Synthetic demo evidence: inspectable, not yet confirmed by a second source.',
              competencies: [{ jobId, competencyId: c.id, level: 1 }],
            })),
            synthetic: true,
          });
        // No batch: the worker never reads the arrival, so the demo's applications cost no AI call.
        if (!applied.has(name))
          await intake.receiveApplication(ctx, { jobId, person: personOf(candidate), source: 'linkedin' });
        await assessment.assessCandidate(ctx, {
          candidateId,
          jobId,
          rubric: { versionId: rubric.id, competencies: rubric.competencies },
          evidence: await evidence.listEvidenceForCandidate(ctx, candidateId, jobId),
        });
      }
    }
  });

  // AIV-P2-001: the Interviews artboard's five ongoing interviews, each on its candidate's application to the job. A
  // rerun skips an application that has an interview.
  // shortcut: a cancelled interview is in neither list, so its application would get a second one; nothing cancels yet.
  const ongoing: { interviewId: string; jobId: string; applicationId: string; byHiringOwner: boolean }[] = [];
  await asRecruiter(async (ctx) => {
    const jobIds = new Map((await jobs.listJobs(ctx)).map((j) => [j.title, j.id]));
    const planned = new Map(
      [
        ...(await interviews.listInterviews(ctx, 'ongoing')),
        ...(await interviews.listInterviews(ctx, 'completed')),
      ].map((i) => [i.applicationId, i.id]),
    );
    for (const i of INTERVIEWS) {
      const jobId = jobIds.get(i.job);
      const candidate = CANDIDATES.find((c) => c.displayName === i.candidate);
      if (!jobId || !candidate) throw new Error('A demo interview names a job or candidate the cast lacks');
      const rubric = await approvedRubric(ctx.tx, ctx.workspaceId, jobId);
      if (!rubric) throw new Error(`The demo job ${i.job} has no approved rubric to interview on`);
      const interviewerUserId = i.interviewer ? ownerOf(i.interviewer) : recruiter;
      if (!interviewerUserId) throw new Error(`No hiring owner ${i.interviewer}`);
      const applied = (await intake.listApplicationsForJob(ctx, jobId)).find((a) => a.displayName === i.candidate);
      // No batch: the worker never reads the arrival, so the demo's applications cost no AI call.
      const applicationId: string =
        applied?.applicationId ??
        (await intake.receiveApplication(ctx, { jobId, person: personOf(candidate), source: 'linkedin' }))
          .applicationId;
      let interviewId = planned.get(applicationId);
      if (!interviewId) {
        ({ interviewId } = await interviews.createInterview(ctx, {
          applicationId,
          round: i.round,
          interviewerUserId,
          scheduledAt: new Date(`${gulfDay(now, i.day)}T${i.time}:00+04:00`),
          competencyIds: i.competencies.map((name) => {
            const found = rubric.competencies.find((c) => c.name === name);
            if (!found) throw new Error(`No competency ${name} in the approved rubric`);
            return found.id;
          }),
        }));
      }
      const owns = i.interviewer !== undefined && i.interviewer === JOBS.find((j) => j.title === i.job)?.hiringOwner;
      ongoing.push({ interviewId, jobId, applicationId, byHiringOwner: owns });
      // As choosing for interview would (AIV-P1-114): the stage and its audit entry, so the demo ranking never offers to
      // choose them twice. It also repairs a workspace seeded before; once at `interview`, a rerun moves nothing.
      const from = applied?.stage ?? 'new';
      if (from !== 'interview' && (await markInterviewStageForSeed(ctx.tx, ctx.workspaceId, applicationId, from)))
        await audit.record(
          { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } },
          {
            action: 'application.stage_changed',
            subject: { type: 'application', id: applicationId },
            note: 'Demo seed',
            before: { stage: from },
            after: { stage: 'interview', jobId, interviewId },
          },
        );
    }
  });

  // AIV-P2-026: four decision packs prepared by the recruiter, each decided by its job's hiring owner on its own date
  // (each module's clock), one transaction per step as above. A rerun finds the packs and decides none twice.
  const on = (iso: string) => {
    const date = new Date(iso);
    return createDecisions(
      workspaces,
      jobs,
      assessment,
      createAudit(db, () => date),
      () => date,
    );
  };
  const packIds = new Map<string, string>();
  const decisionOf = new Map<string, Map<string, 'advance' | 'do_not_advance'>>();
  await asRecruiter(async (ctx) => {
    const people = new Map((await candidates.listPeople(ctx)).map((p) => [p.displayName, p.id]));
    const jobIds = new Map((await jobs.listJobs(ctx)).map((j) => [j.title, j.id]));
    for (const p of DECIDED_PACKS) {
      const jobId = jobIds.get(p.job);
      if (!jobId) throw new Error(`No demo job ${p.job}`);
      const members = p.members.map((m) => ({ name: m.name, candidateId: people.get(m.name), decision: m.decision }));
      for (const m of members) if (!m.candidateId) throw new Error('A pack member is missing from the cast');
      decisionOf.set(p.name, new Map(members.map((m) => [m.candidateId ?? '', m.decision])));
      const found = (await decisions.listPacks(ctx, jobId)).find((x) => x.name === p.name);
      packIds.set(
        p.name,
        found?.id ??
          (
            await on(p.readyAt).createPack(ctx, {
              jobId,
              name: p.name,
              members: members.map(({ candidateId }) => {
                if (!candidateId) throw new Error('A pack member is missing from the cast');
                return { candidateId };
              }),
              reason: 'Demo seed: a shortlist decided before the demo.',
            })
          ).packId,
      );
    }
  });
  for (const p of DECIDED_PACKS) {
    const owner = ownerOf(JOBS.find((j) => j.title === p.job)?.hiringOwner ?? '');
    const packId = packIds.get(p.name);
    const decided = decisionOf.get(p.name);
    if (!owner || !packId || !decided) throw new Error(`No hiring owner or pack for ${p.job}`);
    await workspaces.withWorkspace({ userId: owner }, workspaceId, async (ctx) => {
      if ((await on(p.decidedAt).getPack(ctx, packId))?.status !== 'ready') return;
      await on(p.decidedAt).recordDecisions(ctx, {
        packId,
        decisions: [...decided].map(([candidateId, decision]) => ({
          candidateId,
          decision,
          note: 'Demo seed: decided by the hiring owner.',
        })),
      });
    });
  }

  // AIV-P2-026: the insights read models, which the worker's consumers keep from events and nothing backfills: the
  // packs made ready and their decisions as the demo holds them, the ongoing interviews, and the interview history of
  // history.ts. Each write is idempotent on its key, so the worker relaying these same events later changes nothing.
  // shortcut: --reset leaves the old workspace's insights rows under its old id (no reader reaches them); purge them
  // with the other synthetic data if insights ever lists across workspaces.
  await asRecruiter(async (ctx) => {
    const write = readModelWriter(ctx.tx);
    const jobIds = new Map((await jobs.listJobs(ctx)).map((j) => [j.title, j.id]));
    const ready = [...DECIDED_PACKS, { job: 'Senior AI Engineer', name: PACK.name, readyAt: PACK.preparedAt }];
    for (const r of ready) {
      const jobId = jobIds.get(r.job);
      const packId = jobId && (await decisions.listPacks(ctx, jobId)).find((x) => x.name === r.name)?.id;
      if (!jobId || !packId) throw new Error('A demo pack is missing');
      await write.packReady({ workspaceId: ctx.workspaceId, packId, jobId, readyAt: new Date(r.readyAt) });
      const recorded = (await decisions.getPack(ctx, packId))?.decisions ?? [];
      await write.shortlistDecided(
        recorded.map((d) => ({
          workspaceId: ctx.workspaceId,
          packId,
          candidateId: d.candidateId,
          jobId,
          accepted: d.decision === 'advance',
          held: d.decision === 'hold',
          decidedAt: d.decidedAt,
        })),
      );
    }
    for (const o of ongoing)
      await write.interviewScheduled(ctx.workspaceId, o.interviewId, o.jobId, {
        applicationId: o.applicationId,
        byHiringOwner: o.byHiringOwner,
      });
    const heldAt = new Date(INTERVIEW_HISTORY.heldAt);
    for (let k = 0; k < INTERVIEW_HISTORY.applications; k++) {
      const jobId = jobIds.get(INTERVIEW_HISTORY.jobs[k % INTERVIEW_HISTORY.jobs.length] ?? '');
      if (!jobId) throw new Error('A history job is missing from the demo');
      const applicationId = historyId(1, k);
      // One round by the recruiter, then the hiring owner's: 3 for the first applications, 2 for the rest.
      const rounds = 1 + (k < INTERVIEW_HISTORY.ownerThree ? 3 : 2);
      for (let round = 0; round < rounds; round++)
        await write.interviewCompleted(ctx.workspaceId, historyId(2, k * 10 + round), jobId, heldAt, {
          applicationId,
          byHiringOwner: round > 0,
        });
    }
  });
  return workspaceId;
}

/** The Gulf (UTC+4) calendar date `days` from `now`, as YYYY-MM-DD. */
const gulfDay = (now: Date, days: number) =>
  new Date(now.getTime() + (4 + 24 * days) * 3_600_000).toISOString().slice(0, 10);

const personOf = (c: CastCandidate) => ({
  displayName: c.displayName,
  identifiers: [
    { type: 'email' as const, value: c.email },
    { type: 'phone' as const, value: c.phone },
  ],
  location: c.location,
  synthetic: c.synthetic,
});

const day = (date: string) => new Date(`${date}T08:00:00Z`);

/** The cast's competencies as rubric rows: from the description, or suggested by Credalent and accepted. */
function rubricOf(competencies: CastCompetency[]): Competency[] {
  return competencies.map((c) => ({
    name: c.name,
    evidenceExpected: c.evidence,
    weightPercent: c.weight,
    levelNeeded: c.level,
    type: c.type,
    origin: c.suggested ? 'suggested_by_aivera' : 'from_description',
  }));
}
