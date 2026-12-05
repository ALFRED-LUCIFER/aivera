// The worker host (ADR-002: composition only): the outbox relay (AIV-P0-014) and the queue consumers (AIV-P0-015),
// with health and readiness on an internal port.
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { initTelemetry } from '@credalent/observability/init';
import { z } from 'zod';
import { mapsEvidence } from './mapping.ts';

const env = z
  .object({
    // Consumers sign in as aivera_app; without a password, with the identity in AZURE_CLIENT_ID (packages/db).
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    // The relay signs in as aivera_relay with its own identity, RELAY_CLIENT_ID (infra/modules/messaging.bicep).
    RELAY_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    AZURE_CLIENT_ID: z.string().optional(),
    RELAY_CLIENT_ID: z.string().optional(),
    // The fully qualified namespace, `<name>.servicebus.windows.net`; Entra sign-in only (infra/modules/messaging.bicep).
    AZURE_SERVICE_BUS_NAMESPACE: z.string().min(1),
    APPLICATIONINSIGHTS_CONNECTION_STRING: z.string().optional(),
    // Email (AIV-P0-017): the ACS endpoint, its verified-domain sender, and the send log's column key (Key Vault).
    ACS_ENDPOINT: z.url({ protocol: /^https$/ }),
    EMAIL_SENDER: z.email(),
    NOTIFICATIONS_ENCRYPTION_KEY: z.string().min(1),
    // GitHub evidence (AIV-P1-026): the GitHub App's id, PEM private key (Key Vault) and installation id; all or none.
    GITHUB_APP_ID: z.string().min(1).optional(),
    GITHUB_APP_PRIVATE_KEY: z.string().min(1).optional(),
    GITHUB_APP_INSTALLATION_ID: z.string().min(1).optional(),
    PORT: z.coerce.number().int().default(8080),
    // Uploads (AIV-P0-016): on and with the blob endpoint, the worker settles each upload from Defender's scan result.
    // Without either it never settles one, so uploads stay pending: fail closed (the worker never skips the scan).
    // shortcut: malware scanning off in dev (synthetic data, owner decision 20 Nov 2026); the pilot sets MALWARE_SCANNING=on
    MALWARE_SCANNING: z.enum(['on', 'off']).default('on'),
    // The catalogue draft eval (AIV-P2-048): `on` only where the `jobs` queue exists (infra/modules/messaging.bicep sets
    // it with the queue). Off, its requests stay unmapped in jobs.outbox, where an unmapped type fails alone: mapped to a
    // missing queue, every refused send would hold back the rest of the batch, RubricApproved.v1 included.
    CATALOGUE_EVAL: z.enum(['on', 'off']).default('off'),
    AZURE_STORAGE_BLOB_URL: z.url({ protocol: /^https$/ }).optional(),
    // CV parsing and document reads (AIV-P1-025, AIV-P1-028): Document Intelligence on the AI resource, signed in with
    // AZURE_CLIENT_ID's identity. Set, with AZURE_STORAGE_BLOB_URL, the worker reads clean CVs and documents; the model
    // comes from AI_PROVIDER or AZURE_OPENAI_RESOURCE_NAME (packages/ai providerFromEnv).
    AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT: z.url({ protocol: /^https$/ }).optional(),
    // Evidence mapping (AIV-P1-027): the AI Foundry resource, called with the app identity; or AI_PROVIDER=fake in
    // local and dev (packages/ai providerFromEnv). Without either, evidence is recorded but not mapped.
    AZURE_OPENAI_RESOURCE_NAME: z.string().min(1).optional(),
    AI_PROVIDER: z.enum(['fake']).optional(),
  })
  .refine(
    (e) =>
      [e.GITHUB_APP_ID, e.GITHUB_APP_PRIVATE_KEY, e.GITHUB_APP_INSTALLATION_ID].every((v) => v === undefined) ||
      [e.GITHUB_APP_ID, e.GITHUB_APP_PRIVATE_KEY, e.GITHUB_APP_INSTALLATION_ID].every((v) => v !== undefined),
    'Set GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY and GITHUB_APP_INSTALLATION_ID together, or none of them',
  )
  .parse(process.env);

// Before the other imports, so their instrumentation is patched (packages/observability/src/init.ts).
initTelemetry('worker', env.APPLICATIONINSIGHTS_CONNECTION_STRING);

const { credentialFor } = await import('./credentials.ts');
const { ServiceBusClient } = await import('@azure/service-bus');
const { PersonCreatedV1 } = await import('@credalent/candidates');
const { createAiClient, providerFromEnv } = await import('@credalent/ai');
const { ASSESSMENT_QUEUE, createAssessmentHandlers, createGuideDrafter, readAssessmentAsSystem } =
  await import('@credalent/assessment/composition');
