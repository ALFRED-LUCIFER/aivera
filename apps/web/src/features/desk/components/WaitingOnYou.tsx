'use client';
// Deviations from the Desk artboard's "Waiting on you", each with its reason:
// - The rubric row reads "Approve the scoring guide", not "Send rubric for approval": since ADR-014 the recruiter
//   approves their own draft and sending it to the hiring owner is optional; "scoring guide" is the plain-words copy
//   (AIV-P1-165 §15).
// - "Triage new applications" counts the applications not yet assessed across the member's jobs; it does not say "212
//   arrived since Friday" or "20 flagged as worth your time": no contract reports a first-pass flag yet.
// - "Decide the shortlist", not "Decide the Round 2 shortlist": a pack's name is free text, so the job names it.
// - "Add a job" has no plus icon (none in @credalent/ui); copy says "job", not "role" (packages/i18n/test/copy.test.ts).
// - Each row's button is 40 px (AGENTS.md 4 targets), not the artboard's small button.
// - "Evidence request not delivered" (AIV-P1-170) is a row the artboard does not draw: an evidence request whose email
//   was not delivered, with "Send again" opening the shared inline preview in this card, which sends nothing until
//   the person confirms.

import { useTranslations } from '@credalent/i18n/react';
import { Card, PreviewBanner, StatusBadge, SuccessBanner } from '@credalent/ui';
import { scorecardHref } from '@/features/interviews/domain/interviews.ts';
import { packHref } from '@/features/ranking/domain/pack.ts';
import type { ResendView, YouItem } from '../domain/desk.ts';
import { QueueRow } from './QueueRow.tsx';

/** The ICU `named` select for a candidate who may not be named yet. */
const named = (candidate: string | null) => ({ named: candidate ? 'yes' : 'no', name: candidate ?? '' });

/**
 * My desk's "Waiting on you" (AIV-P2-017): what holds a role up until the member acts, oldest first, each with how long
 * it has waited and a link that opens it. Rubrics to approve (AIV-P1-084), a rubric sent to this hiring owner, ready
 * decision packs, the member's own scorecards, the new applications to triage and evidence requests not delivered,
 * whose "Send again" opens `resend`'s preview (AIV-P1-170).
 */
export function WaitingOnYou({ items, resend }: { items: YouItem[]; resend?: ResendView }) {
  const t = useTranslations('desk');
  const shown = items.filter((item) => !(item.kind === 'undelivered' && resend?.sent.includes(item.requestId)));
  const opened = resend?.opened;
  return (
    <Card title={t('waitingOnYou')} level={2}>
      <p className="mb-3 text-meta text-text-2">{t('youIntro')}</p>
      {/* Mounted empty from the start: a status region that mounts with its text in it is often not announced. */}
      <SuccessBanner>{resend?.done && t('resend.sent', named(resend.done.candidate))}</SuccessBanner>
      {opened && resend && (
        <div className="my-3">
          <PreviewBanner
            key={opened.requestId}
            title={t('resend.title', named(opened.candidate))}
            consequence={t('resend.consequence')}
            confirmLabel={t('sendAgain')}
            pendingLabel={t('resend.pending')}
            cancelLabel={t('resend.cancel')}
            footer={t('resend.footer')}
            errorMessage={t('resend.failed')}
            onConfirm={resend.onConfirm}
            onCancel={resend.onCancel}
          >
            <p className="text-body">{t('resend.job', { job: opened.job })}</p>
            <p className="mt-2 text-meta text-text-2">{t('resend.message')}</p>
            <p className="mt-1 whitespace-pre-wrap text-body">{opened.message}</p>
          </PreviewBanner>
        </div>
      )}
      {shown.length === 0 ? (
        <p className="text-text-2">{t('nothingOnYou')}</p>
      ) : (
        <ul className="flex flex-col">
          {shown.map((item) => {
            switch (item.kind) {
              case 'rubric':
              case 'ownerRubric':
                return (
                  <QueueRow
                    key={item.key}
                    title={t('rubricToApprove')}
                    context={t(item.kind === 'rubric' ? 'rubricContext' : 'ownerRubricContext', {
                      job: item.job,
                      version: item.version,
                    })}
                    age={item.age}
                    badge={
                      item.kind === 'rubric' &&
                      item.returned && <StatusBadge status="needsValidation" label={t('returned')} />
                    }
                    action={{
                      href: `/app/jobs/${item.jobId}/rubric`,
                      label: t('open'),
                      name: t('openLabel', { job: item.job }),
                    }}
                  />
                );
              case 'pack':
                return (
                  <QueueRow
                    key={item.key}
                    title={t('pack')}
                    context={t('packContext', { job: item.job, count: item.members })}
                    age={item.age}
                    action={{
                      href: packHref(item.jobId, item.packId),
                      label: t('openPack'),
                      name: t('openPackLabel', { job: item.job }),
                    }}
                  />
                );
              case 'scorecard': {
                const at = item.scheduledAt ? new Date(item.scheduledAt) : null;
                return (
                  <QueueRow
                    key={item.key}
                    title={t('scorecard', {
                      round: item.round,
                      named: item.candidate ? 'yes' : 'no',
                      name: item.candidate ?? '',
                    })}
                    context={t('scorecardContext', {
                      job: item.job,
                      when: item.today ? 'today' : at ? 'past' : 'none',
                      at: at ?? new Date(0),
                    })}
                    age={item.age}
                    action={{
                      href: scorecardHref(item.interviewId),
                      label: t('open'),
                      name: t('openScorecardLabel', { round: item.round, job: item.job }),
                    }}
                  />
                );
              }
              case 'undelivered':
                return (
                  <QueueRow
                    key={item.key}
                    title={t('undelivered', named(item.candidate))}
                    context={t('undeliveredContext', { job: item.job, failure: item.failure })}
                    age={item.age}
                    action={
                      resend && {
                        onClick: () => resend.onOpen(item),
                        label: t('sendAgain'),
                        name: t('sendAgainLabel', { job: item.job }),
                      }
                    }
                  />
                );
              case 'triage':
                return (
                  <QueueRow
                    key={item.key}
                    title={t('triage')}
                    context={t('triageContext', { count: item.count })}
                    age={item.age}
                    action={{ href: '/app/inbox', label: t('openInbox') }}
                  />
                );
            }
          })}
        </ul>
      )}
    </Card>
  );
}
