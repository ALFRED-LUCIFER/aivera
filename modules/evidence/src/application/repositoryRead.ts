import { detectUnusualContent } from '@credalent/ai';
import type { Tx } from '@credalent/db';
import { log } from '@credalent/observability';
import type { WorkspaceContext } from '@credalent/workspaces';
import { EvidenceError, type EvidenceItem, type EvidenceSource, type Strength } from '../domain/evidence.ts';
import {
  AUTHORSHIP_LIMIT,
  authorshipExcerpt,
  authorshipShare,
  classifyAuthorship,
  COMMIT_LIST_CAP,
  commitIdentityOf,
  detectTestsAndCi,
  GENERATED_CHECK_CAP,
  isAuthoredBy,
  isGeneratedOnly,
  isGitHubLogin,
  isSelfMerged,
  itemStrength,
  MERGED_PULL_REQUEST_LIMIT,
  mergedPullRequestExcerpt,
  NO_LOGIN_LIMIT,
  normaliseLogin,
  parseRepositoryUrl,
  strengthCapOf,
  TEST_FILE_LIMIT,
  testFileExcerpt,
  type OwnedRepository,
  type RepositoryVia,
  type AuthorshipClass,
  type Commit,
  type CommitIdentity,
  type MergedPullRequest,
  isStale,
  type RepositoryReadStatus,
} from '../domain/repository.ts';
import {
  gradeTargets,
  COVERAGE_GAPS,
  type Citation,
  type Coverage,
  type CoverageGap,
  fileSignals,
  type GradeReason,
  isIgnoredPath,
  pathSignals,
  selectFiles,
  selectTestFiles,
  SKILL_SIGNALS_VERSION,
  type SkillGrade,
  type SkillSignal,
  targetSkills,
} from '../domain/skill-signals/classify.ts';
import { LINK_LABEL, MAX_LINK_LENGTH } from '../domain/link.ts';
import { queueCvParse, type CvPorts } from './cvParse.ts';
import type { Ports } from './evidence.ts';
import { queueLinkRead, type LinkPorts } from './linkRead.ts';

/** GitHub answered "rate limit reached"; the job is rescheduled for `resetAt` (x-ratelimit-reset). */
export class GitHubRateLimited extends Error {
  readonly resetAt: Date;
  constructor(resetAt: Date) {
    super('GitHub rate limit reached');
    this.name = 'GitHubRateLimited';
    this.resetAt = resetAt;
  }
}

export type GitHubRepository = { fork: boolean; private: boolean; defaultBranch: string; pushedAt: Date | null };

/** The public GitHub REST API, every answer zod-checked by the adapter. Throws GitHubRateLimited. */
export type GitHubPort = {
  /** Null when GitHub answers 404 (private, missing or renamed away). */
  repository(owner: string, name: string): Promise<GitHubRepository | null>;
  languages(owner: string, name: string): Promise<Record<string, number>>;
  /** Every file on `ref` with its size in bytes, and whether GitHub truncated the listing; no file contents. */
  tree(
    owner: string,
    name: string,
    ref: string,
  ): Promise<{ entries: { path: string; size?: number | undefined }[]; truncated: boolean }>;
  /** One file's text on `ref`, or null when it is gone or is not a file (a symlink, a submodule). */
  fileText(owner: string, name: string, path: string, ref: string): Promise<string | null>;
  /** The newest commits on the default branch, newest first, at most `limit`. */
  commits(owner: string, name: string, limit: number): Promise<{ commits: Commit[]; truncated: boolean }>;
  changedPaths(owner: string, name: string, sha: string): Promise<string[]>;
  /** Pull requests `login` authored that were merged, from search (`author:<login> is:pr is:merged`). */
  mergedPullRequests(login: string): Promise<{ owner: string; name: string; number: number }[]>;
  pullRequest(owner: string, name: string, number: number): Promise<{ mergedAt: Date; mergedBy: string | null } | null>;
  /** The account's type (`User`, `Organization`), or null when GitHub answers 404 (AIV-P1-112). */
  user(login: string): Promise<{ type: string } | null>;
  /** The user's first page of own repositories, newest push first, as GitHub lists them; empty on 404. */
  ownedRepositories(login: string): Promise<OwnedRepository[]>;
};

/** A repository read: what to match commits to, and what was measured. Measured fields are null until read. */
export type RepositoryRead = {
  workspaceId: string;
  sourceId: string;
  candidateId: string;
  /** `https://github.com/<owner>/<repo>`, lower case: one read per candidate and repository (unique index). */
  url: string;
  /** Null when the candidate supplied none: commits then match by their emails only. */
  githubLogin: string | null;
  emails: string[];
  /** Set when a GitHub profile in a CV led to the read, which never changes its authorship rules. */
  via: RepositoryVia | null;
  status: RepositoryReadStatus;
  totalCommits: number | null;
  authoredCommits: number | null;
  generatedOnlyCommits: number | null;
  generatedChecked: number | null;
  commitsTruncated: boolean | null;
  languages: Record<string, number> | null;
  pushedAt: Date | null;
  hasTests: boolean | null;
  hasCi: boolean | null;
  /** Files in the listing outside ignored paths (AIV-P1-072); null until read. */
  filesInspected: number | null;
  /** Why the skill-signal scan did not cover the whole listing; null when it did, or until read. */
  coverageGap: CoverageGap | null;
  /** The classifier version that found the stored signals (AIV-P1-182). */
  skillSignalsVersion: number;
};