const { createAudit } = await import('@credalent/audit/composition');
const { createContactRecorder, nameUnnamedPerson, readPersonAsSystem } =
  await import('@credalent/candidates/composition');
const {
  CvParseRequestedV1,
  DocumentReadRequestedV1,
  ContradictionResolvedV1,
  EvidenceMappedV1,
  EvidenceMappingRequestedV1,
  EvidenceRecordedV1,
  EvidenceRequestAnsweredV1,
  EvidenceRequestOpenedV1,
  EvidenceRequestQuietV1,
  EvidenceRequestSentV1,
  GitHubProfileExpandRequestedV1,
  LinkReadRequestedV1,
  RepositoryReadRequestedV1,
  RepositoryRefreshRequestedV1,
} = await import('@credalent/evidence');
const {
  createApplicationReceivedHandler,
  createEvidenceMappingHandlers,
  createFileReadHandlers,
  createFollowUpHandlers,
  createNotDeliveredHandler,
  createLinkReadHandler,
  createProfileExpansionHandler,
  createRepositoryReadHandler,
  createRequestAnsweredHandler,
  createRepositoryRefreshHandler,
  EVIDENCE_QUEUE,
  readEvidenceChangesAsSystem,
  readEvidenceForJobAsSystem,
} = await import('@credalent/evidence/composition');
const { createIdentity } = await import('@credalent/identity/composition');
const { DecisionsRecordedV1, HireCompletedV1, PackMembersAddedV1, PackReadyV1 } = await import('@credalent/decisions');
const { defaultTimeZone } = await import('@credalent/i18n');
const { createPackReminderSweep, createPackSummaryHandlers, PACK_SUMMARY_QUEUE, readDecisionsAsSystem } =
  await import('@credalent/decisions/composition');
const { InterviewCompletedV1, InterviewScheduledV1, MeetingSummarySubmittedV1 } = await import('@credalent/interviews');
const {
  createGuideHandlers,
  createSummaryHandlers,
  createTranscriptPurgeJob,
  isInterviewerAsSystem,
  readInterviewJobAsSystem,
  SUMMARY_QUEUE,
} = await import('@credalent/interviews/composition');
const { createHireHandler, createInterviewHandlers, createPackReadyHandler, createShortlistHandler, INSIGHTS_QUEUE } =
  await import('@credalent/insights/composition');
const { ApplicationReceivedV1, SheetImportRequestedV1 } = await import('@credalent/intake');
const {
  createApplicationReads,
  createDecisionStageHandler,
  createSheetImportHandler,
  readApplicationIdAsSystem,
  readApplicationSourceAsSystem,
} = await import('@credalent/intake/composition');
const { createAiTokenBudget, createWorkspaceDirectory } = await import('@credalent/workspaces/composition');
const { CatalogueEvalRequestedV1, JobPublishedV1, JobUnpublishedV1, RubricApprovedV1 } =
  await import('@credalent/jobs');
const {
  CATALOGUE_EVAL_QUEUE,
  createApprovedRubricReads,
  createCatalogueEvalHandler,
  readJobDomainAsSystem,
  readJobHiringOwnerAsSystem,
} = await import('@credalent/jobs/composition');
const { evaluateCatalogue, runBudget } = await import('@credalent/ai/evals');
const { EmailNotDeliveredV1, EmailQueuedV1 } = await import('@credalent/notifications');
const { createEmailHandler, createReminderQueue, NOTIFICATIONS_QUEUE } =
  await import('@credalent/notifications/composition');
const { FileCleanV1, FileRejectedV1 } = await import('@credalent/files');
const {
  createBlobStore,
  createCleanFileReader,
  createCvLinkFetcher,
  createFiles,
  readFilePurposeAsSystem,
  SCAN_RESULTS_QUEUE,
} = await import('@credalent/files/composition');
const { createDb, isReachable } = await import('@credalent/db');
const { createConsumer, decide } = await import('@credalent/db/consumer');
const { createRelay } = await import('@credalent/db/relay');
const { log } = await import('@credalent/observability');
const { acknowledgeUnhandled, createScheduler, subscribe, systemConsumer, toMessage, UNHANDLED_QUEUE } =
  await import('./serviceBus.ts');

