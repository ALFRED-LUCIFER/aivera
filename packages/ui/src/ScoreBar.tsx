import type { ComponentProps } from 'react';
import { Chip } from './Chip.tsx';
import { cx } from './cx.ts';

// Foundations and Candidate artboards .score/.hatch. Solid to the proven value, hatched over the range resting on
// claims (AGENTS.md 1.6: claims count zero, so the hatched range is never the score). Values arrive as props; scoring
// lives in @credalent/assessment, so nothing here computes a score.

/** A wrong number must never reach a recruiter: loud in development, a plain "unavailable" in production. */
function refuse(component: string, unavailableLabel: string) {
  // Numbers stay out of the message: scores are candidate data (AGENTS.md 1.2).
  if (process.env['NODE_ENV'] !== 'production') throw new Error(`${component}: values out of range`);
  return <span className="text-meta text-text-2">{unavailableLabel}</span>;
}

/** Percentages of the track. The need mark is an upright tick; see styles.css for the forced-colours fallback. */
function Track({ solid, upTo, mark }: { solid: number; upTo: number; mark?: number }) {
  return (
    <span className="score-track relative block h-2.5 min-w-22 flex-1 rounded-full bg-surface-subtle inset-ring inset-ring-border">
      <span className="score-solid absolute inset-y-0 start-0 rounded-full" style={{ width: `${solid}%` }} />
      {upTo > solid && (
        <span
          data-part="claimed"
          className={cx('score-hatch absolute inset-y-0 rounded-e-full', solid === 0 && 'rounded-s-full')}
          style={{ insetInlineStart: `${solid}%`, width: `${upTo - solid}%` }}
        />
      )}
      {mark !== undefined && (
        <span
          data-part="need"
          className="score-solid absolute -top-1.25 h-5 w-0.75 -translate-x-1/2 rounded-xs ring-2 ring-surface rtl:translate-x-1/2"
          style={{ insetInlineStart: `${mark}%` }}
        />
      )}
    </span>
  );
}

export type ScoreWithUncertaintyProps = {
  /** The backed score, 0 to 100. Claims count zero in it. */
  backed: number;
  /** The ceiling if every open claim holds, backed to 100. */
  upTo: number;
  /** No open claims: "72 backed by evidence", from i18n. */
  backedLabel: (backed: number) => string;
  /** Open claims: "62 backed by evidence · up to 78 if claims hold in interview" (compact: "… if claims hold"). */
  captionLabel: (backed: number, upTo: number) => string;
  /** Compact visible text: "up to 84 if claims hold", from i18n. */
  upToLabel: (upTo: number) => string;
  /** "Score unavailable", shown in production when the values are inconsistent. */
  unavailableLabel: string;
} & (
  | {
      /** Table cell: the number with its scale, the bar and the "up to" text only. */
      compact: true;
      /** The visible number with its scale: "68 of 100", from i18n (AIV-P1-165 §15). */
      scaleLabel: (backed: number) => string;
    }
  | { compact?: false; scaleLabel?: (backed: number) => string }
);

export function ScoreWithUncertainty({
  backed,
  upTo,
  backedLabel,
  captionLabel,
  upToLabel,
  scaleLabel,
  unavailableLabel,
  compact,
}: ScoreWithUncertaintyProps) {
  // Written so NaN fails too.
  if (!(backed >= 0 && backed <= upTo && upTo <= 100)) return refuse('ScoreWithUncertainty', unavailableLabel);
  const open = upTo > backed;
  const caption = open ? captionLabel(backed, upTo) : backedLabel(backed);
  return (
    // role="img" makes the children presentational, so the caption is read once, as the accessible name.
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a CSS-drawn bar, not an image file; ARIA img names it
    <span role="img" aria-label={caption} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-body">
      {compact && <span className="font-semibold text-text tabular-nums">{scaleLabel(backed)}</span>}
      <Track solid={backed} upTo={upTo} />
      {compact ? (
        open && <span className="text-meta text-text-2 tabular-nums">{upToLabel(upTo)}</span>
      ) : (
        <span className="text-meta text-text-2 tabular-nums">{caption}</span>
      )}
    </span>
  );
}

/** Rubric levels run 0 to 5. */
const LEVELS = 5;

export type NeedLevels = { proven: number; claimed: number; needed: number; levels: number };

