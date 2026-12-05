'use client';

import type { DeliveryFailure, FollowUpPolicy } from '@credalent/evidence';
import { useTranslations } from '@credalent/i18n/react';
import { SuccessBanner } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { useFeedbackController } from '@/features/ai-feedback';
import { useCvRetryController, useLiveRefresh } from '@/features/evidence-profile';
import type { HistoryView, RolesView } from '@/features/evidence-profile/domain/history.ts';
import { CandidateProfile } from '@/features/evidence-profile/components/CandidateProfile.tsx';
import type { interviewAction, neighbours, offers } from '@/features/evidence-profile/domain/actions.ts';
import { IN_PROGRESS } from '@/features/evidence-profile/domain/cvStatus.ts';
import { EvidenceRequestPreview } from '@/features/evidence-requests/components/EvidenceRequestPreview.tsx';
import { ConfirmedLogin } from '@/features/evidence-requests/components/ConfirmedLogin.tsx';
import { NotDelivered } from '@/features/evidence-requests/components/NotDelivered.tsx';
import { useEvidenceRequestController } from '@/features/evidence-requests/hooks/useEvidenceRequestController.ts';
import type { ProfileData } from '@/features/evidence-profile/domain/profile.ts';
import { useDuplicateController } from '@/features/evidence-profile/hooks/useDuplicateController.ts';
import { clearHashTarget, useHashTarget } from '@/features/evidence-profile/hooks/useHashTarget.ts';
import { useNameController } from '@/features/evidence-profile/hooks/useNameController.ts';
import { scorecardHref } from '@/features/interviews/domain/interviews.ts';
import { useStartController } from '@/features/interviews/hooks/useStartController.ts';
import { AddToPack } from '@/features/ranking/components/AddToPack.tsx';
import { ChooseForInterview } from '@/features/ranking/components/ChooseForInterview.tsx';
import { packHref } from '@/features/ranking/domain/pack.ts';
import type { CandidateRow, PackChoice } from '@/features/ranking/domain/ranking.ts';
import { useChooseController } from '@/features/ranking/hooks/useChooseController.ts';
import { usePackController } from '@/features/ranking/hooks/usePackController.ts';

/** What the profile's header acts on, decided on the server from the job's ranking and the member's role. */
export type ProfileNext = {
  /** The candidate's row of the ranking, which the ranking's own previews read; null when the ranking does not list them. */
  row: CandidateRow | null;
  /** Every row of the job's ranking, in its order: Simple mode's "#1 of 21", dot plot and top pick (AIV-P1-264). */
  rows: CandidateRow[];
  packs: PackChoice[];
  offers: ReturnType<typeof offers>;
  interview: ReturnType<typeof interviewAction>;
} & ReturnType<typeof neighbours>;

const nothing = () => {};

/**
 * The profile with its CV's "Try again" (AIV-P1-134), refreshing itself while the CV is read or assessed, so it shows
 * the name and scores once scoring finishes, without a reload (AIV-P1-165 §7, §11). "Invite to interview" and "Add to
 * shortlist" (AIV-P1-264) open the ranking's own previews of "Choose for interview" and "Add to decision pack" for this
 * one candidate: nothing changes until a person confirms (AGENTS.md 1.5). "Request evidence" opens the request's preview (AIV-P1-038); only its Send sends (AIV-P1-039), or, with sending off, creates it for the recruiter to send by a copied link (AIV-P1-204).
 */