// The module schemas with an outbox table, and each event type's queue (the consuming module's). A publishing module's
// ticket adds its schema, its events and their queue (infra/modules/messaging.bicep).
// shortcut: `files` (FileClean.v1, FileRejected.v1) is left out until something consumes them (CV parsing, AIV-P1-025):
// its events wait unsent in files.outbox rather than retry with no queue; that ticket adds the schema and the mapping.
const githubApp = env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY && env.GITHUB_APP_INSTALLATION_ID;
// Each evidence integration's events are mapped only when its consumer runs: an event with no handler is dead-lettered
// on arrival, while an unmapped one waits in its outbox (retried by the relay) until the owner configures it.
const fileReading = Boolean(env.AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT && env.AZURE_STORAGE_BLOB_URL);
// shortcut: `files` (FileClean.v1, FileRejected.v1) is relayed only with file reading, their one consumer (AIV-P1-025).
// `interviews` is relayed for MeetingSummarySubmitted.v1 (AIV-P1-115), InterviewScheduled.v1 (the guide, AIV-P2-003,
// and insights) and InterviewCompleted.v1 (insights, AIV-P2-024).
// `decisions` is relayed for PackReady.v1 and PackMembersAdded.v1, the pack summaries (AIV-P2-011), and for
// DecisionsRecorded.v1, the stage change in intake (AIV-P2-012).
const OUTBOXES = [
  'candidates',
  'jobs',
  'intake',
  'evidence',
  'notifications',
  'interviews',
  'decisions',
  ...(fileReading ? ['files'] : []),
  // Last, so a fault in one schema never holds back the recruiter outboxes above it.
  'candidate_accounts',
];
// Evidence mapping (AIV-P1-027) consumes evidence and rubric changes when the worker has a model and the evidence queue
// has its consumer (the GitHub App or file reading, below), and its EvidenceMapped.v1 is scored on `assessment`;
// otherwise they go to `assessment` directly (AIV-P1-031), so the evidence queue never receives an event nothing handles.
const model = env.AZURE_OPENAI_RESOURCE_NAME !== undefined || env.AI_PROVIDER === 'fake';
const mapping = mapsEvidence({ model, githubApp: !!githubApp, fileReading });
const catalogueEval = model && env.CATALOGUE_EVAL === 'on';
const QUEUES: Record<string, string> = {
  // Nothing handles a new person yet: completed on arrival by `acknowledgeUnhandled`, its row kept in candidates.outbox.
  [PersonCreatedV1.type]: UNHANDLED_QUEUE,
  // shortcut: nothing consumes a withdrawn consent yet (applying is AIV-P3-008, erasure AIV-P3-014), so it is completed
  // on arrival; its row stays in candidate_accounts.outbox. Those tickets map it to their queue.
  // The type is a literal: the worker is a recruiter app and may not import candidate-accounts (ADR-009).
  'ConsentWithdrawn.v1': UNHANDLED_QUEUE,
  [RubricApprovedV1.type]: mapping ? EVIDENCE_QUEUE : ASSESSMENT_QUEUE,
  [EvidenceRecordedV1.type]: mapping ? EVIDENCE_QUEUE : ASSESSMENT_QUEUE,
  [EvidenceMappingRequestedV1.type]: EVIDENCE_QUEUE,
  [EvidenceMappedV1.type]: ASSESSMENT_QUEUE,
  [ContradictionResolvedV1.type]: ASSESSMENT_QUEUE,
  // A pasted meeting summary to analyse (AIV-P1-115): always consumed; with no model its summary is marked "could not
  // be analysed" instead of waiting for ever.
  [MeetingSummarySubmittedV1.type]: SUMMARY_QUEUE,
  // A pack's members to summarise (AIV-P2-011): always consumed; with no model each is stored "Summary unavailable".
  [PackReadyV1.type]: PACK_SUMMARY_QUEUE,
  [PackMembersAddedV1.type]: PACK_SUMMARY_QUEUE,
  // A hiring owner's recorded decisions (AIV-P2-012): intake moves each decided candidate's stage. Always consumed.
  // shortcut: on the pack summaries' queue, which every environment has; move both to a `decisions` queue
  // (infra/modules/messaging.bicep) when the decision email drafts (AIV-P2-073) add a consumer of their own.
  [DecisionsRecordedV1.type]: PACK_SUMMARY_QUEUE,
  // A recorded hire (AIV-P2-032): the insights read model counts it. Always consumed, on the same shared queue.
  [HireCompletedV1.type]: PACK_SUMMARY_QUEUE,
  // A recruiter's sheet import (AIV-P1-103): read and its CV links fetched wherever there is Blob storage to read it from
  // and store the CVs in; otherwise its requests wait in intake.outbox.
  // shortcut: on the pack summaries' queue like DecisionsRecorded.v1 above, which every environment has; move it to an
  // `intake` queue (infra/modules/messaging.bicep) with the decisions one.
  ...(env.AZURE_STORAGE_BLOB_URL && { [SheetImportRequestedV1.type]: PACK_SUMMARY_QUEUE }),
  // shortcut: nothing consumes these yet (applying from the candidate site is AIV-P3-008), so they are completed on
  // arrival like PersonCreated.v1 above; that ticket's consumer maps them to its own queue.
  [JobPublishedV1.type]: UNHANDLED_QUEUE,
  [JobUnpublishedV1.type]: UNHANDLED_QUEUE,
  // Interviews scheduled and held, counted by the insights read model (AIV-P2-024), and a scheduled interview's guide
  // (AIV-P2-003; with no model it is stored "could not be generated"): one queue, so createConsumer runs both handlers.
  // Always consumed.
  [InterviewScheduledV1.type]: INSIGHTS_QUEUE,
  [InterviewCompletedV1.type]: INSIGHTS_QUEUE,
  [EmailQueuedV1.type]: NOTIFICATIONS_QUEUE,
  // An email that was not delivered (AIV-P1-170): the evidence module marks its request "Not delivered". Always
  // consumed, as the follow-ups keep the evidence queue's consumer running everywhere.
  [EmailNotDeliveredV1.type]: EVIDENCE_QUEUE,
  // The catalogue draft eval (AIV-P2-048) runs only with a model and CATALOGUE_EVAL=on; otherwise its requests wait in
  // jobs.outbox, and the page says the run could not run once it times out.
  ...(catalogueEval && { [CatalogueEvalRequestedV1.type]: CATALOGUE_EVAL_QUEUE }),
  ...(githubApp && {
    [RepositoryReadRequestedV1.type]: EVIDENCE_QUEUE,
    [RepositoryRefreshRequestedV1.type]: EVIDENCE_QUEUE,
    [GitHubProfileExpandRequestedV1.type]: EVIDENCE_QUEUE,
  }),
  // Arrivals queue repository reads (AIV-P1-076) and CV parses (AIV-P1-079), so they are consumed once either is; the
  // other kind's requests wait in evidence.outbox until its integration is configured.
  ...((githubApp || fileReading) && { [ApplicationReceivedV1.type]: EVIDENCE_QUEUE }),
  // CV parsing and document reads (AIV-P1-025, AIV-P1-028): each waits for its file's scan; a clean file runs it, a
  // rejected one ends it.
  ...(fileReading && {
    [CvParseRequestedV1.type]: EVIDENCE_QUEUE,
    [DocumentReadRequestedV1.type]: EVIDENCE_QUEUE,
    // Link reads (AIV-P1-077) are switched on with the other evidence reads.
    [LinkReadRequestedV1.type]: EVIDENCE_QUEUE,
    // A candidate's sent answers become evidence (AIV-P1-042) only where their files and links can be read.
    [EvidenceRequestAnsweredV1.type]: EVIDENCE_QUEUE,
    [FileCleanV1.type]: EVIDENCE_QUEUE,
    [FileRejectedV1.type]: EVIDENCE_QUEUE,
  }),
  // A sent request's automatic follow-ups (AIV-P1-040): always consumed, as the quiet flag needs no email.
  [EvidenceRequestSentV1.type]: EVIDENCE_QUEUE,
  // shortcut: nothing consumes a request's other outcomes yet, so they are completed on arrival like PersonCreated.v1;
  // My desk (AIV-P2-017) reads the request's status, and a consumer of its own maps them. Answered.v1 goes to the
  // evidence queue with file reading on (AIV-P1-042, above), and otherwise waits in evidence.outbox.
  [EvidenceRequestOpenedV1.type]: UNHANDLED_QUEUE,
  [EvidenceRequestQuietV1.type]: UNHANDLED_QUEUE,
};

