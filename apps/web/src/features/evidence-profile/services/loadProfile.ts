import { UNNAMED_APPLICANT } from '@credalent/candidates';
import type { EvidenceItemView } from '@credalent/evidence';
import { JOB_SCOPED_ROLES, type WorkspaceContext } from '@credalent/workspaces';
import { z } from 'zod';
import { getAssessment } from '@/server/assessment';
import { getEvidence } from '@/server/evidence';
import { getFiles } from '@/server/files';
import { getIntake } from '@/server/intake';
import { getApprovedRubricReads, getJobs } from '@/server/jobs';
import { getCandidates } from '@/server/people';
import { glanceStatus } from '@/features/ranking/domain/glance.ts';
import { clientName, inActiveWorkspace } from '@/server/workspace';
import { cvFacts } from '../domain/cvFacts.ts';
import { cvView } from '../domain/cvStatus.ts';
import { duplicateNotes, type DuplicateNote } from '../domain/duplicates.ts';
import { evidenceCards, sourceNotes, type SourceNoteView } from '../domain/evidenceCards.ts';
import { needRows } from '../domain/needs.ts';
import type { Fit, ProfileData } from '../domain/profile.ts';

const ids = z.object({ candidateId: z.uuid(), jobId: z.uuid() });

/** The evidence read that holds each kind of source's "Unusual content in this source" notes. */
const NOTE_READS = { cv: 'getCvParse', document: 'getDocumentRead', shipped_product: 'getLinkRead' } as const;

// shortcut: one read per CV, document and link source; add a notes-by-candidate read to evidence if a candidate ever
// carries dozens of them.
async function notesOf(ctx: WorkspaceContext, evidence: readonly EvidenceItemView[]): Promise<SourceNoteView[]> {
  const sources = new Map(evidence.map((item) => [item.source.id, item.source]));
  const notes: SourceNoteView[] = [];
  for (const source of sources.values()) {
    if (!(source.kind in NOTE_READS)) continue;
    const read = await getEvidence()[NOTE_READS[source.kind as keyof typeof NOTE_READS]](ctx, source.id);
    notes.push(...sourceNotes(source, read?.notes ?? [], notes.length));
  }
  return notes;
}

/**
 * "Also submitted by another applicant" (AIV-P1-133): the candidate's flags, each citing the other applicant's source by
 * kind, label, name and date; linked to their profile when `applied` (this job's applicants, by person id, with their
 * names) holds them. The caller reads it for admins and recruiters only, and evidence and candidates refuse anyone else.
 */
async function duplicatesOf(
  ctx: WorkspaceContext,
  candidateId: string,
  jobId: string,
  applied: ReadonlyMap<string, string | null>,
): Promise<Map<string, DuplicateNote[]>> {
  const flags = await getEvidence().listDuplicateFlags(ctx, candidateId);
  if (!flags.length) return new Map();
  const described = await getEvidence().describeSources(
    ctx,
    flags.map((f) => (f.candidateId === candidateId ? f.otherSourceId : f.sourceId)),
  );
  // An applicant of this job is named from its list; anyone else from the candidates module.
  const names = new Map(applied);
  const others = [...new Set(described.map((s) => s.candidateId))].filter((id) => !names.has(id));
  const people = await Promise.all(others.map((id) => getCandidates().getPerson(ctx, id)));
  others.forEach((id, i) => names.set(id, people[i]?.displayName ?? null));
  return duplicateNotes(candidateId, jobId, flags, described, names, new Set(applied.keys()));
}

/**
 * A candidate's evidence profile for one job (AIV-P1-043, AIV-P1-044, AIV-P1-045): who they are, where the application stands, the
 * fit, why they rank there, and what each competency's score rests on. 'forbidden' when a job-scoped member (hiring
 * owner, interviewer) is not granted the job; 'notFound' for a job or candidate the workspace does not have, a
 * candidate who did not apply to the job, or a malformed id: none says whether the record exists elsewhere. Null with
 * no workspace. Intake, assessment and evidence check `candidate.view` on the job themselves; a refusal there renders
 * the 403 page (`inActiveWorkspace`). A hiring owner or interviewer granted the job reads the cited excerpts and the
 * sources' names, never a link to an uploaded file nor the "Unusual content" quotes (AGENTS.md 1.9).
 */
