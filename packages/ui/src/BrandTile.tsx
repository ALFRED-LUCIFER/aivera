import type { ReactNode } from 'react';

// AIV-P2-077: a workspace's logo tile (Settings artboard, Branding: 40 px tile, 10 px radius, the initials in the
// display font on the accent; ELayout: the same tile in the email and pack header). ADR-016: the accent is one of four
// tokens and appears on the tile and the brand strip only, never on scores, evidence or status. Deviation: the 40 px
// tile takes the 12 px card radius where the artboard draws 10 px, as the tokens have no 10 px radius.

/** The four accents a workspace may store (ADR-016 point 1); `ink` is the default. */
export type BrandAccent = 'teal' | 'ink' | 'mulberry' | 'amber';

// Whole class names, so Tailwind sees each one.
const GROUND: Record<BrandAccent, string> = {
  teal: 'bg-accent-teal',
  ink: 'bg-accent-ink',
  mulberry: 'bg-accent-mulberry',
  amber: 'bg-accent-amber',
};

const TILE = 'grid flex-none place-items-center font-display font-bold text-on-accent';
const SIZE = { sm: 'size-8 rounded-control text-meta', md: 'size-10 rounded-card text-card' } as const;

type BrandTileProps = {
  /** The image's text alternative, e.g. "Gulf Talent Partners logo", from i18n. */
  label: string;
  /** Shown on the accent when there is no logo, e.g. "GT". */
  initials: string;
  /** A same-origin URL of the stored logo; null or absent shows the initials. */
  logoSrc?: string | null;
  accent: BrandAccent;
  size?: keyof typeof SIZE;
};

/** The logo, or the initials on the accent: one image with one name either way. */
export function BrandTile({ label, initials, logoSrc, accent, size = 'md' }: BrandTileProps) {
  if (logoSrc)
    // oxlint-disable-next-line next/no-img-element -- the app's own logo route serves it; next/image would re-encode an SVG
    return <img src={logoSrc} alt={label} className={`${SIZE[size]} flex-none object-contain`} />;
  return (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- CSS-drawn initials, not an image file; ARIA img names it
    <span role="img" aria-label={label} className={`${SIZE[size]} ${GROUND[accent]} ${TILE}`}>
      {initials}
    </span>
  );
}

/**
 * The accent as a strip across the top of a branded header (ELayout's 4 px rule), decorative; with `children`, a band
 * in the accent whose text takes `--on-accent`, 4.5:1 on every accent in both themes (accents.test.ts; AIV-P1-175).
 */
export function BrandStrip({ accent, children }: { accent: BrandAccent; children?: ReactNode }) {
  if (children === undefined) return <div aria-hidden="true" className={`h-1 ${GROUND[accent]}`} />;
  return <div className={`${GROUND[accent]} text-on-accent`}>{children}</div>;
}