const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => stop.abort());
const now = () => new Date();

const appDb = createDb(env.DATABASE_URL);
// The sheet import's CV fetches commit their own rows while the delivery holds an appDb connection, up to 8 at once per
// delivery (AIV-P1-103): their own two connections keep them from draining the receivers' pool. Connects only when used.
const cvFetchDb = createDb(env.DATABASE_URL, { max: 2 });
// Two connections: the readiness probe must not wait behind a relay pass held up by a Service Bus timeout.
const relayDb = createDb(env.RELAY_DATABASE_URL, {
  max: 2,
  ...(env.RELAY_CLIENT_ID && { clientId: env.RELAY_CLIENT_ID }),
});
// Two identities: Data Sender for the relay's, Data Receiver for the app's (infra/modules/messaging.bicep).
// One quick try per send: the relay retries with its own back-off, and a long SDK retry would hold the claimed rows.
const relayBus = new ServiceBusClient(env.AZURE_SERVICE_BUS_NAMESPACE, credentialFor(env.RELAY_CLIENT_ID), {
  retryOptions: { maxRetries: 0, timeoutInMs: 10_000 },
});
const appCredential = credentialFor(env.AZURE_CLIENT_ID);
const appBus = new ServiceBusClient(env.AZURE_SERVICE_BUS_NAMESPACE, appCredential);

const senders = new Map<string, ReturnType<typeof relayBus.createSender>>();
const senderFor = (queue: string) => {
  let sender = senders.get(queue);
  if (!sender) senders.set(queue, (sender = relayBus.createSender(queue)));
  return sender;
};

