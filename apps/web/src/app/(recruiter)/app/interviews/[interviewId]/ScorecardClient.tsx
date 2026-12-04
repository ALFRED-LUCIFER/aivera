'use client';

import { useTranslations } from '@credalent/i18n/react';
import { useMemo, useState } from 'react';
import { ScoreHistory } from '@/features/evidence-profile/components/ScoreHistory.tsx';
import type { HistoryView } from '@/features/evidence-profile/domain/history.ts';
import type { SummaryPanel } from '@/features/interview-summary/domain/summary.ts';
import { Scorecard } from '@/features/scorecard/components/Scorecard.tsx';
import { ScoreEffect } from '@/features/scorecard/components/ScoreEffect.tsx';
import type { ScorecardData } from '@/features/scorecard/domain/scorecard.ts';
import { useScoreEffectController } from '@/features/scorecard/hooks/useScoreEffectController.ts';
import { useScorecardController } from '@/features/scorecard/hooks/useScorecardController.ts';
import { MeetingSummaryClient } from './MeetingSummaryClient.tsx';

/**
 * The scorecard form with its draft (AIV-P2-004), the live preview of its ratings for whoever fills it in (AIV-P2-005),
 * which "Submit scorecard" applies (AIV-P2-006), and, for who may fill it in, the meeting-summary panel under the
 * competencies (AIV-P1-115), which fills this draft from a summary or transcript (AIV-P2-097). While the panel's preview
 * card is open, its "Fill the scorecard" is the view's one primary button.
 */
export function ScorecardClient({
  data,
  summary = null,
  history = null,
}: {
  data: ScorecardData;
  summary?: SummaryPanel | null;
  history?: HistoryView | null;
}) {
  const t = useTranslations('scorecard');
  const [proposalsOpen, setProposalsOpen] = useState(summary?.summary?.status === 'proposed');
  // A fill still running would land after leaving: the live page could autosave its older copy over it.
  const [summaryBusy, setSummaryBusy] = useState(false);
  const scorecard = useScorecardController(data);
  const effect = useScoreEffectController(data, scorecard.draft);
  const [first] = data.competencies;
  // Who holds the scorecard knows its ratings from the form; a recruiter, who never gets the draft, from the server's
  // ids of what the interviewer rated (AIV-P2-106).
  const rated = useMemo(
    () =>
      new Set(
        data.canEdit
          ? scorecard.draft.competencies.filter((c) => c.rating).map((c) => c.competencyId)
          : (summary?.summary?.rated ?? []),
      ),
    [data.canEdit, scorecard.draft, summary],
  );
  return (
    <Scorecard
      view={{
        status: 'ready',
        ...data,
        ...scorecard,
        // No preview, no submit: with ratings, it waits for their preview (AGENTS.md 1.5).
        previewBlock: effect.status === 'pending' || effect.status === 'unavailable' ? effect.status : null,
        // The preview shown is what the submit applies (AIV-P2-006): the assessment refuses any other.
        onSubmit: () => void scorecard.onSubmit(effect.status === 'ready' ? effect.previewId : null),
      }}
      quietSubmit={proposalsOpen}
      leaveBlocked={summaryBusy}
      {...(data.video && { liveHref: `/app/interviews/${data.interviewId}/live` })}
      effect={data.canEdit && first && <ScoreEffect state={effect} first={first.name} />}
      audit={
        history &&
        history.length > 0 && <ScoreHistory steps={history} title={t('auditTitle')} headingId="audit-trail" withActor />
      }
    >
      {/* loadSummary is null for who may not act on the summary; a recruiter may, for the interviewer (AIV-P2-106). */}
      {summary && (
        <MeetingSummaryClient
          data={summary}
          // A recruiter's fill lands in the interviewer's draft, which never reaches this read-only form.
          scorecard={{ rated, onFilled: data.canEdit ? scorecard.onFilled : () => {} }}
          onProposalsOpen={setProposalsOpen}
          onBusy={setSummaryBusy}
        />
      )}
    </Scorecard>
  );
}
