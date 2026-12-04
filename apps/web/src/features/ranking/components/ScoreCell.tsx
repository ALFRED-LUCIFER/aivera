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

export function ScoreCell({ row, retry }: { row: CandidateRow; retry?: CvRetryView | undefined }) {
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
  return (
    <span className="flex min-w-44 flex-col gap-2">
      <ScoreWithUncertainty
        compact
        backed={row.score.backedScore}
        upTo={row.score.upperBound}
        backedLabel={(backed) => t('score.backed', { backed })}
        captionLabel={(backed, upTo) => t('score.backedUpToCompact', { backed, upTo })}
        upToLabel={(upTo) => t('score.upToCompact', { upTo })}
        scaleLabel={(score) => t('score.ofHundred', { score })}
        unavailableLabel={t('score.unavailable')}
      />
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
