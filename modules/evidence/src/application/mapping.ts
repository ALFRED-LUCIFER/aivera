import { MAX_CALL_SOURCE_CHARS, MAX_SOURCE_CHARS } from '@credalent/ai';
import type { Tx } from '@credalent/db';
import type { WorkspaceContext } from '@credalent/workspaces';
import {
  comparablePairs,
  corroboratedCompetencies,
  pairKey,
  setAside,
  type Comparison,
  type ComparisonMethod,
  type ComparisonOutcome,
  type OriginSource,
  type Resolution,
  type RuleLink,
} from '../domain/corroboration.ts';
import type { EvidenceItem, SourceKind } from '../domain/evidence.ts';
import { isSkillMention } from '../domain/cv.ts';
import { groupOrigins } from '../domain/fingerprint.ts';
import {
  awaitDefence,
  findGaps,
  guardLinks,
  rankChanges,
  settleProvenance,
  sourceText,
  type DiscardReason,
  type EvidenceGap,
  type MapGrade,
  type MappedLink,
  type MapSource,
  type MappingFailureReason,
  linksBySource,
  modelLinksOf,
  sourceFingerprint,
  type ModelLink,
  type RunSource,
  type StoredChange,
} from '../domain/mapping.ts';
import { classifyAuthorship, parseRepositoryUrl } from '../domain/repository.ts';
import { isTestPlan } from '../domain/skill-signals/classify.ts';
import type { EvidenceItemView, Ports } from './evidence.ts';
import { type ApprovedRubricPort, authorshipOf, gradeSources, type RepositoryReadStore } from './repositoryRead.ts';

/** One mapping run (AIV-P1-027): the rubric version, prompt and model its links rest on, and its checks. */
export type MappingRun = {
  id: string;
  workspaceId: string;
  candidateId: string;
  jobId: string;
  rubricVersionId: string;
  promptVersion: string;
  model: string;
  changes: StoredChange[];
  /** Sources not sent to the model, too long to read automatically (AIV-P2-062): the profile says so. */
  tooLongSourceIds: string[];
  /**
   * Links the model gave whose quote is not in their source, dropped by the citation contract (AIV-P1-156): the profile
   * says lines could not be cited. A count only; the dropped quote is never stored.
   */
  uncitedLinkCount: number;
  /** When the run was claimed (under its lock), so the run claimed last is the newest. */
  createdAt: Date;
};

export type EvidenceGapRow = EvidenceGap & { id: string; workspaceId: string; mappingId: string };

/** The candidate's newest mapping run for a job, with its evidence gaps; read by AIV-P1-037, AIV-P1-038, AIV-P2-003. */
export type EvidenceMappingView = MappingRun & { gaps: EvidenceGapRow[] };

/** Over one workspace-scoped transaction; every method filters by `workspaceId`. */
export type MappingStore = {
  /**
   * Takes the candidate's mapping for the job until commit, so runs for them follow one another (AIV-P2-062); false
   * when another run holds it. Never waits: the holder is in a model call that can outlast the connection's lock_timeout.
   */
  tryLock(workspaceId: string, candidateId: string, jobId: string): Promise<boolean>;
  insert(
    run: MappingRun,
    items: (EvidenceItem & { mappingId: string })[],
    links: { itemId: string; jobId: string; competencyId: string; level: number }[],
    gaps: EvidenceGapRow[],
    comparisons: Comparison[],
    sources: RunSource[],
    digest: string,
  ): Promise<void>;
  /**
   * The newest run's sent sources, checks and uncited count, which the next run reuses for unchanged sources, and the
   * digest of what it stored (null on runs from before AIV-P1-260).
   */
  previous(
    workspaceId: string,
    candidateId: string,
    jobId: string,
  ): Promise<{
    id: string;
    sources: RunSource[];
    changes: StoredChange[];
    uncitedLinkCount: number;
    digest: string | null;
  } | null>;
  /** Resolved contradictions of the candidate's earlier runs for the job, by `pairKey` of their two cited excerpts. */
  resolutions(workspaceId: string, candidateId: string, jobId: string): Promise<Map<string, Resolution>>;
  /** `pairKey`s of every pair the AI comparison flagged in the candidate's earlier runs for the job (AIV-P1-078). */
  aiFlags(workspaceId: string, candidateId: string, jobId: string): Promise<Set<string>>;
  newest(workspaceId: string, candidateId: string, jobId: string): Promise<EvidenceMappingView | null>;
  /** Records that the candidate's mapping for the job failed for good (AIV-P1-165); a later run that maps ends it. */
  fail(workspaceId: string, candidateId: string, jobId: string, at: Date, reason: MappingFailureReason): Promise<void>;
  /**
   * Ends a recorded failure, of `reason` only when given; false when there was none (another retry, a run that mapped
   * since, or a failure of another reason).
   */
  clearFailure(
    workspaceId: string,
    candidateId: string,
    jobId: string,
    reason?: MappingFailureReason,
  ): Promise<boolean>;
  /** Of `candidateIds`, those whose mapping for the job failed for good, with why. */
  failed(
    workspaceId: string,
    jobId: string,
    candidateIds: string[],
  ): Promise<{ candidateId: string; reason: MappingFailureReason }[]>;
};

