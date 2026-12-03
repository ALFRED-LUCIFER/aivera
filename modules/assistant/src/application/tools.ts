import type { Source, SourceKind } from '@credalent/ai';
import type { WorkspaceContext } from '@credalent/workspaces';
import { ForbiddenError } from '@credalent/workspaces';
import type { ContextLine, PageContext } from '../domain/context.ts';
import { keyOf, toKeys, type Keyed } from '../domain/keys.ts';

// The assistant's read tools (AIV-P2-028): each wraps module contracts, called with the member's own context, so
// every read runs in the request's workspace-scoped transaction under row-level security and the member's job scope.
// Which tools run is decided by the page, not by the model: the assistant task is one structured call through the AI
// service, which runs no tool loop (ADR-015). Each tool writes its sources with candidates as keys (domain/keys.ts).

export type JobRead = { id: string; title: string; stage: string };
export type RubricRead = {
  id: string;
  version: number;
  competencies: { id: string; name: string; weightPercent: number; levelNeeded: number; type: string }[];
};
export type RankRead = {
  candidateId: string;
  rank: number;
  backedScore: number;
  upperBound: number;
  meetsNeed: number;
  competencyCount: number;
  confidence: string;
  gaps: string[];
  leadItemId: string | null;
};
export type CompetencyRead = { competencyId: string; provenLevel: number; claimedLevel: number };
export type EvidenceRead = {
  id: string;
  candidateId: string;
  excerpt: string;
  limit: string;
  strength: string;
  provenance: string;
  sourceKind: string;
  sourceLabel: string;
};
export type PersonRead = { id: string; name: string; emails: string[]; phones: string[] };
export type InterviewRead = {
  id: string;
  jobId: string;
  candidateId: string;
  round: number;
  status: string;
};
export type PackRead = { id: string; name: string; jobId: string; candidateIds: string[] };
export type DeskJobRead = { id: string; title: string; stage: string; rubric: string; coveragePercent: number | null };

