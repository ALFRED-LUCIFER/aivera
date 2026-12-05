// Simple mode's match ring (AIV-P1-263, board S.3 and the later Simple mode boards): the backed score as a ring and a
// percentage. The ring is the backed score only, never the "up to" bound (AGENTS.md 1.6); the caller names it with
// ScoreWithUncertainty's caption ("68 of 100 backed by evidence · up to 84 if claims hold"). The arc is drawn in the
// text colour, so it reads in ink on a light card and in the card's own colour on the ink top-pick card.

const R = 46.5;
const C = 2 * Math.PI * R;

export type MatchRingProps = {
  /** The backed score, a whole number from 0 to 100. */
  value: number;
  /** The accessible name: the backed score and its claim range, from i18n. */
  label: string;
  /** The word under the number: "match", from i18n. */
  unit: string;
  /** "%", from i18n, drawn smaller beside the number. */
  percentSign: string;
  /** Shown instead when the value is out of range. */
  unavailableLabel: string;
};

export function MatchRing({ value, label, unit, percentSign, unavailableLabel }: MatchRingProps) {
  if (!(Number.isInteger(value) && value >= 0 && value <= 100)) {
    // A wrong number must never reach a recruiter: loud in development (as ScoreBar), plain in production.
    if (process.env['NODE_ENV'] !== 'production') throw new Error('MatchRing: value out of range');
    return <span className="text-meta text-text-2">{unavailableLabel}</span>;
  }
  return (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a drawn ring and its number, named as one image
    <span role="img" aria-label={label} className="relative inline-grid size-26 shrink-0 place-items-center">
      <svg viewBox="0 0 104 104" className="absolute inset-0 -rotate-90" aria-hidden="true">
        <circle cx="52" cy="52" r={R} fill="none" strokeWidth="11" className="stroke-surface-subtle" />
        <circle
          cx="52"
          cy="52"
          r={R}
          fill="none"
          stroke="currentColor"
          strokeWidth="11"
          strokeLinecap="round"
          strokeDasharray={C}
          strokeDashoffset={C * (1 - value / 100)}
        />
      </svg>
      <span className="text-center leading-none" aria-hidden="true">
        {/* The board's 31/16/11 px map to the title, card and meta tokens (no arbitrary values in @credalent/ui). */}
        <b className="font-display text-title font-bold tabular-nums">
          {value}
          <span className="text-card">{percentSign}</span>
        </b>
        <span className="mt-0.5 block text-meta opacity-70">{unit}</span>
      </span>
    </span>
  );
}