/** The source kinds as the citation contract names them (@credalent/ai). */
const AI_KIND = {
  cv: 'cv',
  repository: 'repo',
  document: 'document',
  shipped_product: 'document',
  portal_submission: 'document',
  reference_call: 'reference',
  interview_note: 'interview',
} as const satisfies Record<SourceKind, string>;

export type MappingPorts = Pick<Ports, 'storeFor' | 'newId' | 'now'> & {
  readStoreFor(tx: Tx): RepositoryReadStore;
  mappingStoreFor(tx: Tx): MappingStore;
  approvedRubric: ApprovedRubricPort;
  /**
   * The `evidence.mapToCompetency` call through `@credalent/ai`; quotes are checked by its citation contract, which
   * drops a link whose quote is not in its source and counts it (`uncited`).
   */
  mapToCompetencies(
    workspaceId: string,
    jobId: string,
    competencies: { id: string; name: string; evidenceExpected: string }[],
    sources: { id: string; kind: (typeof AI_KIND)[SourceKind]; text: string }[],
  ): Promise<{ links: ModelLink[]; changes: { competencyId: string; text: string }[]; uncited: number }>;
  /**
   * The `evidence.compareExcerpts` call through `@credalent/ai` (AIV-P1-078): the indexes into `pairs` the model flags
   * as contradicting, each citing both excerpts; null when its answer was rejected by the citation contract or schema.
   */
  compareExcerpts(
    workspaceId: string,
    sources: { id: string; kind: (typeof AI_KIND)[SourceKind]; text: string }[],
    pairs: [string, string][],
  ): Promise<number[] | null>;
  /**
   * What the candidate's evidence requests settle for the job (AIV-P1-042): each portal source's requested
   * competencies, and those the candidate chose to walk through in the interview.
   */
  portalScope(
    tx: Tx,
    workspaceId: string,
    candidateId: string,
    jobId: string,
  ): Promise<{ requested: ReadonlyMap<string, ReadonlySet<string>>; deferred: ReadonlySet<string> }>;
  promptVersion: string;
  model: string;
  /** A hex digest of `input` for a source's fingerprint (AIV-P1-260); composition passes SHA-256. */
  hash(input: string): string;
  /** Writes `EvidenceMapped.v1` to the outbox in `tx`. */
  publishMapped(tx: Tx, run: MappingRun): Promise<void>;
  /** Counts only, never text (AGENTS.md 1.2): guard failures and uncited checks show up in telemetry. */
  logMapped(fields: {
    mappingId: string;
    links: number;
    gaps: number;
    contradictions: number;
    discarded: Partial<Record<DiscardReason, number>>;
    uncitedChanges: number;
    /** Links the citation contract dropped for a quote not in their source. */
    uncitedLinks: number;
    /** Sources left out as too long to read automatically. */
    tooLong: number;
    /** Sources unchanged since the last run, whose links were reused with no model call (AIV-P1-260). */
    reused: number;
    /** Pairs sent to the AI comparison, flagged by it, and left uncompared because its answer was rejected. */
    compared: { sent: number; flagged: number; rejected: number };
  }): void;
};

type ComparedPair = { a: number; b: number; outcome: ComparisonOutcome; method: ComparisonMethod };

