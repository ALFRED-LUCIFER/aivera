// The only public surface of @credalent/insights (ADR-002).
import type { WorkspaceContext } from '@credalent/workspaces';
import type { BaselineInput, Dashboard } from '../application/dashboard.ts';
import type { MetricKey, MetricReading } from '../domain/metrics.ts';

export type { BaselineInput, Dashboard } from '../application/dashboard.ts';
export { baselineInputSchema, SUPPORTING } from '../application/dashboard.ts';
export type { RoleEvidence, ThinCompetency } from '../domain/evidence.ts';
export { THIN_MAX, TOP } from '../domain/evidence.ts';

export type { Basis, MetricKey, MetricNote, MetricReading, MetricValue } from '../domain/metrics.ts';
export { formatMetric, METRIC_KEYS } from '../domain/metrics.ts';

/** Every call takes the request context from `WorkspacesContract.withWorkspace` and runs in its scoped transaction. */
export interface InsightsContract {
  /**
   * One metric for the workspace (Main and Desk): its `actual` figure (observed, or not yet available, never a 0 when
   * nothing was counted), its `baseline` (the workspace's own, or the illustrative one labelled so) and its
   * `projection`. Every value carries its basis; render it with `formatMetric` and the value-basis marker from
   * `@credalent/ui`, never `value` itself (lint rule `credalent/metric-value-with-basis`). Admins and recruiters
   * (`insights.view`): `ForbiddenError` for anyone else, as the figures span every job. A zod error for an unknown key.
   */
  getMetric(ctx: WorkspaceContext, key: MetricKey): Promise<MetricReading>;
  /**
   * The value dashboard in one read (AIV-P2-025 to 027): the North Star and its pilot pass line (the baseline cut by the
   * workspace setting `pilotPassLinePercent`), the five supporting metrics in `SUPPORTING` order, the shortlisted
   * candidates not advanced, the packs waiting on a decision, the thin competencies (backed by real work for
   * `THIN_MAX` or fewer of each approved job's top `TOP`, a gap to close, never a reason to reject) and each approved
   * job's own coverage. Every value carries its basis. `insights.view`, as `getMetric`.
   */
  getDashboard(ctx: WorkspaceContext): Promise<Dashboard>;
  /**
   * Saves the workspace's own baseline for a metric (AIV-P2-025): a positive value and its source, which replaces the
   * illustrative one, going forward. Audits `insights.baseline_changed` (the metric and the values, never the source)
   * last. Admins and recruiters (`insights.baseline`): `ForbiddenError` otherwise. A zod error for an invalid input.
   */
  setBaseline(ctx: WorkspaceContext, input: BaselineInput): Promise<void>;
}
