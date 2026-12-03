// The value dashboard (AIV-P2-025, AIV-P2-026, AIV-P2-027): the North Star with its pass line, the supporting metrics
// and the thin evidence, in one read; and the workspace's own baseline.
import type { AuditContract } from '@credalent/audit';
import type { WorkspaceContext, WorkspacesContract } from '@credalent/workspaces';
import { z } from 'zod';
import { roleCoveragePercent, thinCompetencies, type ThinCompetency } from '../domain/evidence.ts';
import { METRIC_KEYS, type MetricKey, type MetricReading, type MetricValue } from '../domain/metrics.ts';
import type { metricUseCases, Ports } from './metrics.ts';

/** The rows of "Supporting metrics", in the artboard's order. */
export const SUPPORTING = [
  'shortlist_acceptance_rate',
  'evidence_coverage',
  'time_to_decision',
  'candidates_interviewed_per_completed_hire',
  'hiring_manager_hours_per_hire',
] as const satisfies readonly MetricKey[];

export type Dashboard = {
  northStar: MetricReading;
  /** The pilot pass line: the baseline cut by the workspace's `pilotPassLinePercent`, a reference like its baseline. */
  passLine: MetricValue;
  supporting: MetricReading[];
  /** Shortlisted candidates the hiring owner declined (`do_not_advance`); candidates on hold are not counted: "Review the 2 declined". */
  declined: number;
  /** Competencies backed by real work for 3 or fewer of the top 10, fewest first. */
  thin: ThinCompetency[];
  /** Each approved job's own evidence coverage in whole percent, null while nobody is ranked. */
  coverageByJob: Record<string, number | null>;
};

/** A positive figure and where it came from, in the workspace's words (never a candidate's data). */
export const baselineInputSchema = z.strictObject({
  metric: z.enum(METRIC_KEYS),
  value: z.number().positive().max(10_000),
  source: z.string().trim().min(1).max(200),
});
export type BaselineInput = z.input<typeof baselineInputSchema>;

export function dashboardUseCases(
  ports: Ports & {
    metrics: ReturnType<typeof metricUseCases>;
    settings: Pick<WorkspacesContract, 'getSettings'>;
    audit: Pick<AuditContract, 'record'>;
    now(): Date;
  },
) {
  const { storeFor, authorize, rolesEvidence, metrics, settings, audit, now } = ports;
  return {
    async getDashboard(ctx: WorkspaceContext): Promise<Dashboard> {
      await authorize(ctx, 'insights.view');
      const store = storeFor(ctx.tx);
      // One after another: the reads share the request's transaction.
      const roles = await rolesEvidence(ctx);
      const northStar = await metrics.read(ctx, 'interviews_per_completed_hire');
      const supporting: MetricReading[] = [];
      for (const key of SUPPORTING) supporting.push(await metrics.read(ctx, key, roles));
      const { pilotPassLinePercent } = await settings.getSettings(ctx);
      const shortlist = await store.shortlistCounts(ctx.workspaceId);
      return {
        northStar,
        passLine:
          northStar.baseline.value === null
            ? northStar.baseline
            : { basis: 'baseline', value: (northStar.baseline.value * pilotPassLinePercent) / 100 },
        supporting,
        declined: shortlist.declined,
        thin: thinCompetencies(roles),
        coverageByJob: Object.fromEntries(roles.map((role) => [role.jobId, roleCoveragePercent(role)])),
      };
    },

    /** Admins and recruiters (`insights.baseline`); audited last, with the metric and value, never the source text. */
    async setBaseline(ctx: WorkspaceContext, raw: BaselineInput): Promise<void> {
      const input = baselineInputSchema.parse(raw);
      await authorize(ctx, 'insights.baseline');
      const store = storeFor(ctx.tx);
      const before = await store.baseline(ctx.workspaceId, input.metric);
      await store.saveBaseline({ workspaceId: ctx.workspaceId, ...input, enteredBy: ctx.userId, enteredAt: now() });
      await audit.record(
        { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } },
        {
          action: 'insights.baseline_changed',
          subject: { type: 'workspace', id: ctx.workspaceId },
          ...(before && { before: { metric: input.metric, value: before.value } }),
          after: { metric: input.metric, value: input.value },
        },
      );
    },
  };
}