/** A source's stored grade for one target skill of one rubric version (AIV-P1-072). */
export type SkillGradeRow = {
  competencyId: string;
  skill: string;
  grade: SkillGrade;
  reason: GradeReason;
  citations: Citation[];
};

/** The recruiter copy keys are `evidence.skillGrade.*`; NO_EVIDENCE and UNABLE_TO_VERIFY are never negative signals. */
export type SkillGradeView = SkillGradeRow & {
  repositorySourceId: string;
  filesInspected: number;
  citations: (Citation & { repositorySourceId: string })[];
};

export type MergedPullRequestRow = MergedPullRequest & {
  workspaceId: string;
  itemId: string;
  candidateId: string;
  selfMerged: boolean;
};

/** Over one workspace-scoped transaction; every method filters by `workspaceId`. */
export type RepositoryReadStore = {
  /**
   * Inserts `source` and its pending `read`, unless the candidate already has a read of `read.url` (a concurrent one
   * included): then neither is kept and that read's source id is returned.
   */
  insertOrGet(source: EvidenceSource, read: RepositoryRead): Promise<string | null>;
  find(workspaceId: string, sourceId: string): Promise<{ read: RepositoryRead; source: EvidenceSource } | null>;
  /** The candidate's repository reads that are no longer pending, with their sources, locked for this transaction. */
  lockForCandidate(
    workspaceId: string,
    candidateId: string,
  ): Promise<{ read: RepositoryRead; source: EvidenceSource }[]>;
  /**
   * Stores the outcome and its skill signals (replacing earlier ones) and marks the source checked at `checkedAt` by
   * `checkMethod`, only while the read still has status `from`; false when another delivery changed it first.
   */
  finish(
    read: RepositoryRead,
    checkedAt: Date,
    checkMethod: string | null,
    from: RepositoryReadStatus,
    signals: SkillSignal[],
  ): Promise<boolean>;
  /** Replaces the skill signals and coverage of a read whose file reads were cut short by the rate limit. */
  saveSkillSignals(read: RepositoryRead, signals: SkillSignal[]): Promise<void>;
  /** Each of the candidate's read sources (not pending) with its coverage, stored skill signals and their version. */
  skillInputs(
    workspaceId: string,
    candidateId: string,
  ): Promise<{ sourceId: string; coverage: Coverage; signals: SkillSignal[]; signalsVersion: number }[]>;
  /** The candidates with a read repository whose signals an older classifier version found (AIV-P1-182). */
  outdatedCandidates(workspaceId: string): Promise<string[]>;
  /** Replaces the source's grades for the rubric version. */
  replaceGrades(workspaceId: string, sourceId: string, rubricVersionId: string, grades: SkillGradeRow[]): Promise<void>;
  listGrades(workspaceId: string, candidateId: string, rubricVersionId: string): Promise<SkillGradeView[]>;
  /** Inserts `source` (unless null), then its items and merged pull requests. */
  insertItems(source: EvidenceSource | null, items: EvidenceItem[], pulls: MergedPullRequestRow[]): Promise<void>;
  /** "owner/name#12" for every merged pull request already recorded for the candidate. */
  knownPullRequests(workspaceId: string, candidateId: string): Promise<Set<string>>;
  /** Her own GitHub logins (lower case: supplied, or her CV profile's) and each merged pull request with its source. */
  pullRequestOrigins(
    workspaceId: string,
    candidateId: string,
  ): Promise<{
    logins: string[];
    pulls: { sourceId: string; repository: string; mergedBy: string | null; selfMerged: boolean }[];
  }>;
};

export type RepositoryPorts = Pick<Ports, 'publishRecorded' | 'authorize' | 'newId' | 'now'> & {
  readStoreFor(tx: Tx): RepositoryReadStore;
  /** Writes `RepositoryReadRequested.v1` to the outbox in `tx`. */
  publishReadRequested(tx: Tx, source: EvidenceSource): Promise<void>;
  /** Writes `RepositoryRefreshRequested.v1` to the outbox in `tx`; without a `dedupeKey` every request is its own. */
  publishRefreshRequested(
    tx: Tx,
    request: { workspaceId: string; candidateId: string; jobId: string; at: Date; dedupeKey?: string },
  ): Promise<void>;
};

export type RequestRepositoryReadInput = {
  candidateId: string;
  /** https://github.com/<owner>/<repository>; only public repositories are read. */
  url: string;
  /** Only the login the candidate supplied, never one derived from a name, an email or the repository owner. */
  githubLogin: string | null;
  /** Emails the candidate verified with us, zod-checked by the caller; commits by these count as theirs. */
  emails: string[];
  synthetic: boolean;
  via?: RepositoryVia;
};