export function ProfileLive({
  profile,
  candidateId,
  linkCandidates,
  canSendEvidence,
  followUpPolicy,
  next,
  history,
  roles,
  notes,
  openRequest = false,
  requestStatus,
  children,
}: {
  profile: ProfileData;
  candidateId: string;
  linkCandidates: boolean;
  /** Whether sending is on here (OUTBOUND, AIV-P1-165): off, the request is created and its link copied (AIV-P1-204). */
  canSendEvidence: boolean;
  /** The workspace's follow-up policy, which the request preview states (AIV-P1-107). */
  followUpPolicy: FollowUpPolicy;
  next: ProfileNext;
  history: HistoryView | null;
  roles: RolesView | null;
  /** "Notes" (AIV-P1-208), below the interview history. */
  notes?: ReactNode;
  /** My desk's "Step in" (AIV-P2-017): focus "Request evidence" on arrival; a URL never opens or creates anything. */
  openRequest?: boolean;
  /**
   * The candidate's request: how its email was not delivered (AIV-P1-170), and the GitHub login she confirmed
   * (AIV-P1-187); absent for members who send no requests.
   */
  requestStatus?: { notDelivered: DeliveryFailure | null; confirmedLogin: string | null } | undefined;
  children?: ReactNode;
}) {
  const t = useTranslations('ranking');
  useLiveRefresh(profile.cv !== null && IN_PROGRESS.includes(profile.cv.state));
  const retry = useCvRetryController();
  const target = useHashTarget();
  const { jobId } = profile;
  const rows = next.row ? [next.row] : [];
  const choose = useChooseController({ jobId, rows }, t('choose.defaultReason'), nothing);
  const pack = usePackController(
    { jobId, rows, packs: next.packs },
    t('pack.defaultReason'),
    t('pack.defaultName', { job: profile.jobTitle }),
    nothing,
  );
  const start = useStartController();
  const feedback = useFeedbackController();
  const rename = useNameController({ candidateId, jobId }, profile.name ?? '');
  const resolve = useDuplicateController();
  const request = useEvidenceRequestController({
    jobId,
    jobTitle: profile.jobTitle,
    canSend: canSendEvidence,
    policy: followUpPolicy,
  });
  const { row, interview } = next;
  return (
    <CandidateProfile
      view={{ status: 'ready', ...profile }}
      glance={{ row: next.row, rows: next.rows }}
      linkCandidates={linkCandidates}
      history={history}
      roles={roles}
      notes={notes}
      feedback={profile.canRateAi ? feedback : undefined}
      retry={retry}
      rename={profile.canRename ? rename : undefined}
      resolve={resolve}
      target={target}
      onTargetClosed={clearHashTarget}
      actions={{
        invite: next.offers.invite && row ? () => choose.onPreview([row.id]) : null,
        shortlist: next.offers.shortlist && row ? () => pack.onPreview([row.id]) : null,
        interview:
          interview &&
          (interview.kind === 'start'
            ? { kind: 'start', pending: start.pending, onStart: () => start.onStart(interview.interviewId) }
            : { kind: 'open', href: scorecardHref(interview.interviewId) }),
        previous: next.previous,
        next: next.next,
        requestEvidence: profile.canRequestEvidence
          ? () => request.onOpen([{ candidateId, name: profile.name }])
          : null,
        focusRequestEvidence: openRequest,
      }}
      banner={
        <>
          <SuccessBanner>{choose.done !== null && t('choose.done', { count: choose.done })}</SuccessBanner>
          <ChooseForInterview view={choose} />
          <SuccessBanner>
            {pack.done && (
              <>
                {t('pack.done', { count: pack.done.added, name: pack.done.name })}{' '}
                {/* packHref builds the path from opaque ids, which typed routes cannot check. */}
                <Link href={packHref(jobId, pack.done.packId) as Route} className="underline underline-offset-3">
                  {t('pack.open')}
                </Link>
              </>
            )}
          </SuccessBanner>
          <AddToPack view={pack} />
          {requestStatus?.notDelivered && <NotDelivered failure={requestStatus.notDelivered} />}
          {requestStatus?.confirmedLogin && <ConfirmedLogin login={requestStatus.confirmedLogin} />}
          <EvidenceRequestPreview view={request} />
        </>
      }
    >
      {children}
    </CandidateProfile>
  );
}
