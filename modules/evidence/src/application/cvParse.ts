import {
  BudgetExceeded,
  ContentFiltered,
  detectUnusualContent,
  InvalidCitation,
  SchemaMismatch,
  SourceTooLong,
  UncitedOutput,
} from '@credalent/ai';
import type { Tx } from '@credalent/db';
import { annotateSpan, log, type ListedValue } from '@credalent/observability';
import { JOB_SCOPED_ROLES, type WorkspaceContext } from '@credalent/workspaces';
import {
  CV_LABEL,
  cvClaims,
  hiddenText,
  looksLike,
  nameFromCv,
  mergeNotes,
  pageSpan,
  profileLogins,
  repositoryLinks,
  type CvExtraction,
  type CvLayout,
  type CvParseStatus,
  PARSE_GIVE_UP_MS,
  type SourceNote,
} from '../domain/cv.ts';
import { EvidenceError, type EvidenceItem, type EvidenceSource } from '../domain/evidence.ts';
import type { MappingFailureReason } from '../domain/mapping.ts';
import type { Ports } from './evidence.ts';
import type { MappingStore } from './mapping.ts';
import type { queueProfileExpansion } from './profileExpansion.ts';
import type { RequestRepositoryReadInput } from './repositoryRead.ts';

/** Document Intelligence says the file is not a document it can read (a corrupt or unsupported file). */
export class DocumentUnreadable extends Error {
  override name = 'DocumentUnreadable';
  constructor() {
    super('Document Intelligence could not read the file');
  }
}

/** Document Intelligence timed out, refused the token (401, 403), was throttled or failed (5xx); worth another attempt. */
export class DocumentIntelligenceUnavailable extends Error {
  override name = 'DocumentIntelligenceUnavailable';
  /** The HTTP status when the service answered one; logged, never the service's message. */
  readonly status: number | undefined;
  constructor(reason: string, status?: number) {
    super(`Document Intelligence unavailable: ${reason}`);
    this.status = status;
  }
}

/** Azure AI Document Intelligence's layout model; the adapter zod-checks every answer. */
export type DocumentIntelligencePort = {
  /** Throws DocumentUnreadable or DocumentIntelligenceUnavailable. */
  analyze(data: Buffer, contentType: string): Promise<CvLayout>;
};

export type CvParse = { workspaceId: string; sourceId: string; candidateId: string; status: CvParseStatus };

/** Over one workspace-scoped transaction; every method filters by `workspaceId`. */
export type CvParseStore = {
  /**
   * Inserts the `cv` source and its pending parse, unless the candidate already has a `cv` source for the file (a
   * concurrent one included): then neither is kept and that source's id is returned.
   */
  insertOrGet(source: EvidenceSource): Promise<string | null>;
  find(workspaceId: string, sourceId: string): Promise<{ parse: CvParse; source: EvidenceSource } | null>;
  /** The parses of a CV file still to run (pending, or failed and waiting for a redelivery; not `waiting`, which its schedule runs), by source id. */
  pendingForFile(workspaceId: string, fileId: string): Promise<string[]>;
  /** Sets the status only while pending, waiting or failed; false when another delivery finished it first. */
  finish(workspaceId: string, sourceId: string, status: Exclude<CvParseStatus, 'pending'>): Promise<boolean>;
  /**
   * Sets a `failed` parse, or one still `pending` from before `staleBefore`, back to pending as asked for `at`; null when
   * it is neither (or not this workspace's).
   */
  retry(workspaceId: string, sourceId: string, at: Date, staleBefore: Date): Promise<{ candidateId: string } | null>;
  /** Each candidate's newest CV source, with its file id, parse status and when the parse was last asked for. */
  newestPerCandidate(
    workspaceId: string,
    candidateIds: string[],
  ): Promise<
    { candidateId: string; sourceId: string; fileId: string | null; status: CvParseStatus; requestedAt: Date }[]
  >;
  /** How many of the candidates' repository, document and link reads are still pending (AIV-P1-246). */
  pendingReads(workspaceId: string, candidateIds: string[]): Promise<number>;
  insertItems(items: EvidenceItem[], notes: SourceNote[]): Promise<void>;
  notes(workspaceId: string, sourceId: string): Promise<SourceNote[]>;
};