export type RepositoryReadView = Omit<RepositoryRead, 'githubLogin' | 'emails' | 'url'> & {
  /** Null unless read: nothing is scored from a fork or an inaccessible repository. */
  share: { numerator: number; denominator: number } | null;
  authorship: AuthorshipClass | null;
  strengthCap: Strength | null;
};

const CHECK_METHOD = 'Commit history';
const PULL_REQUEST_CHECK_METHOD = 'Merged pull request';

/** The measured authorship of a read repository; null unless read. */
export function authorshipOf(read: RepositoryRead) {
  const { totalCommits, authoredCommits, generatedOnlyCommits, generatedChecked, commitsTruncated } = read;
  if (read.status !== 'read' || totalCommits === null || authoredCommits === null) return null;
  return {
    totalCommits,
    authoredCommits,
    generatedOnlyCommits: generatedOnlyCommits ?? 0,
    generatedChecked: generatedChecked ?? 0,
    truncated: commitsTruncated ?? false,
  };
}

/**
 * Stores a pending repository source and queues its read (`RepositoryReadRequested.v1`), once per candidate and
 * normalised URL: a second request returns the first read's source id and queues nothing. No authorisation here:
 * `requestRepositoryRead` authorises a person; the system callers (the `ApplicationReceived.v1` handler, CV parsing
 * AIV-P1-025) run in the workspace of their envelope.
 */
export async function queueRepositoryRead(
  ports: Pick<RepositoryPorts, 'readStoreFor' | 'publishReadRequested' | 'newId' | 'now'>,
  tx: Tx,
  workspaceId: string,
  input: RequestRepositoryReadInput,
): Promise<{ sourceId: string; queued: boolean }> {
  const repo = parseRepositoryUrl(input.url);
  if (!repo) throw new EvidenceError('repository_url');
  const githubLogin = input.githubLogin === null ? null : normaliseLogin(input.githubLogin);
  if (githubLogin !== null && !isGitHubLogin(githubLogin)) throw new EvidenceError('github_login');
  const at = ports.now();
  const url = `https://github.com/${repo.owner}/${repo.name}`;
  const source: EvidenceSource = {
    id: ports.newId(),
    workspaceId,
    candidateId: input.candidateId,
    kind: 'repository',
    label: repo.name,
    url,
    blobFileId: null,
    capturedAt: at,
    checkedAt: null,
    checkMethod: null,
    synthetic: input.synthetic,
    createdAt: at,
    textFingerprint: null,
  };
  const existing = await ports.readStoreFor(tx).insertOrGet(source, {
    workspaceId,
    sourceId: source.id,
    candidateId: input.candidateId,
    url,
    githubLogin,
    emails: [...new Set(input.emails.map((e) => e.trim().toLowerCase()).filter(Boolean))],
    via: input.via ?? null,
    status: 'pending',
    totalCommits: null,
    authoredCommits: null,
    generatedOnlyCommits: null,
    generatedChecked: null,
    commitsTruncated: null,
    languages: null,
    pushedAt: null,
    hasTests: null,
    hasCi: null,
    filesInspected: null,
    coverageGap: null,
    skillSignalsVersion: SKILL_SIGNALS_VERSION,
  });
  // shortcut: an existing read keeps the login and emails it was queued with, so a login supplied later (first arrival
  // without one) is not used, even by stale re-reads; fill a null login on the existing read once the apply form collects
  // logins (AIV-P3-008).
  if (existing) return { sourceId: existing, queued: false };
  await ports.publishReadRequested(tx, source);
  return { sourceId: source.id, queued: true };
}

/** An application's arrival as the intake module stores it. */
export type Arrival = {
  personId: string;
  links: string[];
  githubLogin: string | null;
  fileIds: string[];
  /** The confirmed batch it was added in (AIV-P1-104); null when it has none. */
  batchId: string | null;
  /** The applicant agreed on the careers page that the hiring team may read what they sent (AIV-P3-008). */
  consented: boolean;
};

export type ArrivalPorts = Pick<RepositoryPorts, 'readStoreFor' | 'publishReadRequested' | 'newId' | 'now'> &
  Pick<CvPorts, 'cvStoreFor' | 'publishParseRequested'> &
  Pick<LinkPorts, 'linkStoreFor' | 'publishLinkReadRequested'> & {
    readArrival(tx: Tx, workspaceId: string, sourceId: string): Promise<Arrival | null>;
    // shortcut: identifier emails are what the applicant supplied, not proven to be theirs; require proof of control
    // when email verification exists.
    /**
     * The candidate's email identifiers: commits by these count as theirs. Never the record's CV contact, which anyone
     * can write into a CV (AIV-P1-087).
     */
    readPerson(
      tx: Tx,
      workspaceId: string,
      personId: string,
    ): Promise<{ identifierEmails: string[]; synthetic: boolean } | null>;
    /** A workspace file's purpose (the files module), or null when there is no such file. */
    readFilePurpose(tx: Tx, workspaceId: string, fileId: string): Promise<string | null>;
    /** An arrival with no confirmed batch was not read: the source id only (AIV-P1-104). */
    logRefused(ids: { sourceId: string }): void;
    /** Opaque ids only, never the link, login, emails, file name or content type (AGENTS.md 1.2). */
    logQueued(
      kind: 'repository' | 'cv' | 'link',
      ids: { sourceId: string; candidateId: string; queued: boolean },
    ): void;
  };