const { identifiersOf } = await import('./identifiers.ts');

// Each queue's handlers, exported by the consuming module's infrastructure. A consuming module's ticket adds its queue.
// shortcut: nothing consumes `candidates` yet, so PersonCreated.v1 dead-letters after its 14-day TTL and raises the dead-letter alert; add its consumer or drop the mapping with the first candidates handler (duplicate merge, AIV-P1-018, runs in the request and needs none)
const CONSUMERS: Record<string, Parameters<typeof createConsumer>[0]['handlers']> = {
  [NOTIFICATIONS_QUEUE]: [
    createEmailHandler({
      encryptionKey: env.NOTIFICATIONS_ENCRYPTION_KEY,
      now,
      acs: {
        endpoint: env.ACS_ENDPOINT,
        senderAddress: env.EMAIL_SENDER,
        // The app identity holds the email sender role on the ACS resource (infra/modules/communication.bicep).
        token: async () => {
          const token = await appCredential.getToken('https://communication.azure.com/.default');
          if (!token) throw new Error('No Entra token for Azure Communication Services');
          return token.token;
        },
      },
    }),
  ],
  // Scores candidates when their mapped evidence or the job's approved rubric changes (AIV-P1-031), and makes each
  // stored result's first pass (AIV-P1-020).
  [ASSESSMENT_QUEUE]: createAssessmentHandlers({
    audit: createAudit(appDb, now),
    ...createApprovedRubricReads(),
    evidenceForJob: readEvidenceForJobAsSystem,
    applications: createApplicationReads(),
    ai: model
      ? createAiClient({ provider: providerFromEnv(process.env, appCredential), budget: createAiTokenBudget(appDb) })
      : undefined,
    identifiersOf,
    now,
  }),
};
// The catalogue draft eval (AIV-P2-048, ADR-013 point 12): the golden sets live against this environment's deployment,
// each run within liveTokenCap and the platform eval budget's tokens left today, never a workspace's budget.
if (catalogueEval)
  CONSUMERS[CATALOGUE_EVAL_QUEUE] = [
    createCatalogueEvalHandler({
      now,
      evaluate: async (keys, tokensLeftToday) => {
        const budget = runBudget(tokensLeftToday);
        const ai = createAiClient({ provider: providerFromEnv(process.env, appCredential), budget });
        return { ...(await evaluateCatalogue(ai, keys)), tokens: budget.used() };
      },
    }),
  ];
