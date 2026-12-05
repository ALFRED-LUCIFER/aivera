'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button, ScoreWithUncertainty, ValueBasis } from '@credalent/ui';
import { CvStatusLine } from '@/features/evidence-profile';
import type { CvRetryView } from '@/features/evidence-profile/domain/cvStatus.ts';
import { labelName, type CandidateRow } from '../domain/ranking.ts';

// The ranked table's score and "Not yet available" (AIV-P1-034), shared with the choose-for-interview preview.

export function NotYet() {
  const t = useTranslations('ranking');
  return <ValueBasis basis="not-available" label={t('notYetAvailable')} />;
}

export function ScoreCell({
  row,
  retry,
  onShow,
  shown = false,
}: {
  row: CandidateRow;
  retry?: CvRetryView | undefined;
  /** Simple mode's table (AIV-P1-263): the match is a button that shows the row in the side panel. */
  onShow?: (() => void) | undefined;
  shown?: boolean;
}) {
  const t = useTranslations();
  // Not scored yet: the row says where its CV is and, where a person can act, offers "Try again" (AIV-P1-165 §7).
  if (!row.score && row.cv)
    return (
      <CvStatusLine
        cv={row.cv}
        name={labelName(row, t('ranking.unnamed'), t('ranking.nameNotReadFile', { file: row.fileName ?? '' }))}
        retry={retry}
      />
    );
  if (!row.score)
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        {t('ranking.notScored')}
        <NotYet />
      </span>
    );
  const target = row.reassess;
  const problem = target && retry?.problemFor(target);
  const { backedScore: backed, upperBound: upTo, band } = row.score;
  // A claims-only row states its band's range, never an exact "up to" its band's order contradicts (AIV-P1-277).
  const range = band && { from: band.from, to: band.to };
  return (
    <span className={onShow ? 'flex flex-col gap-2' : 'flex min-w-44 flex-col gap-2'}>
      {onShow ? (
        <>
          <Button
            size="compact"
            aria-pressed={shown}
            aria-controls="skill-panel"
            // The match is the backed score; its name states the claim range too (AGENTS.md 1.6).
            aria-label={t('ranking.simple.matchFor', {
              match: backed,
              name: labelName(row, t('ranking.unnamed'), t('ranking.nameNotRead')),
              caption:
                upTo <= backed
                  ? t('score.backed', { backed })
                  : range
                    ? t('score.backedUpToBandCompact', { backed, ...range })
                    : t('score.backedUpToCompact', { backed, upTo }),
            })}
            onClick={onShow}
            // Pressed reads as an ink ring, not a second primary button (DESIGN.md: one primary per view).
            className={`w-fit font-display text-body font-bold tabular-nums ${shown ? 'ring-2 ring-text' : ''}`}
          >
            {t('ranking.simple.percent', { value: backed })}
          </Button>
          {/* SAFETY: the claim range stays in words beside the match, which never includes it (AGENTS.md 1.6). */}
          {upTo > backed && (
            <span className="text-meta text-text-2">
              {range ? t('score.upToBandCompact', range) : t('score.upToCompact', { upTo })}
            </span>
          )}
        </>
      ) : (
        <ScoreWithUncertainty
          compact
          backed={backed}
          upTo={upTo}
          backedLabel={(value) => t('score.backed', { backed: value })}
          captionLabel={(b, u) =>
            range
              ? t('score.backedUpToBandCompact', { backed: b, ...range })
              : t('score.backedUpToCompact', { backed: b, upTo: u })
          }
          upToLabel={(value) => (range ? t('score.upToBandCompact', range) : t('score.upToCompact', { upTo: value }))}
          scaleLabel={(score) => t('score.ofHundred', { score })}
          unavailableLabel={t('score.unavailable')}
        />
      )}
      {/* Re-runs the evidence mapping while the job runs; the score changes only if the new mapping moves it. */}
      {target && retry && (
        <span className="inline-flex flex-wrap items-center gap-2">
          <Button
            size="compact"
            disabled={retry.pending}
            aria-label={t('ranking.reassessFor', {
              name: labelName(row, t('ranking.unnamed'), t('ranking.nameNotRead')),
            })}
            onClick={() => retry.onRetry(target)}
          >
            {t('ranking.reassess')}
          </Button>
          {problem && <output className="text-meta text-text-2">{t(`ranking.reassessProblem.${problem}`)}</output>}
          {retry.queuedFor(target) && <output className="text-meta text-text-2">{t('ranking.reassessQueued')}</output>}
        </span>
      )}
    </span>
  );
}