/**
 * The `ApplicationReceived.v1` handler's work: one read per GitHub repository link on the arrival (AIV-P1-076), by
 * the login the candidate supplied (dropped when it is not a valid login, never guessed) and their email identifiers
 * (never CV contact), one CV parse per file of purpose `cv` on the arrival, for the arrival's own person (AIV-P1-079), and one
 * link read per other link (AIV-P1-077), which stays on the application as a plain link too. Any other file is not a CV.
 */
export async function queueArrivalReads(ports: ArrivalPorts, tx: Tx, workspaceId: string, sourceId: string) {
  const arrival = await ports.readArrival(tx, workspaceId, sourceId);
  if (!arrival) return;
  // SAFETY: nothing of a recruiter-added CV is read, parsed or sent to the model before its batch was confirmed, or the
  // applicant themselves consented on the careers page.
  if (!arrival.batchId && !arrival.consented) return ports.logRefused({ sourceId });
  const links = arrival.links.filter((link) => parseRepositoryUrl(link));
  if (arrival.links.length === 0 && arrival.fileIds.length === 0) return;
  const person = await ports.readPerson(tx, workspaceId, arrival.personId);
  if (!person) return;
  const candidateId = arrival.personId;
  const login = arrival.githubLogin && normaliseLogin(arrival.githubLogin);
  for (const url of links) {
    const read = await queueRepositoryRead(ports, tx, workspaceId, {
      candidateId,
      url,
      githubLogin: login && isGitHubLogin(login) ? login : null,
      emails: person.identifierEmails,
      synthetic: person.synthetic,
    });
    ports.logQueued('repository', { sourceId: read.sourceId, candidateId, queued: read.queued });
  }
  // A link too long to keep is left on the application only, so it cannot fail the arrival's other reads.
  const plain = arrival.links.filter(
    (link) => !parseRepositoryUrl(link) && link.trim() !== '' && link.trim().length <= MAX_LINK_LENGTH,
  );
  for (const url of new Set(plain)) {
    const read = await queueLinkRead(ports, tx, workspaceId, {
      candidateId,
      url,
      label: LINK_LABEL,
      synthetic: person.synthetic,
    });
    ports.logQueued('link', { sourceId: read.sourceId, candidateId, queued: read.queued });
  }
  for (const fileId of new Set(arrival.fileIds)) {
    if ((await ports.readFilePurpose(tx, workspaceId, fileId)) !== 'cv') continue;
    const parse = await queueCvParse(ports, tx, workspaceId, { candidateId, fileId, synthetic: person.synthetic });
    ports.logQueued('cv', { sourceId: parse.sourceId, candidateId, queued: parse.queued });
  }
}

