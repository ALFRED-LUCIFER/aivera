// The only public surface of @credalent/insights (ADR-002).
import type { WorkspaceContext } from '@credalent/workspaces';
import type { MetricKey, MetricReading } from '../domain/metrics.ts';

export type { Basis, MetricKey, MetricNote, MetricReading, MetricValue } from '../domain/metrics.ts';
export { formatMetric, METRIC_KEYS } from '../domain/metrics.ts';
// My desk's rules (AIV-P2-016 to AIV-P2-018); the app reads the facts through the source modules' contracts.
export * from '../domain/desk.ts';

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
}
