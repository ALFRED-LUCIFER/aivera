// An application links one person to one job and records every way it arrived (AIV-P1-017).

/**
 * Where an application came from, as the Inbox shows it; `recruiter` is a link a member added (AIV-P1-076),
 * `spreadsheet` a row of an imported CSV or Excel file (AIV-P1-103).
 */
export const SOURCES = [
  'linkedin',
  'careers_page',
  'referral',
  'email',
  'whatsapp',
  'recruiter',
  'spreadsheet',
] as const;
export type Source = (typeof SOURCES)[number];

/**
 * Where an application stands. There is no rejected stage: nothing rejects a candidate automatically, and a person
 * who decides against one records it in the decision pack (AIV-P1-114: `interview` once a person chose them for
 * interview; AGENTS.md 1.5). `round2_shortlist` and `not_advanced` follow the hiring owner's recorded decision
 * (AIV-P2-012): "Not advanced" stays in the ranking and can join a later pack.
 */
export const STAGES = [
  'new',
  'first_pass_done',
  'assessing',
  'interview',
  'in_process',
  'in_pool',
  'withdrawn',
  'round2_shortlist',
  'not_advanced',
] as const;
export type Stage = (typeof STAGES)[number];

/** Not yet assessed: the Inbox's applications (AIV-P1-021), until a person assesses them fully or decides otherwise. */
export const NOT_YET_ASSESSED: readonly Stage[] = ['new', 'first_pass_done'];

/**
 * Whether choosing for interview (AIV-P1-114) skips the application: already chosen (`interview`), or past Round 1 by
 * the hiring owner's recorded decision (AIV-P2-012). A new choice would give a second Round 1 interview, or silently
 * reverse a recorded outcome, so it is skipped and the preview says why.
 */
export const chosenOrDecided = (stage: Stage) =>
  stage === 'interview' || stage === 'round2_shortlist' || stage === 'not_advanced';

/** A hiring owner's recorded decision on a decision pack, as `DecisionsRecorded.v1`'s consumer reads it (AIV-P2-012). */
export type RecordedDecision = {
  candidateId: string;
  decision: 'advance' | 'hold' | 'do_not_advance';
  decidedBy: string;
  note: string;
};

/** The stage a recorded decision moves an application to; `hold` keeps the stage it has. */
export const stageAfter = (decision: RecordedDecision['decision']): Stage | null =>
  decision === 'advance' ? 'round2_shortlist' : decision === 'do_not_advance' ? 'not_advanced' : null;

/**
 * Who moves an application's stage: a person with their reason, or a system job (a worker job, the demo seed).
 * The decisions consumer moves as the hiring owner whose recorded decision it applies (AIV-P2-012).
 */
export type StageActor = { kind: 'user'; userId: string; reason: string } | { kind: 'system' };

/**
 * Refuses a move to "Not advanced" by anything but a person with a reason (AIV-P1-032, AGENTS.md 1.5): no worker job,
 * assistant or schedule rejects anyone. Every stage move goes through the store's `moveStage`, which calls this first.
 */
export function assertMayMove(to: Stage, by: StageActor): void {
  // shortcut: `withdrawn` stays open to a system job because nothing writes it yet; a recruiter-initiated withdrawal joins this guard when it is built.
  if (to !== 'not_advanced') return;
  if (by.kind !== 'user') throw new IntakeError('person_required');
  if (!by.reason.trim()) throw new IntakeError('decision_reason_required');
}

/** The longest reason a recruiter may give for choosing people for interview (AIV-P1-114). */
export const CHOICE_REASON_MAX = 500;

/** The most CVs one confirmed batch takes: "200 per save" (AIV-P1-101, AIV-P1-165), the Import artboard's batch size. */
export const MAX_BATCH_ARRIVALS = 200;

/** How many applications one Inbox bulk move takes (AIV-P1-023). */
export const MAX_INBOX_MOVE = 50;

export type Application = {
  id: string;
  workspaceId: string;
  personId: string;
  jobId: string;
  stage: Stage;
  /** When the first source arrived. */
  receivedAt: Date;
  submittedToClientAt: Date | null;
};

/** One arrival of an application. A second arrival for the same person and job adds a source, not an application. */
export type ApplicationSource = {
  id: string;
  workspaceId: string;
  applicationId: string;
  source: Source;
  receivedAt: Date;
  /** Blob file ids of the CV and other files (AIV-P0-016); opaque, never the file name. */
  fileIds: string[];
  /** Portfolio or repository links the candidate sent, or a member added. */
  links: string[];
  /** The GitHub login the candidate supplied, never one derived from their name, email or a repository owner. */
  githubLogin: string | null;
  /** The CV's hash as the arrival identified the person by it (AIV-P1-022: the same CV sent to several jobs), or null. */
  cvHash: string | null;
  /**
   * The confirmed batch a member added it in (AIV-P1-104); null for an arrival with none, which the worker never reads.
   * Links later added to an application inherit its batch.
   */
  batchId: string | null;
  /** The apply form's random key for a careers-page arrival (AIV-P3-008), else null: one form is one application. */
  applyKey: string | null;
  /** The applicant's own consent from the careers page (AIV-P3-008): the worker reads an arrival that has it, batch or not. */
  applicantConsented: boolean;
};