// shortcut: the explanation loads with the page, so the first view of a new snapshot waits for the model (cached after,
// AIV-P1-033); stream it under Suspense if pilot recruiters wait on it.
export async function loadProfile(
  candidateId: string,
  jobId: string | undefined,
): Promise<ProfileData | 'notFound' | 'forbidden' | null> {
  const parsed = ids.safeParse({ candidateId, jobId });
  if (!parsed.success) return 'notFound';
  const job = parsed.data.jobId;
  const result = await inActiveWorkspace(async (ctx): Promise<ProfileData | 'notFound' | 'forbidden'> => {
    const found = await getJobs().getJob(ctx, job);
    // Row-level security hides an ungranted job, so a job-scoped member learns nothing about a job they cannot see.
    if (!found) return JOB_SCOPED_ROLES.includes(ctx.role) ? 'forbidden' : 'notFound';
    // shortcut: reads the job's whole applicant list to find one; add a single-application read to intake past ~500.
    const applicants = await getIntake().listApplicationsForJob(ctx, job);
    const applicant = applicants.find((a) => a.personId === candidateId);
    // Not an applicant of this job (or another workspace's person): nothing about them is read.
    if (!applicant) return 'notFound';
    const ranking = await getAssessment().listRanking(ctx, job);
    // SAFETY: raw candidate files and the quotes of unusual content are for admins and recruiters (AGENTS.md 1.9); the
    // evidence and files modules refuse a job-scoped member too.
    const seesFiles = !JOB_SCOPED_ROLES.includes(ctx.role);
    // Where the CV is (AIV-P1-165 §7), and its file name while no name is read from it; on screen only (AGENTS.md 1.2).
    const [status] = await getEvidence().listCvStatuses(ctx, job, [candidateId]);
    const fileId = applicant.displayName === UNNAMED_APPLICANT && seesFiles ? status?.cv?.fileId : null;
    const fileName = (fileId && (await getFiles()?.files.fileNames(ctx, [fileId]))?.get(fileId)) || null;
    const uncitedLinkCount = (await getEvidence().getEvidenceMapping(ctx, candidateId, job))?.uncitedLinkCount ?? 0;
    const listedProfiles = await getEvidence().listListedProfiles(ctx, candidateId, job);
    const base = {
      jobId: job,
      jobTitle: found.title,
      client: await clientName(ctx, found.clientId),
      name: applicant.displayName,
      stage: applicant.stage,
      fileName,
      // Decided here from the member's role, not in the browser (AGENTS.md 1.3); the candidates module checks it again.
      canRename: seesFiles,
      canRequestEvidence: seesFiles,
      // As `ai_feedback.record` allows: everyone on the job but interviewers; the assessment module checks it again.
      canRateAi: ctx.role !== 'interviewer',
      uncitedLinkCount,
      listedProfiles: listedProfiles.map((claim) => (seesFiles ? claim : { ...claim, login: null })),
    };
    const none = { resultId: null, explanation: null, competencies: [], needs: [], notes: [], cvFacts: null };
    const cv = (rubricApproved: boolean) => (status ? cvView(status, { jobId: job, rubricApproved }, seesFiles) : null);
    if (ranking.status === 'awaiting_rubric')
      return { ...base, fit: { status: 'awaiting_rubric' }, ...none, cv: cv(false) };
    const row = ranking.rows.find((r) => r.candidateId === candidateId);
    if (!row) return { ...base, fit: { status: 'not_scored' }, ...none, cv: cv(true) };
    const latest = await getAssessment().getLatestAssessment(ctx, candidateId, job);
    const explanation = await getAssessment().explainRanking(ctx, candidateId, job);
    // The ranking row is the latest result on the approved version; a result on another version names no claims and
    // cites no evidence here.
    const results = latest?.rubricVersionId === ranking.rubricVersionId ? latest.competencies : [];
    // Not authorised itself: `getJob` and `listRanking` above authorised this job for the member (as loadRanking does).
    const rubric = await getApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, job);
    const names = new Map(
      rubric?.id === ranking.rubricVersionId ? rubric.competencies.map((c) => [c.id, c.name] as const) : [],
    );
    const evidence = await getEvidence().listEvidenceForCandidate(ctx, candidateId, job);
    // SAFETY: a flag names another applicant, who may be on a job a hiring owner or interviewer is not granted
    // (AGENTS.md 1.3, 1.9): read for admins and recruiters only.
    const duplicates = seesFiles
      ? await duplicatesOf(ctx, candidateId, job, new Map(applicants.map((a) => [a.personId, a.displayName] as const)))
      : undefined;
    const fit: Fit = {
      status: 'scored',
      rank: row.rank,
      backedScore: row.backedScore,
      upperBound: row.upperBound,
      meetsNeed: row.meetsNeed,
      competencyCount: row.competencyCount,
      ranked: ranking.rows.length,
      openClaims: results.filter((c) => c.claimedLevel > c.proven.level).length,
      // From the rows `listRanking` authorised above: the same rule and rows as the ranking's own line.
      glance: glanceStatus(row, ranking.rows),
    };
    return {
      ...base,
      fit,
      resultId: latest?.rubricVersionId === ranking.rubricVersionId ? latest.id : null,
      explanation: explanation && { source: explanation.source, statements: explanation.statements },
      // With no storage account no file can be opened, so no file link is drawn.
      competencies: evidenceCards(results, names, evidence, seesFiles && getFiles() !== null, duplicates),
      needs: needRows(results, names, evidence),
      notes: seesFiles ? await notesOf(ctx, evidence) : [],
      // From the evidence already read above; a job-scoped member gets the count, not the CV's lines (AGENTS.md 1.9).
      cvFacts: cvFacts(evidence, seesFiles),
      cv: null,
    };
  });
  return result && result.value;
}
