'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Card, ScoreWithUncertainty, ValueBasis } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import type { RolesView } from '../domain/history.ts';

// AIV-P1-046: "Across your roles" of the Candidate artboard (docs/01-design/artboards/Candidate.dc.html): one person,
// every job they applied to that the member may see, with their rank and backed score there.
// Deviations, each for a rule, the data or a later ticket:
// - "roles" read "jobs" and "she" reads "they": the catalogue never calls a job a role (packages/i18n/test/copy.test.ts)
//   and a person's gender is not recorded;
// - each job's title links to the person's profile for that job, which the artboard does not draw;
// - "3 of 6 competencies backed" reads "at the needed level on 3 of 6 competencies", the profile's own line: the
//   ranking counts competencies at the job's need, not ones with any backing;
// - "rank 1 of 64" counts the candidates the job's ranking lists, as the profile's fit line does; the numbers are the
//   formula's, not the artboard's illustrative 68 and 46 (owner decision, #404);
// - a job without an approved rubric reads "Not assessed: scoring guide not approved" (plain words, AIV-P1-165 §15), and an applicant not yet scored "Not
//   yet scored" with its basis, which the artboard does not draw (the ticket, AGENTS.md 1.7);
// - "best fit" marks only a job where the backed score is highest and above 0, and a claims-only rank in a shared band
//   reads "tied rank 3–5 of 21", as the ranking's "Tied #3–5", and alone in its band "claims only", as the ranking's
//   "Claims only" (AIV-P1-277, AIV-P1-278): a claim never makes a best fit or a lead;
// - no "Not yet submitted to any client" chip: client submission tracking is AIV-P2-013;
// - the padding is the shared Card's 16 px, not 20 px: @credalent/ui has no other.

export function AcrossJobs({ roles }: { roles: RolesView }) {
  const t = useTranslations();
  return (
    <Card>
      <section aria-labelledby="roles" className="flex flex-col gap-3">
        <h2 id="roles" tabIndex={-1} className="scroll-mt-6 font-display text-section text-text">
          {t('candidateProfile.roles.title')}
        </h2>
        <p className="text-body text-text-2">
          {t('candidateProfile.roles.intro', { applied: roles.jobs.length, total: roles.total })}
        </p>
        <ul className="flex flex-col">
          {roles.jobs.map(({ jobId, title, href, fit, best }) => (
            <li
              key={jobId}
              className="flex flex-col gap-1.5 border-border not-first:mt-3 not-first:border-t not-first:pt-3"
            >
              <span className="text-body font-semibold text-text">
                {/* profileHref builds the path from opaque ids, which typed routes cannot check. */}
                <Link href={href as Route} className="underline underline-offset-2">
                  {title}
                </Link>
                {fit.status === 'scored' && (
                  <span className="font-normal text-text-2 tabular-nums">
                    {' '}
                    {fit.tiedTo
                      ? t('candidateProfile.roles.tied', { rank: fit.rank, tiedTo: fit.tiedTo, ranked: fit.ranked })
                      : fit.backedScore === 0
                        ? t('candidateProfile.roles.claimsOnly')
                        : t(best ? 'candidateProfile.roles.best' : 'candidateProfile.roles.rank', {
                            rank: fit.rank,
                            ranked: fit.ranked,
                          })}
                  </span>
                )}
              </span>
              {fit.status === 'awaiting_rubric' && (
                <span className="text-body text-text-2">{t('candidateProfile.roles.notAssessed')}</span>
              )}
              {fit.status === 'not_scored' && (
                <span className="flex flex-wrap items-center gap-2 text-body text-text-2">
                  {t('ranking.notScored')}
                  <ValueBasis basis="not-available" label={t('ranking.notYetAvailable')} />
                </span>
              )}
              {fit.status === 'scored' && (
                <>
                  <ScoreWithUncertainty
                    compact
                    backed={fit.backedScore}
                    upTo={fit.upperBound}
                    backedLabel={(backed) => t('score.backed', { backed })}
                    captionLabel={(backed, upTo) => t('score.backedUpToCompact', { backed, upTo })}
                    upToLabel={(upTo) => t('score.upToCompact', { upTo })}
                    scaleLabel={(score) => t('score.ofHundred', { score })}
                    unavailableLabel={t('score.unavailable')}
                  />
                  <span className="text-meta text-text-2 tabular-nums">
                    {t('candidateProfile.meetsNeed', { meets: fit.meetsNeed, count: fit.competencyCount })}
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
        <p className="text-meta text-text-2">{t('candidateProfile.roles.footer')}</p>
      </section>
    </Card>
  );
}