export function repositoryReadUseCases(ports: RepositoryPorts) {
  const { readStoreFor, publishRefreshRequested, authorize, now } = ports;
  return {
    /** Stores a pending repository source and asks the worker to read it (`evidence.repository.read`). */
    async requestRepositoryRead(
      ctx: WorkspaceContext,
      input: RequestRepositoryReadInput,
    ): Promise<{ sourceId: string }> {
      await authorize(ctx, 'candidate.create');
      const { sourceId } = await queueRepositoryRead(ports, ctx.tx, ctx.workspaceId, input);
      return { sourceId };
    },

    async getRepositoryRead(ctx: WorkspaceContext, sourceId: string): Promise<RepositoryReadView | null> {
      await authorize(ctx, 'candidate.view');
      const found = await readStoreFor(ctx.tx).find(ctx.workspaceId, sourceId);
      if (!found) return null;
      const { githubLogin, emails: _emails, url: _url, ...read } = found.read;
      const authorship = authorshipOf(found.read);
      const cls = authorship && classifyAuthorship(authorship);
      return {
        ...read,
        share: authorship && authorshipShare(authorship),
        authorship: cls,
        strengthCap: cls && strengthCapOf(cls, githubLogin !== null),
      };
    },

    /** Queues `evidence.repository.refresh-stale` for the candidate on the job (`RepositoryRefreshRequested.v1`). */
    async requestRepositoryRefresh(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<void> {
      await authorize(ctx, 'candidate.create');
      await publishRefreshRequested(ctx.tx, { workspaceId: ctx.workspaceId, candidateId, jobId, at: now() });
    },

    async listRepositorySkillGrades(
      ctx: WorkspaceContext,
      candidateId: string,
      rubricVersionId: string,
    ): Promise<SkillGradeView[]> {
      await authorize(ctx, 'candidate.view');
      return readStoreFor(ctx.tx).listGrades(ctx.workspaceId, candidateId, rubricVersionId);
    },
  };
}

type WorkerPorts = Pick<RepositoryPorts, 'readStoreFor' | 'publishRecorded' | 'newId' | 'now'> & {
  github: GitHubPort;
  /** Whether a job the candidate applied to has an approved rubric with a testing competency (AIV-P1-186). */
  testingRubric(tx: Tx, workspaceId: string, candidateId: string): Promise<boolean>;
};

/** The approved rubric version of a job and its competencies, read in the worker's transaction (jobs module). */
export type ApprovedRubricPort = (
  tx: Tx,
  workspaceId: string,
  jobId: string,
) => Promise<{
  id: string;
  competencies: { id: string; name: string; evidenceExpected: string; weightPercent: number }[];
} | null>;

type Found = { read: RepositoryRead; source: EvidenceSource };

/**
 * The worker job `evidence.repository.read`: reads the repository, its skill signals and the candidate's merged pull
 * requests, then stores everything in `tx` at the end, so a GitHubRateLimited or failed call midway writes nothing. A
 * source no longer pending (a redelivery, or a rescheduled duplicate) is left alone, except one whose file reads the
 * rate limit cut short: only its files are read again. Returns when to try again when the rate limit cut them short.
 */
// shortcut: every GitHub call (up to ~400 for a large repository) runs inside the consumer's workspace transaction and
// message lock (auto-renewed by the Service Bus SDK); fetch before opening the write transaction if pilot reads hold a
// connection too long or outlive the lock.
export async function readRepository(
  ports: WorkerPorts,
  tx: Tx,
  workspaceId: string,
  sourceId: string,
): Promise<{ retryAt: Date | null }> {
  const store = ports.readStoreFor(tx);
  const found = await store.find(workspaceId, sourceId);
  if (found?.read.status === 'pending') return readSource(ports, tx, found);
  if (found?.read.status === 'read' && found.read.coverageGap === 'rate_limited') return rereadFiles(ports, tx, found);
  return { retryAt: null };
}

/**
 * The worker job `evidence.repository.refresh-stale` (AIV-P1-072), run before a decision pack rests on the candidate's
 * repository evidence (the pack page, AIV-P2-011, enqueues it): re-reads each stale source (one metadata call per source
 * decides), then grades every read source against the job's approved rubric version. A rate limit stops the re-reads:
 * that source's writes roll back and the reset time is returned, so the job is rescheduled. A source still on an older
 * classifier version is then graded "Could not check" (rate_limited), never from its old signals (AIV-P1-182).
 */
export async function refreshStaleRepositorySources(
  ports: WorkerPorts & { approvedRubric: ApprovedRubricPort },
  tx: Tx,
  workspaceId: string,
  candidateId: string,
  jobId: string,
): Promise<{ retryAt: Date | null }> {
  // shortcut: holds FOR UPDATE locks on the candidate's reads across every GitHub call of the refresh, inside the
  // consumer transaction; fetch before locking if pilot refreshes hold connections or locks too long. A copy redelivered
  // meanwhile waits on the inbox row, fails after the 10 s lock timeout (AIV-P1-088) and spends a delivery, so it can
  // dead-letter while the first copy finishes.
  const { github, now, approvedRubric } = ports;
  const store = ports.readStoreFor(tx);
  let retryAt: Date | null = null;
  for (const found of await store.lockForCandidate(workspaceId, candidateId)) {
    const repo = found.source.url ? parseRepositoryUrl(found.source.url) : null;
    if (!repo) continue;
    try {
      // A savepoint per source, so a rate limit midway rolls back that source's re-read; one whose file reads it cut
      // short is retried whole, so no grade rests on a partial scan.
      await tx.transaction(async (sp) => {
        const meta = await github.repository(repo.owner, repo.name);
        if (!isStale(found.source, now(), meta?.pushedAt ?? null, found.read.skillSignalsVersion)) return;
        const read = await readSource(ports, sp, found, meta);
        if (read.retryAt) throw new GitHubRateLimited(read.retryAt);
      });
    } catch (error) {
      if (!(error instanceof GitHubRateLimited)) throw error;
      retryAt = error.resetAt;
      break;
    }
  }
  const rubric = await approvedRubric(tx, workspaceId, jobId);
  if (rubric) await gradeSources(store, workspaceId, candidateId, rubric, retryAt !== null);
  return { retryAt };
}

/**
 * Grades every read repository source of the candidate against the rubric version from its stored skill signals; no
 * GitHub call (AIV-P1-027 grades before it maps). `rateLimited`: a refresh stopped on the rate limit, so a source still
 * on an older classifier version waits for its re-read as "Could not check", never graded from its old signals.
 */
export async function gradeSources(
  store: RepositoryReadStore,
  workspaceId: string,
  candidateId: string,
  rubric: { id: string; competencies: { id: string; name: string; evidenceExpected: string }[] },
  rateLimited = false,
): Promise<void> {
  const targets = targetSkills(rubric.competencies);
  for (const { sourceId, coverage, signals, signalsVersion } of await store.skillInputs(workspaceId, candidateId)) {
    // shortcut: a skill a competency only implies is graded only with a signal, so a waiting read shows no grade for it
    // (never NO_EVIDENCE) rather than "Could not check"; grade implied targets too if pilot recruiters miss it.
    const waiting = rateLimited && signalsVersion < SKILL_SIGNALS_VERSION;
    const covered: Coverage = waiting ? { ...coverage, gap: 'rate_limited' } : coverage;
    await store.replaceGrades(workspaceId, sourceId, rubric.id, gradeTargets(targets, signals, covered));
  }
}

/**
 * The one-off re-read after a classifier change (AIV-P1-182), in one workspace's transaction: queues
 * `RepositoryRefreshRequested.v1` once per candidate with a read on an older classifier version and each job they
 * applied to (`jobsForCandidate`, the intake module's). Returns how many it asked for; the dedupe key per candidate, job
 * and classifier version makes a second run queue nothing new.
 */
export async function queueOutdatedRefreshes(
  ports: Pick<RepositoryPorts, 'readStoreFor' | 'publishRefreshRequested' | 'now'> & {
    jobsForCandidate(tx: Tx, workspaceId: string, candidateId: string): Promise<string[]>;
  },
  tx: Tx,
  workspaceId: string,
): Promise<number> {
  let requested = 0;
  for (const candidateId of await ports.readStoreFor(tx).outdatedCandidates(workspaceId))
    for (const jobId of await ports.jobsForCandidate(tx, workspaceId, candidateId)) {
      await ports.publishRefreshRequested(tx, {
        workspaceId,
        candidateId,
        jobId,
        at: ports.now(),
        dedupeKey: `repository-reread:${candidateId}:${jobId}:v${SKILL_SIGNALS_VERSION}`,
      });
      requested++;
    }
  return requested;
}

/** Reads one repository source, pending or (on a refresh) stale; `known` is its metadata when the caller has it. */
async function readSource(
  ports: WorkerPorts,
  tx: Tx,
  found: Found,
  known?: GitHubRepository | null,
): Promise<{ retryAt: Date | null }> {
  const { publishRecorded, newId, now, github } = ports;
  const store = ports.readStoreFor(tx);
  const { read, source } = found;
  const { workspaceId, sourceId } = read;
  const who = { login: read.githubLogin, emails: read.emails };
  const repo = source.url ? parseRepositoryUrl(source.url) : null;
  const meta = known !== undefined ? known : repo && (await github.repository(repo.owner, repo.name));
  // A fork or an inaccessible repository is never measured; the candidate's work counts there only through pull
  // requests merged upstream, which are read whatever this repository turns out to be.
  // shortcut: decided when the read runs, so a read before the rubric is approved fetches no test files; re-read on
  // RubricApproved.v1 if pilot recruiters approve rubrics after applications arrive.
  const measured =
    repo && meta && !meta.private && !meta.fork
      ? await measure(
          github,
          repo,
          meta,
          commitIdentityOf(read, repo.owner),
          await ports.testingRubric(tx, workspaceId, read.candidateId),
        )
      : null;
  // Pull requests are found by their author's login: with none supplied there is nothing to search by.
  const pulls = who.login
    ? await mergedElsewhere(github, who.login, await store.knownPullRequests(workspaceId, read.candidateId))
    : [];

  const checkedAt = now();
  const base = { workspaceId, candidateId: read.candidateId, synthetic: source.synthetic, createdAt: checkedAt };
  const status = measured ? 'read' : meta && !meta.private ? 'fork' : 'not_accessible';
  const finished = await store.finish(
    {
      ...read,
      ...(measured?.read ?? { filesInspected: null, coverageGap: 'unreadable' }),
      status,
      skillSignalsVersion: SKILL_SIGNALS_VERSION,
    },
    checkedAt,
    measured ? CHECK_METHOD : null,
    read.status,
    measured?.signals ?? [],
  );
  if (!finished) return { retryAt: null };
  if (measured) {
    const item: EvidenceItem = {
      ...base,
      sourceId,
      id: newId(),
      excerpt: authorshipExcerpt(measured.authorship),
      excerptSpan: null,
      provenance: 'submitted',
      strength: itemStrength(measured.authorship),
      limit: who.login ? AUTHORSHIP_LIMIT : `${NO_LOGIN_LIMIT} ${AUTHORSHIP_LIMIT}`,
    };
    // AIV-P1-186: each test plan or spec file read is an excerpt of this source, cited by its path, mapped with it.
    // shortcut: text aimed at the AI is cut out but not kept as an "Unusual content" note for a person, as link and
    // document reads keep it; store the notes once the repository source shows notes on the profile.
    const files = measured.testFiles.flatMap(({ path, text }) => {
      const excerpt = testFileExcerpt(text, detectUnusualContent(text));
      return excerpt === null
        ? []
        : [
            {
              ...item,
              id: newId(),
              excerpt,
              excerptSpan: path,
              strength: 'supporting' as const,
              limit: TEST_FILE_LIMIT,
            },
          ];
    });
    await store.insertItems(null, [item, ...files], []);
    // A re-read is a new event for the same source, so it needs its own key; the earlier item stays as history.
    // shortcut: a re-read appends an authorship item and both list under the source, beside the mapped copies of
    // AIV-P1-027 (which maps only the newest); the evidence-profile ticket must show only the newest per source.
    const key = read.status === 'pending' ? undefined : `source:${sourceId}:${checkedAt.toISOString()}`;
    // A re-read for a newer classifier says so, so the score change it leads to is audited with why (AIV-P1-182).
    const outdated = read.status !== 'pending' && read.skillSignalsVersion < SKILL_SIGNALS_VERSION;
    await publishRecorded(
      tx,
      source,
      [item, ...files].map((i) => i.id),
      key,
      outdated ? SKILL_SIGNALS_VERSION : undefined,
    );
  }

  // Each upstream repository is the source its merged pull requests cite, never the repository read above.
  for (const repository of new Set(pulls.map((pr) => pr.repository))) {
    const prSource: EvidenceSource = {
      ...base,
      id: newId(),
      kind: 'repository',
      label: repository.split('/')[1] ?? repository,
      url: `https://github.com/${repository}`,
      blobFileId: null,
      capturedAt: checkedAt,
      checkedAt,
      checkMethod: PULL_REQUEST_CHECK_METHOD,
      textFingerprint: null,
    };
    const items: EvidenceItem[] = [];
    const rows: MergedPullRequestRow[] = [];
    for (const pr of pulls.filter((p) => p.repository === repository)) {
      const id = newId();
      items.push({
        ...base,
        sourceId: prSource.id,
        id,
        excerpt: mergedPullRequestExcerpt(pr, who.login ?? ''),
        excerptSpan: `${pr.repository}#${pr.number}`,
        provenance: 'submitted',
        // Corroboration by another maintainer's merge is decided in AIV-P1-029, not here.
        strength: 'supporting',
        limit: MERGED_PULL_REQUEST_LIMIT,
      });
      rows.push({
        ...pr,
        workspaceId,
        itemId: id,
        candidateId: read.candidateId,
        selfMerged: isSelfMerged(pr, who.login ?? ''),
      });
    }
    await store.insertItems(prSource, items, rows);
    await publishRecorded(
      tx,
      prSource,
      items.map((i) => i.id),
    );
  }
  // After the last write, so a read that fails before it logs nothing.
  // shortcut: an oversized test plan or spec, and a rate limit that cut the test files short, are recorded in the log
  // only, never shown to a person or retried; store them per file once the profile lists a repository's unread files.
  if (measured?.testsOversized)
    log.info({ 'evidence.source_id': sourceId, code: 'oversized_file' }, 'repository read: test file too large');
  if (measured?.testsRateLimited)
    log.info({ 'evidence.source_id': sourceId, code: 'rate_limited' }, 'repository read: test files cut short');
  return { retryAt: measured?.retryAt ?? null };
}

/**
 * Reads the files of a read the rate limit cut short again, keeping its commit measurements. Grades are not redone
 * here: every refresh grades every read source again.
 */
async function rereadFiles(ports: WorkerPorts, tx: Tx, { read, source }: Found): Promise<{ retryAt: Date | null }> {
  const repo = source.url ? parseRepositoryUrl(source.url) : null;
  const meta = repo && (await ports.github.repository(repo.owner, repo.name));
  if (!repo || !meta || meta.private || meta.fork) return { retryAt: null };
  const tree = await ports.github.tree(repo.owner, repo.name, meta.defaultBranch);
  // shortcut: the retry reads only the signal files, so test files the rate limit cut short (AIV-P1-186) wait for the
  // next stale re-read; read them here too if pilot reads hit the limit.
  const scan = await readSkillSignals(ports.github, repo, meta.defaultBranch, tree);
  await ports
    .readStoreFor(tx)
    .saveSkillSignals({ ...read, ...scan.coverage, skillSignalsVersion: SKILL_SIGNALS_VERSION }, scan.signals);
  return { retryAt: scan.retryAt };
}

/**
 * Skill signals from the listing and the bounded set of files `selectFiles` picks (AIV-P1-072). File contents stay in
 * memory and are dropped here; only signals (and a testing competency's test files) are returned. A rate limit during
 * the signal-file reads ends them and is recorded as the coverage gap, with when to try again; one during the test-file
 * reads ends those and is only flagged (`testsRateLimited`).
 */
async function readSkillSignals(
  github: GitHubPort,
  repo: { owner: string; name: string },
  ref: string,
  tree: Awaited<ReturnType<GitHubPort['tree']>>,
  testing = false,
): Promise<{
  signals: SkillSignal[];
  coverage: { filesInspected: number; coverageGap: CoverageGap | null };
  retryAt: Date | null;
  testFiles: { path: string; text: string }[];
  testsOversized: number;
  testsRateLimited: boolean;
}> {
  const { selected, capped, oversized } = selectFiles(tree.entries);
  const signals = pathSignals(tree.entries.map((e) => e.path));
  const gaps = new Set<CoverageGap>();
  let retryAt: Date | null = null;
  const read = async (path: string) => {
    if (retryAt) return null;
    try {
      const text = await github.fileText(repo.owner, repo.name, path, ref);
      if (text === null) gaps.add('unreadable');
      return text;
    } catch (error) {
      if (!(error instanceof GitHubRateLimited)) throw error;
      gaps.add('rate_limited');
      retryAt = error.resetAt;
      return null;
    }
  };
  for (const path of selected) {
    const text = await read(path);
    if (text !== null) signals.push(...fileSignals(path, text));
  }
  if (tree.truncated) gaps.add('truncated_listing');
  if (capped) gaps.add('file_cap');
  if (oversized.length) gaps.add('oversized_file');
  // The coverage and retry come from the signal files alone: a test plan or spec grades nothing, so reading one (or
  // failing to) never turns a skill into "Could not check".
  const coverage = {
    filesInspected: tree.entries.filter((e) => !isIgnoredPath(e.path)).length,
    coverageGap: COVERAGE_GAPS.find((gap) => gaps.has(gap)) ?? null,
  };
  // Gaps the test-file reads below add come after the coverage is built, so they do not count.
  const signalsRetryAt = retryAt;
  // AIV-P1-186: for a testing competency, the test plan and a sample of the only runner's specs, kept as excerpts.
  const tests = testing ? selectTestFiles(tree.entries, signals) : { selected: [], oversized: [] };
  const testFiles: { path: string; text: string }[] = [];
  for (const path of tests.selected) {
    const text = await read(path);
    if (text !== null) testFiles.push({ path, text });
  }
  return {
    testFiles,
    testsOversized: tests.oversized.length,
    testsRateLimited: retryAt !== signalsRetryAt,
    signals,
    coverage,
    retryAt: signalsRetryAt,
  };
}

async function measure(
  github: GitHubPort,
  repo: { owner: string; name: string },
  meta: GitHubRepository,
  who: CommitIdentity,
  testing: boolean,
) {
  const [languages, tree, { commits, truncated }] = await Promise.all([
    github.languages(repo.owner, repo.name),
    github.tree(repo.owner, repo.name, meta.defaultBranch),
    github.commits(repo.owner, repo.name, COMMIT_LIST_CAP),
  ]);
  const authored = commits.filter((c) => isAuthoredBy(c, who));
  const checked = authored.slice(0, GENERATED_CHECK_CAP);
  let generatedOnly = 0;
  for (const commit of checked)
    if (isGeneratedOnly(await github.changedPaths(repo.owner, repo.name, commit.sha))) generatedOnly++;
  const scan = await readSkillSignals(github, repo, meta.defaultBranch, tree, testing);
  const authorship = {
    totalCommits: commits.length,
    authoredCommits: authored.length,
    generatedOnlyCommits: generatedOnly,
    generatedChecked: checked.length,
    truncated,
  };
  return {
    authorship,
    signals: scan.signals,
    retryAt: scan.retryAt,
    testFiles: scan.testFiles,
    testsOversized: scan.testsOversized,
    testsRateLimited: scan.testsRateLimited,
    read: {
      ...detectTestsAndCi(tree.entries.map((e) => e.path)),
      ...scan.coverage,
      totalCommits: authorship.totalCommits,
      authoredCommits: authorship.authoredCommits,
      generatedOnlyCommits: generatedOnly,
      generatedChecked: checked.length,
      commitsTruncated: truncated,
      languages,
      pushedAt: meta.pushedAt,
    },
  };
}

// shortcut: reads the first 100 merged pull requests search returns; page further when a pilot candidate has more.
async function mergedElsewhere(github: GitHubPort, login: string, known: Set<string>): Promise<MergedPullRequest[]> {
  const found = (await github.mergedPullRequests(login)).filter(
    (pr) => pr.owner.toLowerCase() !== login && !known.has(`${pr.owner}/${pr.name}#${pr.number}`),
  );
  const forks = new Map<string, boolean>();
  const pulls: MergedPullRequest[] = [];
  for (const pr of found) {
    const repository = `${pr.owner}/${pr.name}`;
    if (!forks.has(repository)) forks.set(repository, (await github.repository(pr.owner, pr.name))?.fork ?? true);
    if (forks.get(repository)) continue;
    const detail = await github.pullRequest(pr.owner, pr.name, pr.number);
    if (detail) pulls.push({ repository, number: pr.number, ...detail });
  }
  return pulls;
}
