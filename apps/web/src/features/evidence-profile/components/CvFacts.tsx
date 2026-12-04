'use client';

import { useTranslations } from '@credalent/i18n/react';
import type { CvFacts as Facts } from '../domain/cvFacts.ts';
import { icon } from './icon.tsx';

// AIV-P1-256 (scope widened by the owner, 4 Dec 2026): what the CV itself says, at the top of the Fit card, above the
// status line. Deviation: the Candidate artboard (docs/01-design/artboards/Candidate.dc.html) draws neither line.
// - The career line is the CV's own words for the position it gives as current, with its dates as written, and the
//   years its positions run. It is marked "From the CV, not verified" (AGENTS.md 1.6, 1.7): neutral ink, an icon and
//   words, no status colour and no highlighter, since nothing here is cited evidence.
// - "N CV statements are not scored for this job" opens the stored lines (a native disclosure, so it works by
//   keyboard). They are facts for the recruiter to read: no label such as "overqualified" is drawn from them, and
//   they change no score, rank or stage (AGENTS.md 1.5).

const briefcase = icon(
  <>
    <rect x="3" y="7" width="18" height="13" rx="2" />
    <path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" />
  </>,
);
const lines = icon(<path d="M5 7h14M5 12h14M5 17h9" />);

export function CvFacts({ facts }: { facts: Facts }) {
  const t = useTranslations('candidateProfile.cvFacts');
  const { current, span, unscored } = facts;
  return (
    <div className="flex flex-col gap-1.5 text-meta text-text-2">
      {(current.length > 0 || span) && (
        <p className="flex items-start gap-2">
          <span className="mt-0.75 flex">{briefcase}</span>
          <span className="flex min-w-0 flex-col gap-0.5">
            {current.map((position) => (
              <span key={position.role + position.dates} className="text-text">
                {t('current', position)}
              </span>
            ))}
            {span && (
              <span className="text-text">
                {/* A year is text, not a quantity: no thousands separator. */}
                {t(span.to === null ? 'spanPresent' : 'span', { from: String(span.from), to: String(span.to) })}
              </span>
            )}
            {/* SAFETY: a CV statement is called one, never verified (AGENTS.md 1.6). */}
            <span>{t('basis')}</span>
          </span>
        </p>
      )}
      {unscored.count > 0 &&
        (unscored.lines ? (
          <details>
            <summary className="inline-flex cursor-pointer items-center gap-2 rounded-xs text-text underline underline-offset-2">
              {lines}
              {t('unscored', { count: unscored.count })}
            </summary>
            <p className="mt-1.5">{t('unscoredNote')}</p>
            <ul className="mt-1 flex max-w-[72ch] list-disc flex-col gap-1 ps-4.5 text-text">
              {unscored.lines.map((line) => (
                <li key={line.id}>{line.text}</li>
              ))}
            </ul>
          </details>
        ) : (
          <p className="flex items-center gap-2">
            {lines}
            {t('unscored', { count: unscored.count })}
          </p>
        ))}
    </div>
  );
}
