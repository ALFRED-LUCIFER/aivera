// Builds the insights module for an app (ADR-002: only apps and test suites import this).
import type { AuditContract } from '@credalent/audit';
import type { Tx } from '@credalent/db';
import type { Handler } from '@credalent/db/consumer';
import type { EventDefinition } from '@credalent/db/outbox';
import { log } from '@credalent/observability';
import type { WorkspaceContext, WorkspacesContract } from '@credalent/workspaces';
import { dashboardUseCases } from './application/dashboard.ts';
import { metricUseCases } from './application/metrics.ts';
import type { InsightsContract } from './contracts/index.ts';
import type { RoleEvidence } from './domain/evidence.ts';
import { insightsStore, readModelWriter } from './infrastructure/repository.ts';
import { inbox } from './infrastructure/schema.ts';

// For the demo seed (tools/seed), which writes the read models' history as the consumers below would.
export { readModelWriter } from './infrastructure/repository.ts';

// shortcut: the read-model consumers share the `assessment` queue, which every environment already has and consumes,
// so the pilot needs no infrastructure change; give insights its own queue (infra/modules/messaging.bicep) when its
// consumers' volume shows on the assessment queue's lag.
export const INSIGHTS_QUEUE = 'assessment';

/**
 * `rolesEvidence` is every open job with an approved rubric and its ranking's strength words, composed by the app from
 * the jobs and assessment contracts (insights has no package edge to either); without it, evidence coverage and thin
 * evidence read as nothing ranked. `now` is the injected clock (AGENTS.md 3.9).
 */
export function createInsights(
  workspaces: Pick<WorkspacesContract, 'authorize' | 'getSettings'>,
  audit: Pick<AuditContract, 'record'>,
  rolesEvidence: (ctx: WorkspaceContext) => Promise<RoleEvidence[]> = async () => [],
  now: () => Date = () => new Date(),
): InsightsContract {
  const ports = {
    storeFor: insightsStore,
    authorize: (ctx: WorkspaceContext, action: Parameters<WorkspacesContract['authorize']>[1]) =>
      workspaces.authorize(ctx, action),
    rolesEvidence,
  };
  const metrics = metricUseCases(ports);
  const { getDashboard, setBaseline } = dashboardUseCases({ ...ports, metrics, settings: workspaces, audit, now });
  return { getMetric: metrics.getMetric, getDashboard, setBaseline };
}

type InterviewEvent = EventDefinition<{ interviewId: string; applicationId: string }>;

/**
 * The worker jobs that keep `insights.interview` from the interviews module's `InterviewScheduled.v1` and
 * `InterviewCompleted.v1`, once per message id (`insights.inbox`). The events and `interviewJobOf` (the interviews
 * composition's `readInterviewJobAsSystem`) come from the worker's composition root, so insights needs no package edge
 * to interviews. An interview no longer found is skipped.
 */
export function createInterviewHandlers(config: {
  scheduled: InterviewEvent;
  completed: InterviewEvent;
  interviewJobOf(tx: Tx, workspaceId: string, interviewId: string): Promise<string | null>;
  /** Whether the job's hiring owner holds the interview (AIV-P2-026, hiring manager hours); false when not given. */
  heldByHiringOwner?(tx: Tx, workspaceId: string, interviewId: string, jobId: string): Promise<boolean>;
}): Handler<{ interviewId: string; applicationId: string }>[] {
  const factsOf = async (tx: Tx, workspaceId: string, interviewId: string, applicationId: string, jobId: string) => ({
    applicationId,
    byHiringOwner: (await config.heldByHiringOwner?.(tx, workspaceId, interviewId, jobId)) ?? false,
  });
  return [
    {
      event: config.scheduled,
      inbox,
      consumer: 'insights.interview.scheduled',
      async handle(tx, { interviewId, applicationId }, { workspaceId }) {
        const jobId = await config.interviewJobOf(tx, workspaceId, interviewId);
        if (jobId)
          await readModelWriter(tx).interviewScheduled(
            workspaceId,
            interviewId,
            jobId,
            await factsOf(tx, workspaceId, interviewId, applicationId, jobId),
          );
      },
    },
    {
      event: config.completed,
      inbox,
      consumer: 'insights.interview.completed',
      async handle(tx, { interviewId, applicationId }, { workspaceId, occurredAt }) {
        const jobId = await config.interviewJobOf(tx, workspaceId, interviewId);
        if (jobId)
          await readModelWriter(tx).interviewCompleted(
            workspaceId,
            interviewId,
            jobId,
            new Date(occurredAt),
            await factsOf(tx, workspaceId, interviewId, applicationId, jobId),
          );
      },
    },
  ];
}