export type CvPorts = Pick<Ports, 'authorize' | 'newId' | 'now'> & {
  cvStoreFor(tx: Tx): CvParseStore;
  /** Writes `CvParseRequested.v1` to the outbox in `tx`; `dedupeKey` defaults to the source id, a retry passes its own. */
  publishParseRequested(
    tx: Tx,
    source: Pick<EvidenceSource, 'id' | 'workspaceId' | 'candidateId' | 'createdAt'>,
    dedupeKey?: string,
  ): Promise<void>;
};

/**
 * A candidate's CV for a job, as the ranking and the profile show it (AIV-P1-165): the newest CV's parse status, and
 * why mapping the candidate's evidence to the job failed for good (null when it did not). `cv` is null when no CV was
 * added.
 */
export type CvStatusView = {
  candidateId: string;
  cv: { sourceId: string; fileId: string | null; status: CvParseStatus } | null;
  mappingFailed: MappingFailureReason | null;
};

export type RequestCvParseInput = {
  candidateId: string;
  /** The files module's id of the uploaded CV (purpose `cv`); parsed once it is clean. */
  fileId: string;
  synthetic: boolean;
};

export type CvParseView = {
  status: CvParseStatus;
  /** "Unusual content in this source" notes, CV order; they change no score, strength, provenance or stage. */
  notes: Pick<SourceNote, 'reason' | 'excerpt' | 'excerptSpan'>[];
};

/**
 * Stores a pending `cv` source for the file and queues its parse (`CvParseRequested.v1`), once per candidate and file:
 * a second request returns the first source's id and queues nothing. No authorisation here: `requestCvParse` authorises
 * a person; the `ApplicationReceived.v1` handler runs as the system in its envelope's workspace and passes only the
 * arrival's own CV files for the arrival's own person (AIV-P1-079).
 */
export async function queueCvParse(
  ports: Pick<CvPorts, 'cvStoreFor' | 'publishParseRequested' | 'newId' | 'now'>,
  tx: Tx,
  workspaceId: string,
  input: RequestCvParseInput,
): Promise<{ sourceId: string; queued: boolean }> {
  const at = ports.now();
  const source: EvidenceSource = {
    id: ports.newId(),
    workspaceId,
    candidateId: input.candidateId,
    kind: 'cv',
    label: CV_LABEL,
    url: null,
    blobFileId: input.fileId,
    capturedAt: at,
    checkedAt: null,
    checkMethod: null,
    synthetic: input.synthetic,
    createdAt: at,
    textFingerprint: null,
  };
  const existing = await ports.cvStoreFor(tx).insertOrGet(source);
  if (existing) return { sourceId: existing, queued: false };
  await ports.publishParseRequested(tx, source);
  return { sourceId: source.id, queued: true };
}