/** The reads the tools need, each through a module contract with the member's context (the composition wires them). */
export type Reads = {
  /** The job if the member may see it (`jobs.getJob`), else null. */
  job(ctx: WorkspaceContext, jobId: string): Promise<JobRead | null>;
  rubric(ctx: WorkspaceContext, jobId: string): Promise<RubricRead | null>;
  /** The job's ranking on its approved rubric, best first; empty before a rubric is approved. */
  ranking(ctx: WorkspaceContext, jobId: string): Promise<RankRead[]>;
  /** The candidate's latest result per competency on the job; null with none. */
  assessment(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<CompetencyRead[] | null>;
  evidence(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<EvidenceRead[]>;
  evidenceItem(ctx: WorkspaceContext, itemId: string): Promise<EvidenceRead | null>;
  /** Every person in the workspace the member may list; only names, emails and phones. */
  people(ctx: WorkspaceContext): Promise<PersonRead[]>;
  person(ctx: WorkspaceContext, personId: string): Promise<PersonRead | null>;
  /** Interviews the member may see: ongoing, or of one candidate on one job (any status). */
  interviews(ctx: WorkspaceContext, of?: { candidateId: string; jobId: string }): Promise<InterviewRead[]>;
  interview(ctx: WorkspaceContext, interviewId: string): Promise<InterviewRead | null>;
  pack(ctx: WorkspaceContext, packId: string): Promise<PackRead | null>;
  deskJobs(ctx: WorkspaceContext): Promise<DeskJobRead[]>;
  /** New applications per open job: the Inbox's people. */
  inbox(ctx: WorkspaceContext): Promise<{ jobId: string; title: string; personIds: string[] }[]>;
};

/** One source and how the answer links to it: a label the recruiter reads and a page in this workspace. */
export type Cited = { label: string; href: string };

/** What the tools gathered for one question: the sources the model may cite, and who the keys stand for. */
export type Gathered = {
  sources: Source[];
  cite: Map<string, Cited>;
  people: Keyed[];
  persons: PersonRead[];
  /** The job the page is about, which a proposed change acts on; null on a page with no job. */
  jobId: string | null;
  ranking: RankRead[];
  /** Every name the member may list, redacted as [PERSON] wherever a key missed it. */
  others: string[];
};

/** At most this many ranked candidates are read for one question: the top, the bottom three and anyone named. */
const RANKED_MAX = 20;
const TOP = 10;
const BOTTOM = 3;
/** At most this many evidence items of one candidate. */
const ITEMS_MAX = 20;

const candidateHref = (candidateId: string, jobId: string) => `/app/candidates/${candidateId}?job=${jobId}`;

// A candidate-written source with nothing to inspect is a claim (AGENTS.md 1.6): sent as `cv`, so the citation
// contract marks what rests on it alone a claim. Interview notes and references keep their own kinds.
const kindOf = (item: Pick<EvidenceRead, 'sourceKind' | 'provenance'>): SourceKind =>
  item.provenance === 'claim'
    ? 'cv'
    : item.sourceKind === 'repository'
      ? 'repo'
      : item.sourceKind === 'cv'
        ? 'cv'
        : item.sourceKind === 'reference_call'
          ? 'reference'
          : item.sourceKind === 'interview_note'
            ? 'interview'
            : 'document';

/** Reads the page's sources; a job, candidate, pack or interview id the member may not see is refused with 403. */
export async function gather(reads: Reads, ctx: WorkspaceContext, context: PageContext, question: string) {
  const out: Gathered = {
    sources: [],
    cite: new Map(),
    people: [],
    persons: [],
    jobId: null,
    ranking: [],
    others: [],
  };
  const add = (source: Source, cited: Cited) => {
    out.sources.push(source);
    out.cite.set(source.id, cited);
  };
  const keyFor = (person: PersonRead) => {
    const found = out.people.find((p) => p.candidateId === person.id);
    if (found) return found.key;
    const keyed = { key: keyOf(out.people.length), candidateId: person.id, name: person.name };
    out.people.push(keyed);
    out.persons.push(person);
    return keyed.key;
  };

  // Every id the page sent is checked before anything is read or sent to the model (Scenario: Context outside my workspace).
  const job = context.jobId ? await reads.job(ctx, context.jobId) : null;
  if (context.jobId && !job) throw new ForbiddenError();
  const interview = context.interviewId ? await reads.interview(ctx, context.interviewId) : null;
  if (context.interviewId && !interview) throw new ForbiddenError();
  const pack = context.packId ? await reads.pack(ctx, context.packId) : null;
  if (context.packId && !pack) throw new ForbiddenError();
  const candidate = context.candidateId ? await reads.person(ctx, context.candidateId) : null;
  if (context.candidateId && !candidate) throw new ForbiddenError();
  let everyone: PersonRead[] | undefined;
  const jobId = job?.id ?? interview?.jobId ?? pack?.jobId ?? null;
  out.jobId = jobId;
  const theJob = job ?? (jobId ? await reads.job(ctx, jobId) : null);
  if (jobId && !theJob) throw new ForbiddenError();

  // getRubric: the approved rubric's competencies and weights (the job's own words, so `job_description`).
  const rubric = theJob && (await reads.rubric(ctx, theJob.id));
  const names = new Map(rubric?.competencies.map((c) => [c.id, c.name]) ?? []);
  if (theJob && rubric)
    add(
      {
        id: `rubric:${rubric.id}`,
        kind: 'job_description',
        text: [
          `Rubric v${rubric.version} for ${theJob.title}:`,
          ...rubric.competencies.map(
            (c) => `${c.name}: weight ${c.weightPercent}%, level needed ${c.levelNeeded} of 5, ${c.type}.`,
          ),
        ].join('\n'),
      },
      { label: `${theJob.title} · scoring guide v${rubric.version}`, href: `/app/jobs/${theJob.id}/rubric` },
    );

  // The single person a candidate or interview page is about, and their evidence (getCandidateAssessment, getEvidence).
  const one = candidate ?? (interview ? await reads.person(ctx, interview.candidateId) : null);
  if (one && theJob) {
    const key = keyFor(one);
    out.ranking = await reads.ranking(ctx, theJob.id);
    const row = out.ranking.find((r) => r.candidateId === one.id);
    const competencies = await reads.assessment(ctx, one.id, theJob.id);
    if (row || competencies)
      add(
        {
          id: `facts:${one.id}`,
          kind: 'document',
          text: [
            ...(row ? [rowLine(key, row, names, out.ranking.length)] : []),
            ...(competencies ?? []).map(
              (c) =>
                `${names.get(c.competencyId) ?? 'A competency'}: proven level ${c.provenLevel}, up to ${c.claimedLevel} if claims hold.`,
            ),
          ].join('\n'),
        },
        { label: `${one.name} · ranking`, href: candidateHref(one.id, theJob.id) },
      );
    for (const item of (await reads.evidence(ctx, one.id, theJob.id)).slice(0, ITEMS_MAX))
      addItem(item, theJob.id, one);
    for (const i of await reads.interviews(ctx, { candidateId: one.id, jobId: theJob.id }))
      add(
        { id: `interview:${i.id}`, kind: 'document', text: `${key}: Round ${i.round} interview, ${i.status}.` },
        { label: `${one.name} · Round ${i.round}`, href: `/app/interviews/${i.id}` },
      );
  } else if (theJob) {
    // getRanking (and getPack): the ranked candidates' facts and the evidence each one's reason cites.
    out.ranking = await reads.ranking(ctx, theJob.id);
    everyone = await reads.people(ctx);
    const byId = new Map(everyone.map((p) => [p.id, p]));
    const named = (row: RankRead) => {
      const name = byId.get(row.candidateId)?.name ?? '';
      return name !== '' && toKeys(question, [{ key: 'C0', candidateId: row.candidateId, name }]) !== question;
    };
    const inPack = pack ? new Set(pack.candidateIds) : null;
    const rows = inPack ? out.ranking.filter((r) => inPack.has(r.candidateId)) : out.ranking;
    const chosen = rows.filter((r, i) => i < TOP || i >= rows.length - BOTTOM || named(r)).slice(0, RANKED_MAX);
    for (const row of chosen) {
      const person = byId.get(row.candidateId);
      if (!person) continue;
      const key = keyFor(person);
      add(
        { id: `facts:${row.candidateId}`, kind: 'document', text: rowLine(key, row, names, out.ranking.length) },
        { label: `${person.name} · ranking`, href: candidateHref(row.candidateId, theJob.id) },
      );
      const lead = row.leadItemId ? await reads.evidenceItem(ctx, row.leadItemId) : null;
      if (lead) addItem(lead, theJob.id, person);
    }
  } else if (context.page === 'interviews') {
    // getInterviews: the member's ongoing interviews.
    everyone = await reads.people(ctx);
    const byId = new Map(everyone.map((p) => [p.id, p]));
    for (const i of await reads.interviews(ctx)) {
      const person = byId.get(i.candidateId);
      if (!person) continue;
      add(
        {
          id: `interview:${i.id}`,
          kind: 'document',
          text: `${keyFor(person)}: Round ${i.round} interview, ${i.status}.`,
        },
        { label: `${person.name} · Round ${i.round}`, href: `/app/interviews/${i.id}` },
      );
    }
  } else if (context.page === 'inbox') {
    for (const j of await reads.inbox(ctx))
      add(
        {
          id: `inbox:${j.jobId}`,
          kind: 'document',
          text: `${j.title}: ${j.personIds.length} new applications not yet assessed.`,
        },
        { label: `${j.title} · Inbox`, href: '/app/inbox' },
      );
  } else {
    // getDeskQueues: every job the member may see, where it stands.
    for (const j of await reads.deskJobs(ctx))
      add(
        {
          id: `job:${j.id}`,
          kind: 'document',
          text: `${j.title}: stage ${j.stage.replaceAll('_', ' ')}, rubric ${j.rubric.replaceAll('_', ' ')}, evidence coverage ${j.coveragePercent === null ? 'not yet available' : `${j.coveragePercent}%`}.`,
        },
        { label: j.title, href: `/app/jobs/${j.id}` },
      );
  }
  // SAFETY: anyone the question names gets a key too, on every page (one with no job reads no people otherwise), and
  // every person the member may list is passed for redaction, so no name reaches the model (ADR-006 point 7).
  // shortcut: every listed name is redacted, so a name part that is also a word ("Grace") becomes [PERSON] in every
  // source and a quote touching it can fail the citation check; narrow to the page's people if pilot answers show it.
  const listed = everyone ?? (await reads.people(ctx));
  for (const person of listed)
    if (toKeys(question, [{ key: 'C0', candidateId: person.id, name: person.name }]) !== question) keyFor(person);
  out.others = listed.map((p) => p.name);
  // Names in evidence text become keys too; anything missed is redacted by @credalent/ai.
  out.sources = out.sources.map((s) => ({ ...s, text: toKeys(s.text, out.people) }));
  return out;

  function addItem(item: EvidenceRead, onJob: string, person: PersonRead) {
    const key = keyFor(person);
    add(
      {
        id: item.id,
        kind: kindOf(item),
        text: `Evidence of ${key} (${item.sourceLabel}): ${item.excerpt}\nStrength ${item.strength}, ${item.provenance.replaceAll('-', ' ')}. Limit: ${item.limit}`,
      },
      { label: `${person.name} · ${item.sourceLabel}`, href: `${candidateHref(person.id, onJob)}#evidence` },
    );
  }
}

function rowLine(key: string, row: RankRead, names: Map<string, string>, of: number) {
  const gaps = row.gaps.map((id) => names.get(id)).filter(Boolean);
  return [
    `${key}: ranked ${row.rank} of ${of}, ${row.backedScore} of 100 backed by evidence, up to ${row.upperBound} if claims hold.`,
    `Meets the need on ${row.meetsNeed} of ${row.competencyCount} competencies; confidence ${row.confidence}.`,
    ...(gaps.length ? [`To check in interview: ${gaps.join(', ')}.`] : []),
  ].join(' ');
}

/** The drawer's context line for the page; the same id checks as `gather`, so a foreign id is refused here too. */
export async function describe(reads: Reads, ctx: WorkspaceContext, context: PageContext): Promise<ContextLine> {
  const line: ContextLine = { page: context.page, title: null, subtitle: null, count: null, number: null };
  const job = context.jobId ? await reads.job(ctx, context.jobId) : null;
  if (context.jobId && !job) throw new ForbiddenError();
  if (context.candidateId) {
    const person = await reads.person(ctx, context.candidateId);
    if (!person) throw new ForbiddenError();
    return { ...line, title: person.name, subtitle: job?.title ?? null };
  }
  if (context.interviewId) {
    const interview = await reads.interview(ctx, context.interviewId);
    if (!interview) throw new ForbiddenError();
    const person = await reads.person(ctx, interview.candidateId);
    return { ...line, title: person?.name ?? null, number: interview.round };
  }
  if (context.packId) {
    const pack = await reads.pack(ctx, context.packId);
    if (!pack) throw new ForbiddenError();
    return { ...line, title: pack.name };
  }
  if (job) {
    if (context.page === 'rubric')
      return { ...line, title: job.title, number: (await reads.rubric(ctx, job.id))?.version ?? null };
    return { ...line, title: job.title, count: (await reads.ranking(ctx, job.id)).length };
  }
  switch (context.page) {
    case 'desk':
    case 'value':
      return { ...line, count: (await reads.deskJobs(ctx)).length };
    case 'jobs':
      return { ...line, count: (await reads.deskJobs(ctx)).filter((j) => j.stage !== 'closed').length };
    case 'inbox':
      return { ...line, count: new Set((await reads.inbox(ctx)).flatMap((j) => j.personIds)).size };
    case 'people':
      return { ...line, count: (await reads.people(ctx)).length };
    case 'interviews':
      return { ...line, count: (await reads.interviews(ctx)).length };
    default:
      return line;
  }
}
