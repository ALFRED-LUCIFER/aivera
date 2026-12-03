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

import { useTranslations } from '@credalent/i18n/react';
import { Card, StatusBadge } from '@credalent/ui';
import { scorecardHref } from '@/features/interviews/domain/interviews.ts';
import { packHref } from '@/features/ranking/domain/pack.ts';
import type { YouItem } from '../domain/desk.ts';
import { QueueRow } from './QueueRow.tsx';

/**
 * My desk's "Waiting on you" (AIV-P2-017): what holds a role up until the member acts, oldest first, each with how long
 * it has waited and a link that opens it. Rubrics to approve (AIV-P1-084), a rubric sent to this hiring owner, ready
 * decision packs, the member's own scorecards and the new applications to triage.
 */
export function WaitingOnYou({ items }: { items: YouItem[] }) {
  const t = useTranslations('desk');
  return (
    <Card title={t('waitingOnYou')} level={2}>
      <p className="mb-3 text-meta text-text-2">{t('youIntro')}</p>
      {items.length === 0 ? (
        <p className="text-text-2">{t('nothingOnYou')}</p>
      ) : (
        <ul className="flex flex-col">
          {items.map((item) => {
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
