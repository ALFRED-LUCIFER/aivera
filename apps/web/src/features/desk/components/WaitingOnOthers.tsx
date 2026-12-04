'use client';
// Deviations from the Desk artboard's "Waiting on others", each with its reason:
// - A shortlist link waiting on the client reads "Client to respond · {job} shortlist. Waiting for {client}."
//   (AIV-P2-015), not "Client to confirm Round 2 slots": the client answers the shortlist, not interview slots.
// - Several open requests on one job are "Evidence from 5 candidates", not "Work samples from 5 candidates": a request
//   asks for what each candidate's gaps need, not always a work sample.
// - A scoring guide the hiring owner approved this past week stays here as "Done" (AIV-P1-014), after the waiting items.
// - An approval row has an "Open" button (the scoring guide), which the artboard's row lacks, so a keyboard user can reach it.
// - Copy says "job", not "role" (copy rule in packages/i18n/test/copy.test.ts).
// - Each row's button is 40 px (AGENTS.md 4 targets), not the artboard's small button.

import { useTranslations } from '@credalent/i18n/react';
import { Button, Card, Skeleton, StatusBadge } from '@credalent/ui';
import { profileHref } from '@/features/evidence-profile/domain/profile.ts';
import type { OthersItem } from '../domain/desk.ts';
import { QueueRow } from './QueueRow.tsx';

export type DeskState =
  { status: 'loading' } | { status: 'error'; onRetry: () => void } | { status: 'ready'; items: OthersItem[] };

/**
 * My desk's "Waiting on others" (AIV-P2-017): what another person holds or Credalent chases, oldest first. Rubric
 * approvals with the hiring owner (AIV-P1-014), and evidence requests still with candidates: one request is its
 * candidate's row, whose "Step in" opens their profile with "Request evidence" focused (nothing opens or sends by itself); several
 * on one job are one row with how many opened it. Its loading and error states stand for the whole desk.
 */
export function WaitingOnOthers({ state }: { state: DeskState }) {
  const t = useTranslations('desk');
  return (
    <Card title={t('waitingOnOthers')} level={2}>
      <p className="mb-3 text-meta text-text-2">{t('othersIntro')}</p>
      {state.status === 'loading' ? (
        <output aria-busy="true" className="flex flex-col gap-3">
          <span className="sr-only">{t('loading')}</span>
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </output>
      ) : state.status === 'error' ? (
        <div role="alert" className="flex flex-col items-start gap-3">
          <p>{t('error')}</p>
          <Button onClick={state.onRetry}>{t('retry')}</Button>
        </div>
      ) : state.items.length === 0 ? (
        <p className="text-text-2">{t('nothingWaiting')}</p>
      ) : (
        <ul className="flex flex-col">
          {state.items.map((item) => {
            switch (item.kind) {
              case 'approval':
                return (
                  <QueueRow
                    key={item.key}
                    title={t(item.done ? 'rubricApproved' : 'rubricApproval')}
                    context={t(item.owner ? 'approvalWith' : 'approvalOf', {
                      job: item.job,
                      version: item.version,
                      owner: item.owner?.name ?? '',
                      titled: item.owner?.titled ? 'yes' : 'no',
                    })}
                    age={item.done ? null : item.age}
                    badge={item.done && <StatusBadge status="supported" label={t('done')} />}
                    action={{
                      href: `/app/jobs/${item.jobId}/rubric`,
                      label: t('open'),
                      name: t('openLabel', { job: item.job }),
                    }}
                  />
                );
              case 'evidence':
                return (
                  <QueueRow
                    key={item.key}
                    title={t('evidenceFrom', { named: item.candidate ? 'yes' : 'no', name: item.candidate ?? '' })}
                    context={t('evidenceContext', { job: item.job, reminders: item.reminders })}
                    age={item.age}
                    action={{
                      // `request=open` is read by the profile page only to focus "Request evidence"; it opens nothing.
                      href: `${profileHref(item.candidateId, item.jobId)}&request=open`,
                      label: t('stepIn'),
                      name: t('stepInLabel', { job: item.job }),
                    }}
                  />
                );
              case 'client':
                return (
                  <QueueRow
                    key={item.key}
                    title={t('clientWaiting')}
                    context={t('clientWaitingFor', { job: item.job, client: item.client })}
                    age={item.age}
                    action={{ href: item.href, label: t('open'), name: t('openPackLabel', { job: item.job }) }}
                  />
                );
              case 'evidenceGroup':
                return (
                  <QueueRow
                    key={item.key}
                    title={t('evidenceGroup', { count: item.count })}
                    context={t('evidenceGroupContext', { job: item.job, opened: item.opened, count: item.count })}
                    age={item.age}
                  />
                );
            }
          })}
        </ul>
      )}
    </Card>
  );
}
