// "Scoring quality" in the operator console (AIV-P1-127, ADR-012): AI feedback and interview outcomes, counted per
// workspace and summed. Pure: no React, no I/O (ADR-003). Counts and rates only; never a candidate, recruiter, job,
// question or competency. The types mirror the assessment module's `QualityCounts`: console code imports no other
// module (architecture rule `ops-metadata-contracts-only`); server/operator.ts hands them over.

/** The window the page counts: the last 30 days. */
export const QUALITY_DAYS = 30;
export const qualitySince = (now: Date) => new Date(now.getTime() - QUALITY_DAYS * 86_400_000);

/** Fewer signals than this in a cell read "Too few to show", so a small workspace's one recruiter cannot be inferred. */
// shortcut: the tiles and version totals sum every workspace, so subtracting the rows shown could approximate a hidden
// workspace's count; suppress the complement too if the pilot grows past a handful of workspaces.
export const MIN_CELL = 5;

export const QUALITY_REASONS = [
  'wrong_evidence_cited',
  'missed_evidence',
  'claim_treated_as_evidence',
  'evidence_undervalued',
  'wrong_competency',
  'not_relevant_to_job',
  'unclear',
  'factually_wrong',
  'other',
] as const;
export type QualityReason = (typeof QUALITY_REASONS)[number];

/** One workspace's counts as server/operator.ts reads them from the assessment module. */
export type QualityCounts = {
  feedback: {
    templateVersion: string | null;
    deployment: string | null;
    verdict: 'helpful' | 'not_helpful' | 'corrected';
    reasonCode: QualityReason | null;
    count: number;
  }[];
  outcomes: { outcome: 'confirmed' | 'contradicted' | 'new_evidence'; count: number }[];
};

export type WorkspaceQuality = { id: string; name: string; counts: QualityCounts };

/** A rate as a cell shows it: nothing counted yet, too few to show, or a whole percent. */
export type Rate = { kind: 'none' } | { kind: 'few' } | { kind: 'percent'; value: number };

export const rate = (part: number, total: number): Rate =>
  total === 0
    ? { kind: 'none' }
    : total < MIN_CELL
      ? { kind: 'few' }
      : { kind: 'percent', value: Math.round((part / total) * 100) };

type Verdicts = { helpful: number; notHelpful: number; corrected: number; total: number };

const verdicts = (rows: QualityCounts['feedback']): Verdicts => {
  const sum = (verdict: string) => rows.filter((r) => r.verdict === verdict).reduce((n, r) => n + r.count, 0);
  const [helpful, notHelpful, corrected] = [sum('helpful'), sum('not_helpful'), sum('corrected')];
  return { helpful, notHelpful, corrected, total: helpful + notHelpful + corrected };
};

const outcomeCount = (rows: QualityCounts['outcomes'], outcome: string) =>
  rows.filter((r) => r.outcome === outcome).reduce((n, r) => n + r.count, 0);

/** Interviews confirming the prior evidence: confirmed out of confirmed and contradicted. */
const confirming = (rows: QualityCounts['outcomes']) => {
  const confirmed = outcomeCount(rows, 'confirmed');
  return rate(confirmed, confirmed + outcomeCount(rows, 'contradicted'));
};

export type VersionRow = {
  key: string;
  templateVersion: string | null;
  deployment: string | null;
  /** How many verdicts the row counts; null under `MIN_CELL`, where the row shows "Too few to show" and no breakdown. */
  total: number | null;
  helpful: Rate;
  notHelpful: Rate;
  corrected: Rate;
  /** Each reason code given with "corrected", with its count; empty while the row is too small to show. */
  reasons: { code: QualityReason; count: number }[];
};

/** One workspace: its name (platform metadata, ADR-012) and, from `MIN_CELL` signals, its counts and rates. */
export type WorkspaceRow =
  | { id: string; name: string; few: true }
  | {
      id: string;
      name: string;
      few: false;
      /** Verdicts and counted interview outcomes together. */
      signals: number;
      helpful: Rate;
      corrected: Rate;
      confirming: Rate;
    };

export type QualityView = {
  helpful: Rate;
  corrected: Rate;
  confirming: Rate;
  versions: VersionRow[];
  workspaces: WorkspaceRow[];
};

/** The page from every workspace's counts: tiles and the version table over all of them, then one row each. */
export function qualityView(all: readonly WorkspaceQuality[]): QualityView {
  const feedback = all.flatMap((w) => w.counts.feedback);
  const outcomes = all.flatMap((w) => w.counts.outcomes);
  const total = verdicts(feedback);
  const groups = Map.groupBy(feedback, (r) => `${r.templateVersion ?? ''}|${r.deployment ?? ''}`);
  const versions = [...groups].map(([key, rows]): VersionRow => {
    const v = verdicts(rows);
    const shown = v.total >= MIN_CELL;
    const reasons = Map.groupBy(
      rows.filter((r) => r.verdict === 'corrected' && r.reasonCode),
      (r) => r.reasonCode as QualityReason,
    );
    return {
      key,
      templateVersion: rows[0]?.templateVersion ?? null,
      deployment: rows[0]?.deployment ?? null,
      total: shown ? v.total : null,
      helpful: rate(v.helpful, v.total),
      notHelpful: rate(v.notHelpful, v.total),
      corrected: rate(v.corrected, v.total),
      reasons: shown
        ? QUALITY_REASONS.flatMap((code) => {
            const count = (reasons.get(code) ?? []).reduce((n, r) => n + r.count, 0);
            return count > 0 ? [{ code, count }] : [];
          })
        : [],
    };
  });
  return {
    helpful: rate(total.helpful, total.total),
    corrected: rate(total.corrected, total.total),
    confirming: confirming(outcomes),
    versions: versions.toSorted((a, b) => (b.total ?? 0) - (a.total ?? 0) || a.key.localeCompare(b.key)),
    workspaces: all.map(({ id, name, counts }): WorkspaceRow => {
      const v = verdicts(counts.feedback);
      const signals = v.total + counts.outcomes.reduce((n, r) => n + r.count, 0);
      // SAFETY: a small workspace shows no number at all, not even its count, so one recruiter cannot be inferred.
      if (signals < MIN_CELL) return { id, name, few: true };
      return {
        id,
        name,
        few: false,
        signals,
        helpful: rate(v.helpful, v.total),
        corrected: rate(v.corrected, v.total),
        confirming: confirming(counts.outcomes),
      };
    }),
  };
}