/**
 * Pre-checks every pair of links on one competency from different origins (AIV-P1-029); the pairs it leaves
 * `not_settled` go to the model in one call for the candidate and job (AIV-P1-078), and only its flags are kept, as
 * contradictions. A settled pair never reaches the model. A pair the model flagged in an earlier run (`flagged`, by
 * `pairKey`) stays a contradiction without a new call, so only a person's resolution ends it, never a later answer that
 * leaves it out or is rejected. A rejected answer stores no new AI contradiction. A pair whose two links both cite
 * `unchanged` sources (AIV-P1-260) was judged when the newer of them was sent, so it is not sent again: a flag then is in
 * `flagged`, and no flag then stays no contradiction, whatever a new answer would say.
 */
// shortcut: a pair whose answer was rejected when it was judged is not judged again until one of its sources changes;
// send rejected pairs again if pilot telemetry (`compared.rejected`) shows them.
// shortcut: a pair with no number on either side (`not_compared`) is never sent, so a conflict in words alone ("led the
// team" against "a junior contributor") is missed; send those too if pilot resolutions show misses.
export async function comparePairs(
  links: readonly (RuleLink & { excerpt: string })[],
  originGroups: readonly (readonly string[])[],
  flagged: ReadonlySet<string>,
  kindOf: (sourceId: string) => (typeof AI_KIND)[SourceKind],
  compare: (
    sources: Parameters<MappingPorts['compareExcerpts']>[1],
    pairs: [string, string][],
  ) => Promise<number[] | null>,
  unchanged: ReadonlySet<string> = new Set(),
): Promise<{ pairs: ComparedPair[]; compared: { sent: number; flagged: number; rejected: number } }> {
  const pairs = comparablePairs(links, originGroups);
  const settled: ComparedPair[] = pairs.flatMap((p) =>
    p.outcome === 'not_settled' ? [] : [{ ...p, outcome: p.outcome, method: 'numeric_precheck' as const }],
  );
  const linkAt = (i: number) => links[i] as RuleLink & { excerpt: string };
  const isKnown = (p: { a: number; b: number }) => flagged.has(pairKey(linkAt(p.a), linkAt(p.b)));
  const known: ComparedPair[] = pairs.flatMap((p) =>
    p.outcome === 'not_settled' && isKnown(p) ? [{ a: p.a, b: p.b, outcome: 'contradiction', method: 'ai' }] : [],
  );
  const judged = (p: { a: number; b: number }) =>
    unchanged.has(linkAt(p.a).sourceId) && unchanged.has(linkAt(p.b).sourceId);
  const unsettled = pairs.filter((p) => p.outcome === 'not_settled' && !isKnown(p) && !judged(p));
  if (!unsettled.length) return { pairs: [...settled, ...known], compared: { sent: 0, flagged: 0, rejected: 0 } };
  const sources = [...new Set(unsettled.flatMap((p) => [p.a, p.b]))].map((i) => {
    const link = linkAt(i);
    return { id: String(i), kind: kindOf(link.sourceId), text: link.excerpt };
  });
  const answer = await compare(
    sources,
    unsettled.map((p) => [String(p.a), String(p.b)]),
  );
  const ai = (answer ?? []).flatMap((i) => {
    const pair = unsettled[i];
    return pair ? [{ a: pair.a, b: pair.b, outcome: 'contradiction' as const, method: 'ai' as const }] : [];
  });
  return {
    pairs: [...settled, ...known, ...ai],
    compared: { sent: unsettled.length, flagged: ai.length, rejected: answer ? 0 : unsettled.length },
  };
}

/**
 * The sources one mapping call sends, in order, and the ids of those it leaves out (AIV-P2-062): a source over
 * MAX_SOURCE_CHARS, or one that would take the call past MAX_CALL_SOURCE_CHARS. Never truncated, so no citation can
 * point past what the model saw.
 */
// shortcut: a source left out only because the call's total was full is marked "too long" like an oversized one, and
// stays out while the candidate's earlier sources fill the total (reused ones too, AIV-P1-260, so a run marks the same
// sources too long as a run that sends every source); split sources over several calls and record the two reasons apart
// if pilot candidates hit the total.
export function fitSources<S extends { id: string; text: string }>(sources: readonly S[]) {
  const sent: S[] = [];
  const tooLong: string[] = [];
  let total = 0;
  for (const s of sources) {
    if (s.text.length > MAX_SOURCE_CHARS || total + s.text.length > MAX_CALL_SOURCE_CHARS) {
      tooLong.push(s.id);
      continue;
    }
    sent.push(s);
    total += s.text.length;
  }
  return { sent, tooLong };
}