export type NeedVsProvenBarProps = {
  /** The competency, e.g. "Cost and reliability". */
  name: string;
  /** Level backed by evidence, 0 to claimed. */
  proven: number;
  /** Level the candidate claims, proven to 5. */
  claimed: number;
  /** Level the job needs, from the rubric. */
  needed: number;
  /** "Proven 1 of 5 · job needs 2", from i18n. */
  levelLabel: (v: NeedLevels) => string;
  /** Text equivalent of the bar: "Proven 1 of 5, claimed 4, the job needs 2", from i18n. */
  barLabel: (v: NeedLevels) => string;
  aboveLabel: string;
  meetsLabel: string;
  /** "1 short, claimed" when claims reach the need, "1 short" when they do not, from i18n. */
  shortLabel: (short: number, claimed: boolean) => string;
  /**
   * "3 short, partly claimed" when claims narrow the gap without closing it, from i18n (AIV-P1-172), so the badge
   * matches the striped bar.
   */
  partlyLabel: (short: number) => string;
  /**
   * "Not inspected yet" or, with a claim, "Not inspected yet · claimed", from i18n (AIV-P1-257). The caller passes it
   * only for a row nothing was inspected for; with the proven level at 0 below the need it replaces "N short", in the
   * neutral tone: nothing was looked at, so there is no shortfall to report yet (AGENTS.md 1.6).
   */
  notInspectedLabel?: ((claimed: boolean) => string) | undefined;
  unavailableLabel: string;
};

const check = <path d="m5 12.5 4.5 4.5L19 7.5" />;
// Same clock as ProvenanceTag's "claim": the gap rests on a claim awaiting validation.
const clock = (
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </>
);
const gap = (
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M8 12h8" />
  </>
);
// A dashed ring: nothing looked at yet.
const open = <circle cx="12" cy="12" r="8.5" strokeDasharray="3 3.5" />;

export function NeedVsProvenBar(p: NeedVsProvenBarProps) {
  const { proven, claimed, needed } = p;
  const level = (n: number) => Number.isInteger(n) && n >= 0 && n <= LEVELS;
  if (!(level(proven) && level(claimed) && level(needed) && proven <= claimed)) {
    return refuse('NeedVsProvenBar', p.unavailableLabel);
  }
  const short = needed - proven;
  const outcome =
    short < 0
      ? { tone: 'ok' as const, icon: check, label: p.aboveLabel }
      : short === 0
        ? { tone: 'ok' as const, icon: check, label: p.meetsLabel }
        : p.notInspectedLabel && proven === 0
          ? { tone: 'neutral' as const, icon: open, label: p.notInspectedLabel(claimed > 0) }
          : claimed >= needed
            ? { tone: 'warn' as const, icon: clock, label: p.shortLabel(short, true) }
            : claimed > proven
              ? { tone: 'warn' as const, icon: gap, label: p.partlyLabel(short) }
              : { tone: 'warn' as const, icon: gap, label: p.shortLabel(short, false) };
  const pct = (n: number) => (n / LEVELS) * 100;
  const levels = { proven, claimed, needed, levels: LEVELS };
  return (
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 py-3 text-body">
      <span className="min-w-0 flex-1 basis-40 font-medium text-text">
        {p.name}
        <span className="block text-meta font-normal text-text-2 tabular-nums">{p.levelLabel(levels)}</span>
      </span>
      <span
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a CSS-drawn bar, not an image file; ARIA img names it
        role="img"
        aria-label={p.barLabel(levels)}
        className="flex min-w-22 flex-1 basis-22"
      >
        <Track solid={pct(proven)} upTo={pct(claimed)} mark={pct(needed)} />
      </span>
      {/* Status travels with an icon and a word (DESIGN.md), on the shared Chip. */}
      <Chip
        tone={outcome.tone}
        icon={
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="size-3.5 flex-none"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {outcome.icon}
          </svg>
        }
      >
        {outcome.label}
      </Chip>
    </div>
  );
}

export type NeedLevelBarProps = Omit<ComponentProps<'span'>, 'children' | 'role' | 'aria-label'> & {
  /** Level backed by evidence, 0 to claimed. */
  proven: number;
  /** Level the candidate claims, proven to 5. */
  claimed: number;
  /** Level the job needs, from the rubric. */
  needed: number;
  /** The visible levels: "1 / 3" (proven / if claims hold), from i18n. */
  text: string;
  /** The accessible name: "Proven 1 of 5. Up to 3 if claims hold. The job needs 3: 2 short.", from i18n. */
  label: string;
  unavailableLabel: string;
};

/**
 * NeedVsProvenBar's bar and levels alone, for a table cell (AIV-P1-175 "Side by side"): the row names the competency,
 * the column the person. Other span props (tabIndex, a Tooltip's handlers) reach the bar itself.
 */
const isLevel = (n: number) => Number.isInteger(n) && n >= 0 && n <= LEVELS;
const levelPct = (n: number) => (n / LEVELS) * 100;

export function NeedLevelBar({
  proven,
  claimed,
  needed,
  text,
  label,
  unavailableLabel,
  className,
  ...span
}: NeedLevelBarProps) {
  if (!(isLevel(proven) && isLevel(claimed) && isLevel(needed) && proven <= claimed)) {
    return refuse('NeedLevelBar', unavailableLabel);
  }
  return (
    <span
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a CSS-drawn bar, not an image file; ARIA img names it
      role="img"
      aria-label={label}
      {...span}
      className={cx('flex min-w-28 items-center gap-2.5 rounded-control py-2 text-meta', className)}
    >
      <Track solid={levelPct(proven)} upTo={levelPct(claimed)} mark={levelPct(needed)} />
      <span className="text-text tabular-nums">{text}</span>
    </span>
  );
}