export function cvParseUseCases(
  ports: CvPorts &
    Pick<Ports, 'audit' | 'candidateJob' | 'publishMappingRequested'> & { mappingStoreFor(tx: Tx): MappingStore },
) {
  const { cvStoreFor, authorize, audit, candidateJob, mappingStoreFor, publishMappingRequested, newId, now } = ports;
  /** Every role with a grant on the job; a job-scoped member is checked on each candidate's own job. */
  const authorizeCandidates = async (ctx: WorkspaceContext, jobId: string, candidateIds: string[]) => {
    if (!JOB_SCOPED_ROLES.includes(ctx.role)) return authorize(ctx, 'candidate.view');
    for (const id of candidateIds)
      await authorize(ctx, 'candidate.view', (await candidateJob(ctx, id, jobId)) ?? undefined);
  };
  return {
    /** Stores a pending `cv` source for the file and asks the worker to parse it (`evidence.cv.parse`). */
    // shortcut: a member's call is not checked to pass the candidate's own file (files carry no owner link); the
    // arrival handler scopes its files itself (AIV-P1-079), and a screen that calls this must pass only the candidate's
    // own CV file ids.
    async requestCvParse(ctx: WorkspaceContext, input: RequestCvParseInput): Promise<{ sourceId: string }> {
      await authorize(ctx, 'candidate.create');
      const { sourceId } = await queueCvParse(ports, ctx.tx, ctx.workspaceId, input);
      return { sourceId };
    },

    /**
     * A person asks for a CV that could not be read to be read again (AIV-P1-134): only a `failed` parse, or one pending
     * past PARSE_GIVE_UP_MS (shown as failed), set back to pending, with `CvParseRequested.v1` for the same source; never
     * a new source. Audited as the last statement.
     */
    async retryCvParse(ctx: WorkspaceContext, sourceId: string): Promise<void> {
      await authorize(ctx, 'candidate.create');
      const store = cvStoreFor(ctx.tx);
      const at = now();
      const retried = await store.retry(ctx.workspaceId, sourceId, at, new Date(at.getTime() - PARSE_GIVE_UP_MS));
      if (!retried)
        throw new EvidenceError((await store.find(ctx.workspaceId, sourceId)) ? 'not_retryable' : 'cv_not_found');
      await ports.publishParseRequested(
        ctx.tx,
        { id: sourceId, workspaceId: ctx.workspaceId, candidateId: retried.candidateId, createdAt: at },
        `cv-parse:${sourceId}:retry:${newId()}`,
      );
      await audit(ctx, {
        action: 'evidence.retried',
        subject: { type: 'source', id: sourceId },
        before: { status: 'failed' },
        after: { status: 'pending' },
      });
    },

    /**
     * A person asks for a candidate's evidence to be assessed again for the job after mapping failed for good
     * (AIV-P1-165): ends the failure and queues `EvidenceMappingRequested.v1` for that candidate and job only. Audited
     * as the last statement. A `refused` failure is not retryable (AIV-P1-167): the content filter would refuse the same
     * text again, so it stays, and nothing is queued or audited.
     */
    async retryMapping(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<void> {
      await authorize(ctx, 'candidate.create', (await candidateJob(ctx, candidateId, jobId)) ?? undefined);
      if (!(await mappingStoreFor(ctx.tx).clearFailure(ctx.workspaceId, candidateId, jobId, 'failed')))
        throw new EvidenceError('not_retryable');
      await publishMappingRequested(ctx.tx, { workspaceId: ctx.workspaceId, candidateId, jobId }, now());
      await audit(ctx, {
        action: 'evidence.retried',
        subject: { type: 'candidate', id: candidateId },
        before: { status: 'mapping_failed' },
        after: { status: 'pending', jobId },
      });
    },

    /**
     * A person asks for a candidate's evidence to be assessed again for the job while the job runs: queues
     * `EvidenceMappingRequested.v1` for that candidate and job only, ending a recorded failure too. The new mapping
     * re-scores through `EvidenceMapped.v1`, and a changed score is audited there. Audited as the last statement.
     */
    // shortcut: no approved-rubric check here; the mapping stores nothing without one, and the ranking offers this only
    // on rows scored on the approved version. Read the rubric here if another caller offers it before approval.
    async reassess(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<void> {
      const job = await candidateJob(ctx, candidateId, jobId);
      // SAFETY: a job the candidate never applied to is refused: the mapping checks no application, so it would score
      // them for it (AGENTS.md 1.3). retryMapping needs no such check: a failure is only recorded for an application.
      if (!job) throw new EvidenceError('not_found');
      await authorize(ctx, 'candidate.create', job);
      // shortcut: ends a `refused` failure too (AIV-P1-167): a candidate scored before a later mapping was refused keeps
      // "Re-assess", whose run the filter may refuse again (one request, recorded `refused` again). Pass 'failed' here
      // if the pilot shows recruiters re-assessing refused candidates in vain.
      const failed = await mappingStoreFor(ctx.tx).clearFailure(ctx.workspaceId, candidateId, jobId);
      await publishMappingRequested(ctx.tx, { workspaceId: ctx.workspaceId, candidateId, jobId }, now());
      await audit(ctx, {
        action: 'evidence.retried',
        subject: { type: 'candidate', id: candidateId },
        before: { mappingFailed: failed },
        // The reason tells a re-assess apart from a "Try again" (AIV-P1-260): one that changes nothing stores no new run.
        after: { status: 'pending', jobId, reason: 're-assess' },
      });
    },

    /** Each of the job's candidates' CV status (AIV-P1-165); a job-scoped member is checked on each candidate's job. */
    async listCvStatuses(ctx: WorkspaceContext, jobId: string, candidateIds: string[]): Promise<CvStatusView[]> {
      await authorizeCandidates(ctx, jobId, candidateIds);
      const failed = new Map(
        (await mappingStoreFor(ctx.tx).failed(ctx.workspaceId, jobId, candidateIds)).map((f) => [
          f.candidateId,
          f.reason,
        ]),
      );
      const staleBefore = now().getTime() - PARSE_GIVE_UP_MS;
      // A parse whose last delivery never reached the handler stays pending for good: past the limit it reads as failed.
      const cvs = new Map(
        (await cvStoreFor(ctx.tx).newestPerCandidate(ctx.workspaceId, candidateIds)).map(
          ({ candidateId, requestedAt, ...cv }) => [
            candidateId,
            cv.status === 'pending' && requestedAt.getTime() < staleBefore ? { ...cv, status: 'failed' as const } : cv,
          ],
        ),
      );
      return candidateIds.map((candidateId) => ({
        candidateId,
        cv: cvs.get(candidateId) ?? null,
        mappingFailed: failed.get(candidateId) ?? null,
      }));
    },

    /** How many of the job's candidates' evidence reads are still pending (AIV-P1-246), with `listCvStatuses`' access. */
    async countPendingReads(ctx: WorkspaceContext, jobId: string, candidateIds: string[]): Promise<number> {
      await authorizeCandidates(ctx, jobId, candidateIds);
      return cvStoreFor(ctx.tx).pendingReads(ctx.workspaceId, candidateIds);
    },

    async getCvParse(ctx: WorkspaceContext, sourceId: string): Promise<CvParseView | null> {
      await authorize(ctx, 'candidate.view');
      const store = cvStoreFor(ctx.tx);
      const found = await store.find(ctx.workspaceId, sourceId);
      if (!found) return null;
      const notes = await store.notes(ctx.workspaceId, sourceId);
      return {
        status: found.parse.status,
        notes: notes.map(({ reason, excerpt, excerptSpan }) => ({ reason, excerpt, excerptSpan })),
      };
    },
  };
}

export type ParsePorts = Pick<CvPorts, 'cvStoreFor' | 'newId' | 'now'> &
  Pick<Ports, 'publishRecorded'> & {
    /**
     * A clean file's purpose, type and bytes (the files module, in `tx`); `pending` while it waits for its scan,
     * `rejected` when it never will be clean.
     */
    readCleanFile(
      tx: Tx,
      workspaceId: string,
      fileId: string,
    ): Promise<{ purpose: string; contentType: string; data: Buffer } | 'pending' | 'rejected'>;
    documentIntelligence: DocumentIntelligencePort;
    /**
     * `parseCvRequest` of @credalent/ai on the CV text as the one `cv` source, checked by the citation contract, with
     * the candidate's identifiers read in `tx` (AIV-P1-080).
     */
    extract(
      tx: Tx,
      workspaceId: string,
      candidateId: string,
      sourceId: string,
      text: string,
      /** The name read from the CV when the applicant is still unnamed: redacted along with the record's own. */
      names: string[],
    ): Promise<CvExtraction>;
    /** Whether the candidate still carries the intake placeholder name (the candidates module, in `tx`). */
    readPerson(tx: Tx, workspaceId: string, candidateId: string): Promise<{ unnamed: boolean } | null>;
    /** Names an unnamed applicant from the CV and audits it, as the system, in `tx`; never overwrites a name. */
    nameApplicant(tx: Tx, workspaceId: string, candidateId: string, name: string): Promise<void>;
    /** `queueRepositoryRead` (AIV-P1-076): one pending read per candidate and link, as the system, in `tx`. */
    queueRead(tx: Tx, workspaceId: string, input: RequestRepositoryReadInput): Promise<unknown>;
    /** `queueProfileExpansion` (AIV-P1-112): one pending expansion per candidate and profile, in `tx`. */
    queueProfile(tx: Tx, workspaceId: string, input: Parameters<typeof queueProfileExpansion>[3]): Promise<unknown>;
    /** Adds the CV's emails and phones to the candidate record (the candidates module, in `tx`). */
    recordContact(
      tx: Tx,
      workspaceId: string,
      candidateId: string,
      contact: { emails: string[]; phones: string[] },
    ): Promise<void>;
  };

/** How one CV parse or document read ended, on its span (AIV-P1-125): a listed word, never the file or its text. */
export const parseOutcome = (outcome: ListedValue<'credalent.evidence.parse_outcome'>) =>
  annotateSpan({ 'credalent.evidence.parse_outcome': outcome });

/**
 * Answers a redelivery cannot change: the source shows "Could not be read automatically" (or, for the content filter,
 * that a person should read it) and the message completes.
 */
// A CV over the source cap (AIV-P2-062) is one: never truncated, it is not read automatically.
const PERMANENT_AI_FAILURES = [SchemaMismatch, UncitedOutput, InvalidCitation, SourceTooLong, ContentFiltered];

/**
 * The worker job `evidence.cv.parse`: reads the clean CV, extracts its text and layout with Document Intelligence,
 * asks the model for its statements under the citation contract, and stores every statement as a claim with the CV's
 * "Unusual content in this source" notes, all in `tx`. A file still in quarantine leaves the parse pending (FileClean.v1
 * runs it again). A `failed` parse runs again on a redelivery, and a `waiting` one when its scheduled time comes. Throws what another delivery may fix (a timeout, throttling, an outage); on the last one the worker records "We could not read this CV. Try again.". Returns the
 * status and the number of notes, or null when there was nothing to do.
 */
// shortcut: Document Intelligence and the model run inside the consumer's workspace transaction and message lock, as the
// repository read does; fetch before opening the write transaction if pilot parses hold a connection too long. A
// transient failure on one of several parses a FileClean.v1 runs rolls back the others too; they re-run on redelivery.
export async function parseCv(
  ports: ParsePorts,
  tx: Tx,
  workspaceId: string,
  sourceId: string,
): Promise<{ status: CvParseStatus; notes: number } | null> {
  const {
    cvStoreFor,
    publishRecorded,
    readCleanFile,
    documentIntelligence,
    extract,
    readPerson,
    nameApplicant,
    recordContact,
    queueRead,
    queueProfile,
    newId,
    now,
  } = ports;
  const store = cvStoreFor(tx);
  const found = await store.find(workspaceId, sourceId);
  const open = ['pending', 'waiting', 'failed'].includes(found?.parse.status ?? '');
  if (!found || !open || !found.source.blobFileId) return null;
  const { source } = found;
  const file = await readCleanFile(tx, workspaceId, found.source.blobFileId);
  if (file === 'pending') return null;
  // `waiting` (the budget) is no outcome yet: the parse runs again tomorrow.
  const end = async (
    status: Exclude<CvParseStatus, 'pending'>,
    outcome: Parameters<typeof parseOutcome>[0] | null = 'unreadable',
  ) => {
    if (outcome) parseOutcome(outcome);
    return (await store.finish(workspaceId, sourceId, status)) ? { status, notes: 0 } : null;
  };
  // A file rejected before the parse was asked for never sends another event, so the parse ends here.
  if (file === 'rejected') return end('unreadable');

  if (file.purpose !== 'cv' || !looksLike(file.contentType, file.data)) return end('unreadable');
  let layout: CvLayout;
  try {
    layout = await documentIntelligence.analyze(file.data, file.contentType);
  } catch (error) {
    if (error instanceof DocumentUnreadable) return end('unreadable');
    throw error;
  }
  if (!layout.content.trim()) return end('unreadable');

  const instructions = detectUnusualContent(layout.content);
  const applicant = await readPerson(tx, workspaceId, source.candidateId);
  if (!applicant) throw new Error('applicant not found for the CV parse');
  // The placeholder redacts nothing, so an unnamed applicant's CV goes to the model only once its name is known (AIV-P1-090).
  // The CV's name is redacted whether or not the record already has one (a typed "Sara O." must not leak "Okoye").
  const name = nameFromCv(layout.content);
  if (applicant.unnamed && !name) {
    log.info({ 'evidence.source_id': sourceId, reason: 'name_not_found' }, 'cv parse ended: no name in the CV');
    return end('unreadable');
  }
  let extraction: CvExtraction;
  try {
    extraction = await extract(tx, workspaceId, source.candidateId, sourceId, layout.content, name ? [name] : []);
  } catch (error) {
    // The daily budget is spent: the handler schedules the parse for the next UTC day (AIV-P1-089).
    if (error instanceof BudgetExceeded) return end('waiting', null);
    if (PERMANENT_AI_FAILURES.some((kind) => error instanceof kind))
      return end(
        error instanceof ContentFiltered ? 'refused' : 'unreadable',
        error instanceof SourceTooLong ? 'too_long' : 'failed',
      );
    throw error;
  }
  const { claims, contact } = cvClaims(extraction, layout, instructions);
  if (!(await store.finish(workspaceId, sourceId, 'parsed'))) return null;
  parseOutcome('ok');

  const createdAt = now();
  const base = { workspaceId, candidateId: source.candidateId, createdAt };
  const items = claims.map((claim): EvidenceItem => ({
    ...claim,
    ...base,
    id: newId(),
    sourceId,
    synthetic: source.synthetic,
  }));
  const hidden = hiddenText(layout);
  const notes = mergeNotes(instructions, hidden).map((n): SourceNote => ({
    ...base,
    id: newId(),
    sourceId,
    reason: n.reason,
    excerpt: n.excerpt,
    excerptSpan: pageSpan(layout, n.start),
  }));
  await store.insertItems(items, notes);
  await recordContact(tx, workspaceId, source.candidateId, contact);
  // A repository the CV links is read like an application's link. No login and no emails: CV contact is unverified, so
  // it never makes commits count as the candidate's (the read then says authorship is unclear).
  // A link a reader cannot see queues nothing (AIV-P1-119): a hidden line never makes the system fetch anything.
  for (const url of repositoryLinks(layout.content, [...instructions, ...hidden]))
    await queueRead(tx, workspaceId, {
      candidateId: source.candidateId,
      url,
      githubLogin: null,
      emails: [],
      synthetic: source.synthetic,
    });
  // A profile the CV links is expanded on the worker, never fetched here; its repositories stay "Authorship unclear".
  for (const login of profileLogins(layout.content, [...instructions, ...hidden]))
    await queueProfile(tx, workspaceId, { candidateId: source.candidateId, login, synthetic: source.synthetic });
  if (items.length)
    await publishRecorded(
      tx,
      source,
      items.map((i) => i.id),
    );
  // The audit write is the last statement before commit (AGENTS.md 3.6).
  if (name && applicant.unnamed) await nameApplicant(tx, workspaceId, source.candidateId, name);
  return { status: 'parsed', notes: notes.length };
}