// The evidence handlers share the queue, each registered with its reader: an unknown event type is dead-lettered.
const evidenceHandlers: NonNullable<(typeof CONSUMERS)[string]> = [];
// Rate-limited reads and AI work held back by the daily budget are scheduled with the relay's sender: the worker-only
// identity holding Data Sender (infra/modules/messaging.bicep); the app identity, shared with the web app, stays receive-only.
const scheduler = createScheduler(senderFor);
// The meeting-summary analysis (AIV-P1-115, AIV-P2-097) proposes ratings a person may fill the scorecard draft with; it
// applies nothing.
// Names are read only to remove them from the summary before the model sees it.
const identity = createIdentity(appDb, { trustedIssuer: 'worker: reads display names only' });
(CONSUMERS[SUMMARY_QUEUE] ??= []).push(
  ...createSummaryHandlers({
    ai: model
      ? createAiClient({ provider: providerFromEnv(process.env, appCredential), budget: createAiTokenBudget(appDb) })
      : undefined,
    ...createApprovedRubricReads(),
    identifiersOf,
    memberName: async (userId) => (await identity.getUser(userId))?.displayName ?? null,
    scheduler,
    now,
  }),
);
// The interview guide (AIV-P2-003): questions and an optional live task per evidence gap, stored once when the
// interview gets its time. Guidance for the interviewer: it changes no score, stage or status.
(CONSUMERS[SUMMARY_QUEUE] ??= []).push(
  ...createGuideHandlers({
    draftGuide: createGuideDrafter({
      ai: model
        ? createAiClient({ provider: providerFromEnv(process.env, appCredential), budget: createAiTokenBudget(appDb) })
        : undefined,
      ...createApprovedRubricReads(),
      evidence: readEvidenceForJobAsSystem,
      changes: readEvidenceChangesAsSystem,
      jobOf: readJobDomainAsSystem,
      identifiersOf,
    }),
    audit: createAudit(appDb, now),
    now,
  }),
);
// The decision pack's cited strengths, risks, Round 1 finding and recommendation per member (AIV-P2-011): written once
// when the member joins, never inside the page's request. It recommends only; it moves no stage.
(CONSUMERS[PACK_SUMMARY_QUEUE] ??= []).push(
  ...createPackSummaryHandlers({
    ai: model
      ? createAiClient({ provider: providerFromEnv(process.env, appCredential), budget: createAiTokenBudget(appDb) })
      : undefined,
    ...createApprovedRubricReads(),
    snapshot: readAssessmentAsSystem,
    evidence: readEvidenceForJobAsSystem,
    identifiersOf,
    scheduler,
    now,
  }),
);
// The stage after a recorded decision (AIV-P2-012): "Round 2 shortlist" or "Not advanced", audited as the hiring owner's.
(CONSUMERS[PACK_SUMMARY_QUEUE] ??= []).push(
  createDecisionStageHandler({
    event: DecisionsRecordedV1,
    decisionsOf: readDecisionsAsSystem,
    audit: createAudit(appDb, now),
  }),
);
// The insights read models (AIV-P2-024): interviews and recorded shortlist decisions, as opaque ids, for the metrics on
// Main and Desk. The shortlist job runs on the decisions event's own queue, beside intake's stage job.
(CONSUMERS[INSIGHTS_QUEUE] ??= []).push(
  ...createInterviewHandlers({
    scheduled: InterviewScheduledV1,
    completed: InterviewCompletedV1,
    interviewJobOf: readInterviewJobAsSystem,
    heldByHiringOwner: async (tx, workspaceId, interviewId, jobId) =>
      isInterviewerAsSystem(tx, workspaceId, interviewId, await readJobHiringOwnerAsSystem(tx, workspaceId, jobId)),
  }),
);
// Packs made ready (time to decision, AIV-P2-026) and recorded hires (AIV-P2-032) on the decisions events' own queue.
(CONSUMERS[PACK_SUMMARY_QUEUE] ??= []).push(
  createShortlistHandler({ event: DecisionsRecordedV1, decisionsOf: readDecisionsAsSystem }),
  createPackReadyHandler({ event: PackReadyV1 }),
  createHireHandler({ event: HireCompletedV1, applicationOf: readApplicationIdAsSystem }),
);
// The sheet import's steps (AIV-P1-103): its header row, then its rows and their CV links, each fetched behind the SSRF
// guard into quarantine for Defender's scan. Nothing is added to a job here; the recruiter confirms that.
if (env.AZURE_STORAGE_BLOB_URL) {
  const blobs = createBlobStore({ url: env.AZURE_STORAGE_BLOB_URL, credential: appCredential });
  (CONSUMERS[PACK_SUMMARY_QUEUE] ??= []).push(
    createSheetImportHandler({
      readCleanFile: createCleanFileReader(blobs),
      fetchCv: createCvLinkFetcher({ db: cvFetchDb, blobs, malwareScanning: env.MALWARE_SCANNING === 'on', now }),
    }),
  );
}
if (mapping)
  evidenceHandlers.push(
    ...createEvidenceMappingHandlers({
      db: appDb,
      ai: createAiClient({ provider: providerFromEnv(process.env, appCredential), budget: createAiTokenBudget(appDb) }),
      ...createApprovedRubricReads(),
      applications: createApplicationReads(),
      readPerson: readPersonAsSystem,
      scheduler,
      now,
    }),
  );
else
  log.warn(
    'Evidence mapping off: it needs an AI model and the GitHub App or file reading; evidence is recorded but not mapped',
  );
if (githubApp || fileReading)
  evidenceHandlers.push(
    createApplicationReceivedHandler({
      readArrival: readApplicationSourceAsSystem,
      readPerson: readPersonAsSystem,
      readFilePurpose: readFilePurposeAsSystem,
      now,
    }),
  );