const idOf = (rows: readonly { id: string }[], i: number) => {
  const row = rows[i];
  if (!row) throw new Error('mapping row index out of range');
  return row.id;
};

/** Another mapping run for the candidate and job is in flight; the request runs again after it (AIV-P2-062). */
export class MappingBusy extends Error {
  override name = 'MappingBusy';
}

/**
 * The worker job `evidence.mapping` (AIV-P1-027): maps the candidate's recorded evidence to the job's approved rubric
 * version through the model, applies the guards, and stores the links, the gaps and "What would change this" as one
 * run, then writes `EvidenceMapped.v1`. Before a rubric is approved it stores nothing (the evidence stays recorded).
 * A transient model failure throws, so the consumer retries with back-off; an out-of-budget or permanently rejected
 * answer is rescheduled or dead-lettered by the handler, and a run already in flight for the candidate and job
 * reschedules it (`MappingBusy`).
 */
// shortcut: the model call runs inside the consumer's workspace transaction, as the GitHub reads do; call it before
// opening the write transaction if pilot mappings hold connections too long.
export async function mapEvidence(
  ports: MappingPorts,
  tx: Tx,
  workspaceId: string,
  candidateId: string,
  jobId: string,
): Promise<MappingRun | null> {
  // SAFETY: a run claimed while another for the candidate and job is in flight is refused and rescheduled by the
  // handler, so it runs after that one, reads its flags and resolutions, and is stamped newest.
  if (!(await ports.mappingStoreFor(tx).tryLock(workspaceId, candidateId, jobId))) throw new MappingBusy();
  const createdAt = ports.now();
  const rubric = await ports.approvedRubric(tx, workspaceId, jobId);
  if (!rubric) return null;
  const reads = ports.readStoreFor(tx);
  // Grades exist only after grading against this version (AIV-P1-072); stored signals are enough, no GitHub call.
  await gradeSources(reads, workspaceId, candidateId, rubric);
  const grades = await reads.listGrades(workspaceId, candidateId, rubric.id);

  const bySource = new Map<string, EvidenceItemView[]>();
  for (const i of await ports.storeFor(tx).list(workspaceId, { candidateId, unmapped: true }, null))
    // SAFETY: an interviewer's summary is linked by the person who confirmed it (AIV-P1-115); mapped again, the model
    // could link it to a competency nobody confirmed and re-score with no preview or audit (AGENTS.md 1.5). An
    // interview note recorded with no link (the dev seed's "Round 1 notes") is mapped like any other source.
    // A skills-list token is a skill mention, not a claim to prove: never mapped (AIV-P1-172).
    if ((i.source.kind !== 'interview_note' || i.competencies.length === 0) && !isSkillMention(i))
      bySource.set(i.sourceId, [...(bySource.get(i.sourceId) ?? []), i]);
  const mapSources: MapSource[] = [];
  const originSources: OriginSource[] = [];
  const { logins, pulls } = await reads.pullRequestOrigins(workspaceId, candidateId);
  const aiSources: Parameters<MappingPorts['mapToCompetencies']>[3] = [];
  const synthetic = new Map<string, boolean>();
  // Each source's test files by their span of the text the model saw, so a link quoting one cites its path.
  const pathsOf = new Map<string, { start: number; end: number; path: string }[]>();
  for (const [sourceId, own] of bySource) {
    const { source } = own[0] as EvidenceItemView;
    const read = source.kind === 'repository' ? await reads.find(workspaceId, sourceId) : null;
    const measured = read && authorshipOf(read.read);
    // A re-read appends its items and keeps the earlier ones as history: only the newest read's are mapped, its
    // authorship first, then the test files it read, cited by path (AIV-P1-186).
    const newest = own.at(-1)?.createdAt.getTime();
    const recent = read ? own.filter((i) => i.createdAt.getTime() === newest) : own;
    const files = read ? recent.filter((i) => i.excerptSpan !== null) : [];
    // A recruiter-typed label could carry a name (AGENTS.md 3.12): only a repository's own name goes to the model.
    const { text, declarationSpans, fileSpans, documentSpans, noEvidenceSpans, gradeLines } = sourceText(
      source.kind === 'repository' ? source.label : source.kind,
      recent.filter((i) => !files.includes(i)).map((i) => i.excerpt),
      grades.filter((g) => g.repositorySourceId === sourceId),
      files.map((i) => ({
        path: i.excerptSpan ?? '',
        text: i.excerpt,
        document: isTestPlan(i.excerptSpan ?? ''),
      })),
    );
    pathsOf.set(sourceId, fileSpans);
    mapSources.push({
      id: sourceId,
      kind: source.kind,
      authorship: measured && classifyAuthorship(measured),
      hasLogin: !!read?.read.githubLogin,
      declarationSpans,
      documentSpans,
      noEvidenceSpans,
      fileSpans,
      gradeLines,
    });
    originSources.push({
      id: sourceId,
      kind: source.kind,
      commitHistory: !!measured,
      // From the stored read (AIV-P1-183): the CV's own profile, or a repository under one of her logins, is hers.
      via: read?.read.via ?? null,
      owner: (read && parseRepositoryUrl(read.read.url)?.owner) ?? null,
      pullRequests: pulls.filter((pr) => pr.sourceId === sourceId),
    });
    aiSources.push({ id: sourceId, kind: AI_KIND[source.kind], text });
    synthetic.set(sourceId, source.synthetic);
  }

  const { sent: fitting, tooLong } = fitSources(aiSources);
  // SAFETY: the same evidence gives the same score (AIV-P1-260, AGENTS.md 1.6 and 1.7): a source the model saw exactly
  // so for this rubric version and prompt keeps the links it gave then, so only new or changed sources reach the model
  // and its run-to-run noise never moves a score. With nothing new there is no model call and the links are the same.
  const previous = await ports.mappingStoreFor(tx).previous(workspaceId, candidateId, jobId);
  const earlier = new Map(previous?.sources.map((s) => [s.sourceId, s]));
  const fingerprinted = fitting.map((s) => ({
    source: s,
    fingerprint: sourceFingerprint(ports.hash, s.text, rubric.id, ports.promptVersion),
  }));
  const unchanged = new Set(
    fingerprinted.filter((f) => earlier.get(f.source.id)?.fingerprint === f.fingerprint).map((f) => f.source.id),
  );
  const sent = fitting.filter((s) => !unchanged.has(s.id));
  const answer = sent.length
    ? await ports.mapToCompetencies(workspaceId, jobId, rubric.competencies, sent)
    : { links: [], changes: [], uncited: 0 };
  const answered = linksBySource(answer.links);
  const runSources: RunSource[] = fingerprinted.map(({ source, fingerprint }) => ({
    sourceId: source.id,
    fingerprint,
    links: (unchanged.has(source.id) ? earlier.get(source.id)?.links : answered.get(source.id)) ?? [],
  }));
  // Source by source, so a run that reuses every link judges them in the order the run that made them did.
  const texts = new Map(fitting.map((s) => [s.id, s.text]));
  const modelLinks = modelLinksOf(runSources, (sourceId) => texts.get(sourceId) ?? '');
  const competencyIds = rubric.competencies.map((c) => c.id);
  const mapGrades: MapGrade[] = grades.map((g) => ({ ...g, sourceId: g.repositorySourceId }));
  // shortcut: a request's competency ids are the rubric version's it was sent under; a portal source maps to nothing
  // after a re-approval that gives competencies new ids. Carry the ids across versions if pilot rubrics change mid-request.
  const portal = await ports.portalScope(tx, workspaceId, candidateId, jobId);
  const guarded = guardLinks({
    requested: portal.requested,
    competencyIds,
    // A link citing a source that was not sent is discarded (`unknown_source`).
    sources: mapSources.filter((s) => !tooLong.includes(s.id)),
    grades: mapGrades,
    links: modelLinks,
  });
  const { discarded } = guarded;
  // AIV-P1-029: the only place a link becomes "Independently corroborated"; near-duplicates are one origin.
  const originGroups = groupOrigins(await ports.storeFor(tx).fingerprints(workspaceId, candidateId));
  const resolutions = await ports.mappingStoreFor(tx).resolutions(workspaceId, candidateId, jobId);
  const aiFlags = await ports.mappingStoreFor(tx).aiFlags(workspaceId, candidateId, jobId);
  const kinds = new Map(mapSources.map((s) => [s.id, AI_KIND[s.kind]]));
  const { pairs: compared, compared: comparedCounts } = await comparePairs(
    guarded.links,
    originGroups,
    aiFlags,
    // Never undefined: the guards dropped every link citing a source that is not in `mapSources`.
    (sourceId) => kinds.get(sourceId) ?? 'document',
    (sources, unsettled) => ports.compareExcerpts(workspaceId, sources, unsettled),
    unchanged,
  );
  const pairs = compared.map((pair) => ({
    ...pair,
    // A person's resolution of the same two excerpts stands on a re-map; it is not asked for again.
    resolved:
      pair.outcome === 'contradiction'
        ? resolutions.get(pairKey(guarded.links[pair.a] as MappedLink, guarded.links[pair.b] as MappedLink))
        : undefined,
  }));
  // A source in an open contradiction vouches for nothing until a person resolves it, nor does one a person's
  // resolution set aside (AIV-P2-063).
  const open = pairs.flatMap((p) => {
    if (p.outcome !== 'contradiction') return [];
    const sourceIds = [guarded.links[p.a]?.sourceId ?? '', guarded.links[p.b]?.sourceId ?? ''];
    return p.resolved ? [setAside(p.resolved, sourceIds)] : [sourceIds];
  });
  const withheld = new Set(open.flat());
  const rules = { links: guarded.links, sources: originSources, originGroups, logins };
  const corroborated = corroboratedCompetencies({ ...rules, withheld });
  // A withheld link shows "Contradictory" while its contradiction is open, then its stored provenance, with no re-map
  // after a resolution: so it is stored as it settles once its own contradictions are resolved, every other open one
  // still withheld (never as the claim its withholding made it, never vouched for by a source still in dispute).
  const settled = guarded.links.map((l) => {
    if (!withheld.has(l.sourceId)) return settleProvenance([l], mapSources, corroborated)[0] ?? l;
    const stillHeld = new Set(open.filter((p) => !p.includes(l.sourceId)).flat());
    return settleProvenance([l], mapSources, corroboratedCompetencies({ ...rules, withheld: stillHeld }))[0] ?? l;
  });
  // "I cannot share this" (AIV-P1-042): the claims on those competencies wait for the interview, still counting zero.
  const links = awaitDefence(settled, portal.deferred);
  const gaps = findGaps(competencyIds, links, mapGrades);
  const ranked = rankChanges({
    competencies: rubric.competencies.map((c) => ({ id: c.id, weight: c.weightPercent })),
    gaps,
    links,
    suggested: answer.changes,
    earlier: (unchanged.size && previous?.changes) || [],
  });

  const uncitedLinkCount = sent.length ? answer.uncited : (previous?.uncitedLinkCount ?? 0);
  // Everything the run would store but its ids and time: equal to the newest run's, nothing has changed. Keys sorted, as
  // jsonb returns the stored sources' links in its own key order.
  const digest = ports.hash(
    JSON.stringify(
      [
        rubric.id,
        ports.promptVersion,
        ports.model,
        links,
        gaps,
        ranked.changes,
        pairs,
        tooLong,
        uncitedLinkCount,
        runSources,
      ],
      (_, v: unknown) =>
        v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).toSorted()) : v,
    ),
  );
  const counts: Partial<Record<DiscardReason, number>> = {};
  for (const d of discarded) counts[d.reason] = (counts[d.reason] ?? 0) + 1;
  // SAFETY: the same evidence keeps the same items (AIV-P1-260): a run that would store exactly what the newest run
  // stored stores nothing new, so the assessment re-scores the same items, stores no new result and audits no score
  // change. Its re-assess is still audited by `reassess`, and the event still lets the assessment re-score.
  // shortcut: the newest run's time does not move, so a request queued behind such a run is not coalesced (`servedBy`):
  // it runs again, with no model call, and publishes again; stamp a "served at" on the newest run if pilot queues show it.
  if (previous?.digest === digest) {
    const newest = await ports.mappingStoreFor(tx).newest(workspaceId, candidateId, jobId);
    if (newest) {
      await ports.publishMapped(tx, { ...newest, createdAt });
      await ports.mappingStoreFor(tx).clearFailure(workspaceId, candidateId, jobId);
      ports.logMapped({
        mappingId: newest.id,
        links: links.length,
        gaps: gaps.length,
        contradictions: pairs.filter((p) => p.outcome === 'contradiction').length,
        discarded: counts,
        uncitedChanges: ranked.uncited,
        uncitedLinks: answer.uncited,
        tooLong: tooLong.length,
        reused: unchanged.size,
        compared: comparedCounts,
      });
      return newest;
    }
  }
  const mappingId = ports.newId();
  const items = links.map((l) => ({
    id: ports.newId(),
    workspaceId,
    sourceId: l.sourceId,
    candidateId,
    excerpt: l.excerpt,
    // A quote of a repository's test file cites its path (AIV-P1-186).
    // shortcut: any other span indexes the text the model saw (the source's excerpts and signal lines), so none is
    // stored; store it once mapping reads the source's own text (CV parsing, AIV-P1-025).
    excerptSpan: pathsOf.get(l.sourceId)?.find((f) => f.start <= l.start && l.start < f.end)?.path ?? null,
    provenance: l.provenance,
    strength: l.strength,
    limit: l.limit,
    synthetic: synthetic.get(l.sourceId) ?? true,
    createdAt,
    mappingId,
  }));
  const gapRows = gaps.map((g) => ({ ...g, id: ports.newId(), workspaceId, mappingId }));
  const comparisons: Comparison[] = pairs.map(({ a, b, outcome, method, resolved }) => {
    return {
      id: ports.newId(),
      workspaceId,
      candidateId,
      jobId,
      mappingId,
      competencyId: (links[a] as MappedLink).competencyId,
      itemId: idOf(items, a),
      otherItemId: idOf(items, b),
      outcome,
      method,
      resolvedBy: resolved?.resolvedBy ?? null,
      resolvedAt: resolved?.resolvedAt ?? null,
      resolutionNote: resolved?.resolutionNote ?? null,
      resolutionLimit: resolved?.resolutionLimit ?? null,
      resolutionStandingSourceId: resolved?.resolutionStandingSourceId ?? null,
      createdAt,
    };
  });
  const run: MappingRun = {
    id: mappingId,
    workspaceId,
    candidateId,
    jobId,
    rubricVersionId: rubric.id,
    promptVersion: ports.promptVersion,
    model: ports.model,
    changes: ranked.changes.map(({ competencyId, closes, text }) => ({
      competencyId,
      closes: 'gap' in closes ? { gapId: idOf(gapRows, closes.gap) } : { itemId: idOf(items, closes.link) },
      text,
    })),
    tooLongSourceIds: tooLong,
    // shortcut: a run that sends some sources counts only their uncited links, so an earlier uncited link of a reused
    // source stops showing "lines could not be cited"; count uncited links per source if pilot profiles need it.
    uncitedLinkCount,
    createdAt,
  };
  await ports.mappingStoreFor(tx).insert(
    run,
    items,
    links.map((l, i) => ({ itemId: idOf(items, i), jobId, competencyId: l.competencyId, level: l.level })),
    gapRows,
    comparisons,
    runSources,
    digest,
  );
  await ports.publishMapped(tx, run);
  // A run that maps ends an earlier failure (AIV-P1-165). Last: a throw after this delete that is not a database error
  // (one of those aborts the transaction, freeing its locks) would hold the row the handler's own transaction records.
  await ports.mappingStoreFor(tx).clearFailure(workspaceId, candidateId, jobId);
  ports.logMapped({
    mappingId,
    links: links.length,
    gaps: gaps.length,
    contradictions: comparisons.filter((c) => c.outcome === 'contradiction').length,
    discarded: counts,
    uncitedChanges: ranked.uncited,
    uncitedLinks: answer.uncited,
    tooLong: tooLong.length,
    reused: unchanged.size,
    compared: comparedCounts,
  });
  return run;
}

export function mappingUseCases(
  ports: Pick<Ports, 'authorize' | 'candidateJob'> & { mappingStoreFor(tx: Tx): MappingStore },
) {
  return {
    async getEvidenceMapping(
      ctx: WorkspaceContext,
      candidateId: string,
      jobId: string,
    ): Promise<EvidenceMappingView | null> {
      await ports.authorize(ctx, 'candidate.view', (await ports.candidateJob(ctx, candidateId, jobId)) ?? undefined);
      return ports.mappingStoreFor(ctx.tx).newest(ctx.workspaceId, candidateId, jobId);
    },
  };
}