/** One confirmation that the recruiter is responsible for the right to process the CVs added together (AIV-P1-104). */
export type ImportBatch = {
  id: string;
  workspaceId: string;
  jobId: string;
  confirmedBy: string;
  confirmedAt: Date;
  /** The message key shown at confirmation, e.g. `import.rightToProcess.v1`: a new wording is a new key. */
  wordingKey: string;
  /** The key's version suffix, e.g. `v1`. */
  wordingVersion: string;
  cvs: number;
};

const WORDING_KEY = /^import\.rightToProcess\.(v[1-9]\d{0,3})$/;

/** The version suffix of a confirmation wording key, or null when the key is not one (the key comes from the app, never the browser). */
export const wordingVersion = (key: string): string | null => WORDING_KEY.exec(key)?.[1] ?? null;

/**
 * What the check before adding says about one CV (AIV-P1-102), before anyone is added: the person the same CV file
 * already belongs to, if any (only the same file is the same person before the CV is read, AIV-P1-025), and where that
 * person already is. `displayName` is personal data: never log a check.
 */
export type CvCheck = {
  /** The person the CV would be filed under, or null for someone new. */
  personId: string | null;
  /** Their name on the record, or null when new or still unnamed. */
  displayName: string | null;
  onJob: boolean;
  /** The titles of the person's other jobs. */
  alsoIn: string[];
  /** Their latest submission to this job's client, on any of its jobs: a warning, never a block. */
  submitted: { client: string; at: Date } | null;
};

/**
 * Where a person already is, from their applications: on this job, the titles of their other jobs, and when they were
 * last submitted to this job's client (none for a team's own job). Jobs the context cannot see are skipped.
 */
export function placesOf(
  job: { jobId: string; clientId: string | null },
  applications: { jobId: string; submittedToClientAt: Date | null }[],
  jobs: Map<string, { title: string; clientId: string | null }>,
): { onJob: boolean; alsoIn: string[]; submittedAt: Date | null } {
  let submittedAt: Date | null = null;
  const alsoIn: string[] = [];
  for (const a of applications) {
    const other = jobs.get(a.jobId);
    if (!other) continue;
    if (a.jobId !== job.jobId) alsoIn.push(other.title);
    const sameClient = job.clientId !== null && other.clientId === job.clientId;
    if (sameClient && a.submittedToClientAt && (!submittedAt || a.submittedToClientAt > submittedAt))
      submittedAt = a.submittedToClientAt;
  }
  return { onJob: applications.some((a) => a.jobId === job.jobId), alsoIn, submittedAt };
}

/**
 * Field names in this module's contract that hold candidate personal data (AGENTS.md 1.2), for the telemetry scrubber
 * (AIV-P0-018) to register. Never log them.
 */
export const PERSONAL_DATA_FIELDS = ['links', 'githubLogin', 'cvHash'] as const;

const MESSAGES = {
  job_not_found: 'Job not found',
  application_not_found: 'Application not found',
  confirmation_required: 'Confirm you are responsible for the right to process these CVs.',
  invalid_wording: 'Unknown confirmation wording',
  not_synthetic: 'Only a synthetic demo workspace can be purged.',
  not_on_job: 'This candidate has not applied to this job',
  reason_required: 'Give a reason for this choice',
  person_required: 'Only a person can make this decision',
  decision_reason_required: 'Add a reason so the decision can be explained',
  batch_too_large: 'Too many CVs in one save',
  batch_already_added: 'These CVs were already added',
  sheet_not_found: 'Sheet import not found',
  sheet_not_ready: 'This sheet import is not at that step',
  invalid_mapping: 'Choose a different column for each field, with Name and Email set',
  consent_required: 'The applicant must agree before applying',
  already_applied: 'This person has already applied to this job',
} as const;

export type IntakeErrorCode = keyof typeof MESSAGES;

/** A refused intake operation. The message never repeats the refused value (AGENTS.md 1.2). */
export class IntakeError extends Error {
  readonly code: IntakeErrorCode;
  constructor(code: IntakeErrorCode) {
    super(MESSAGES[code]);
    this.name = 'IntakeError';
    this.code = code;
  }
}