if (env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY && env.GITHUB_APP_INSTALLATION_ID) {
  const github = {
    appId: env.GITHUB_APP_ID,
    privateKey: env.GITHUB_APP_PRIVATE_KEY,
    installationId: env.GITHUB_APP_INSTALLATION_ID,
  };
  // The jobs a candidate applied to and their approved rubrics: a testing competency reads test files (AIV-P1-186).
  const testingReads = { ...createApprovedRubricReads(), jobsForCandidate: createApplicationReads().jobsForCandidate };
  evidenceHandlers.push(
    createRepositoryReadHandler({ github, scheduler, now, ...testingReads }),
    createProfileExpansionHandler({ github, scheduler, now }),
    createRepositoryRefreshHandler({ github, scheduler, now, ...testingReads }),
  );
}
// shortcut: without the GitHub App, repository reads (and, without CV parsing too, arrivals) wait unsent in their
// outboxes until the owner provisions the app and its Key Vault secrets (AIV-P1-074).
else log.warn('GitHub App not configured: repository reads are not consumed');
if (fileReading && env.AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT && env.AZURE_STORAGE_BLOB_URL) {
  const ai = createAiClient({
    provider: providerFromEnv(process.env, appCredential),
    budget: createAiTokenBudget(appDb),
  });
  evidenceHandlers.push(
    ...createFileReadHandlers({
      db: appDb,
      documentIntelligence: {
        endpoint: env.AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT,
        // The app identity holds Cognitive Services User on the AI resource (infra/modules/ai.bicep, AIV-P1-135).
        token: async () => {
          const token = await appCredential.getToken('https://cognitiveservices.azure.com/.default');
          if (!token) throw new Error('No Entra token for Document Intelligence');
          return token.token;
        },
      },
      ai,
      readCleanFile: createCleanFileReader(
        createBlobStore({ url: env.AZURE_STORAGE_BLOB_URL, credential: appCredential }),
      ),
      recordContact: createContactRecorder(),
      readPerson: readPersonAsSystem,
      namePerson: nameUnnamedPerson,
      audit: createAudit(appDb, now),
      scheduler,
      now,
    }),
    createLinkReadHandler({ now }),
    createRequestAnsweredHandler({ now }),
  );
}
// shortcut: without Document Intelligence, CV parses, document reads and link reads stay pending and their events wait unsent in
// evidence.outbox and files.outbox until AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT is set (Azure: infra/modules/worker.bicep,
// AIV-P1-135; local: .env.local).
else log.warn('Document Intelligence not configured: CV parses, document reads and link reads are not consumed');
// Automatic follow-ups (AIV-P1-040) in every environment: reminders go only to requests a person emailed with follow-up
// on, which exist only where the web app may send (OUTBOUND, AIV-P1-165); a link request is only ever flagged quiet.
// shortcut: the worker reads no OUTBOUND, so an environment switched from on to off still reminds requests emailed
// before; give the worker OUTBOUND (worker.bicep) and a null queueReminder when off if an environment is ever switched.
evidenceHandlers.push(
  ...createFollowUpHandlers({
    scheduler,
    ...createReminderQueue({ encryptionKey: env.NOTIFICATIONS_ENCRYPTION_KEY, now }),
    audit: createAudit(appDb, now),
    now,
  }),
);
evidenceHandlers.push(
  createNotDeliveredHandler({ event: EmailNotDeliveredV1, now }) as (typeof evidenceHandlers)[number],
);
CONSUMERS[EVIDENCE_QUEUE] = evidenceHandlers;

// Defender's scan results, which Event Grid puts on their own queue (infra/modules/storage.bicep): Event Grid events,
// not outbox envelopes, so not through createConsumer. A settled file ignores a redelivery, so no inbox is needed.
// Invalid bodies are dead-lettered at once; any other failure backs off and is redelivered, up to 10 times.
const scanResults =
  env.MALWARE_SCANNING === 'on' && env.AZURE_STORAGE_BLOB_URL
    ? (() => {
        const files = createFiles({
          db: appDb,
          // Scan results carry no member: every request-context call is refused here.
          workspaces: { authorize: () => Promise.reject(new Error('no request context in the worker')) },
          audit: createAudit(appDb, now),
          blobs: createBlobStore({ url: env.AZURE_STORAGE_BLOB_URL, credential: appCredential }),
          malwareScanning: true,
          now,
        });
        const receiver = appBus.createReceiver(SCAN_RESULTS_QUEUE);
        const subscription = subscribe(
          receiver,
          systemConsumer(
            'Defender scan results; each settles only the file its blob path names, in that workspace',
            async (delivery) => {
              try {
                await files.handleScanResult(delivery.body);
                await delivery.complete();
              } catch (error) {
                if (error instanceof z.ZodError) return delivery.deadLetter('invalid payload');
                log.warn({ err: error, area: 'files' }, 'scan result failed');
                // The consumers' retry table: back off under the lock, then dead-letter after 10 deliveries (AIV-P0-015).
                const settlement = decide('failed', delivery.deliveryCount);
                if (settlement.action === 'deadLetter') return delivery.deadLetter(settlement.reason);
                if (settlement.action === 'abandon')
                  await sleep(settlement.delayMs, undefined, { signal: stop.signal }).catch(() => undefined);
                await delivery.abandon();
              }
            },
          ),
        );
        return { receiver, subscription };
      })()
    : null;

// The queue of the events nothing handles yet has its consumer too (AIV-P1-165): dev held 29 active messages on it.
const unhandledReceiver = appBus.createReceiver(UNHANDLED_QUEUE);
const unhandled = {
  receiver: unhandledReceiver,
  subscription: subscribe(
    unhandledReceiver,
    systemConsumer(
      'events with no handler yet: nothing is read or written, and only the event id is logged',
      acknowledgeUnhandled,
    ),
  ),
};

const consumers = Object.entries(CONSUMERS).map(([queue, handlers]) => {
  const consumer = createConsumer({ db: appDb, queue, handlers, now, signal: stop.signal });
  const receiver = appBus.createReceiver(queue);
  return { consumer, receiver, subscription: subscribe(receiver, consumer.handle) };
});