/**
 * The worker job that keeps `insights.shortlist_decision` from the decisions module's `DecisionsRecorded.v1`: one row
 * per decided member, accepted when the hiring owner chose `advance`. `decisionsOf` is the decisions composition's
 * `readDecisionsAsSystem`. It runs beside intake's stage job on the same event (`createConsumer` runs every handler
 * of a type).
 */
export function createShortlistHandler(config: {
  event: EventDefinition<{ packId: string; jobId: string }>;
  decisionsOf(
    tx: Tx,
    workspaceId: string,
    packId: string,
  ): Promise<{ candidateId: string; decision: 'advance' | 'hold' | 'do_not_advance'; decidedAt: Date }[]>;
}): Handler<{ packId: string; jobId: string }> {
  return {
    event: config.event,
    inbox,
    consumer: 'insights.shortlist.decisions-recorded',
    async handle(tx, { packId, jobId }, { workspaceId }) {
      const decisions = await config.decisionsOf(tx, workspaceId, packId);
      await readModelWriter(tx).shortlistDecided(
        decisions.map((d) => ({
          workspaceId,
          packId,
          candidateId: d.candidateId,
          jobId,
          accepted: d.decision === 'advance',
          held: d.decision === 'hold',
          decidedAt: d.decidedAt,
        })),
      );
    },
  };
}

/**
 * The worker job that keeps `insights.hire` from the decisions module's `HireCompleted.v1` (AIV-P2-032): one row per
 * application, so a redelivery (also skipped by `insights.inbox`) counts one hire. `applicationOf` is the intake
 * composition's `readApplicationIdAsSystem`; a person no longer applying is skipped. It contacts nobody.
 */
export function createHireHandler(config: {
  event: EventDefinition<{ jobId: string; candidateId: string }>;
  applicationOf(tx: Tx, workspaceId: string, personId: string, jobId: string): Promise<string | null>;
}): Handler<{ jobId: string; candidateId: string }> {
  return {
    event: config.event,
    inbox,
    consumer: 'insights.hire.completed',
    async handle(tx, { jobId, candidateId }, { workspaceId, occurredAt }) {
      const applicationId = await config.applicationOf(tx, workspaceId, candidateId, jobId);
      if (!applicationId) return log.warn({ area: 'insights', 'job.id': jobId }, 'hire skipped: no application');
      await readModelWriter(tx).hireCompleted({ workspaceId, applicationId, jobId, completedAt: new Date(occurredAt) });
    },
  };
}

/** The worker job that keeps `insights.pack` from `PackReady.v1` (AIV-P2-026): time to decision starts here. */
export function createPackReadyHandler(config: {
  event: EventDefinition<{ packId: string; jobId: string }>;
}): Handler<{ packId: string; jobId: string }> {
  return {
    event: config.event,
    inbox,
    consumer: 'insights.pack.ready',
    async handle(tx, { packId, jobId }, { workspaceId, occurredAt }) {
      await readModelWriter(tx).packReady({ workspaceId, packId, jobId, readyAt: new Date(occurredAt) });
    },
  };
}