// Internal port only (no ingress): Container Apps probes.
const health = createServer((request, response) => {
  if (request.url === '/health')
    return response.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
  if (request.url !== '/ready') return response.writeHead(404).end();
  void Promise.all([isReachable(appDb, 2000), isReachable(relayDb, 2000)]).then(([app, relay]) => {
    const failing = [...(app ? [] : ['postgres']), ...(relay ? [] : ['postgres-relay'])];
    response
      .writeHead(failing.length ? 503 : 200, { 'content-type': 'application/json' })
      .end(JSON.stringify(failing.length ? { status: 'unavailable', failing } : { status: 'ok' }));
  });
}).listen(env.PORT);

const relayOnce = createRelay({
  db: relayDb,
  schemas: OUTBOXES,
  queueFor: (type) => QUEUES[type],
  send: (queue, envelope) => senderFor(queue).sendMessages(toMessage(envelope), { abortSignal: stop.signal }),
  now,
  signal: stop.signal,
});

// The daily purge of transcript lines past retention (AIV-P2-099), on the worker's one replica (worker.bicep).
const purgeTranscripts = systemConsumer(
  'purge transcripts past retention: every workspace in its own transaction, under its RLS',
  createTranscriptPurgeJob({
    db: appDb,
    audit: createAudit(appDb, now),
    workspaceIds: async () => (await createWorkspaceDirectory(appDb).listStatuses()).map((w) => w.id),
    now,
  }),
);
const PURGE_EVERY_MS = 24 * 60 * 60_000;
let purgedAt = 0;

// The shortlist reminders after their answer-by day (AIV-P1-268), every 10 minutes on the worker's one replica. Only
// links whose email was queued are reminded: where OUTBOUND is off none was, so nothing is (as the evidence follow-ups'
// shortcut above says, the worker reads no OUTBOUND).
// shortcut: every workspace's day ends at Asia/Dubai midnight (defaultTimeZone); read the workspace's time zone once
// workspaces have one.
const remindShortlists = systemConsumer(
  'remind shared shortlists past their answer-by day: every active workspace in its own transaction, under its RLS',
  createPackReminderSweep({
    db: appDb,
    audit: createAudit(appDb, now),
    reminders: createReminderQueue({ encryptionKey: env.NOTIFICATIONS_ENCRYPTION_KEY, now }),
    workspaceIds: async () =>
      (await createWorkspaceDirectory(appDb).listStatuses()).filter((w) => w.status === 'active').map((w) => w.id),
    timeZone: defaultTimeZone,
    now,
  }),
);
const REMIND_EVERY_MS = 10 * 60_000;
let remindedAt = 0;

log.info('worker started');
while (!stop.signal.aborted) {
  try {
    await relayOnce();
  } catch (error) {
    log.error({ err: error }, 'outbox relay pass failed');
  }
  // On start, then once a day. Idempotent, so a restart that runs it again purges nothing new.
  if (now().getTime() - purgedAt >= PURGE_EVERY_MS) {
    purgedAt = now().getTime();
    try {
      // Counts only, never a transcript's text (AGENTS.md 1.2).
      log.info(await purgeTranscripts(), 'transcripts past retention purged');
    } catch (error) {
      log.error({ 'error.type': error instanceof Error ? error.name : 'unknown' }, 'transcript purge failed');
    }
  }
  if (now().getTime() - remindedAt >= REMIND_EVERY_MS) {
    remindedAt = now().getTime();
    try {
      // Counts only, never a client or candidate (AGENTS.md 1.2).
      log.info(await remindShortlists(), 'shortlist reminders swept');
    } catch (error) {
      log.error({ 'error.type': error instanceof Error ? error.name : 'unknown' }, 'shortlist reminder sweep failed');
    }
  }
  // One pass a second keeps an event's send within the 5 seconds of AIV-P0-014.
  await sleep(1000, undefined, { signal: stop.signal }).catch(() => undefined);
}

// Shutdown: stop receiving, let messages in flight complete (or abandon those waiting out a back-off), then close.
// A message whose lock lapses meanwhile is redelivered by Service Bus, never lost.
const receiving = [...consumers, unhandled, ...(scanResults ? [scanResults] : [])];
await Promise.all(receiving.map(({ subscription }) => subscription.close()));
await Promise.all(consumers.map(({ consumer }) => consumer.drain()));
await Promise.all(receiving.map(({ receiver }) => receiver.close()));
// The relay pass in progress finished above, so every claimed row is marked sent or scheduled for retry.
await Promise.all([...senders.values()].map((sender) => sender.close()));
await Promise.all([relayBus.close(), appBus.close()]);
await Promise.all([appDb.$client.end(), cvFetchDb.$client.end(), relayDb.$client.end()]);
health.close();
log.info('worker stopped');
