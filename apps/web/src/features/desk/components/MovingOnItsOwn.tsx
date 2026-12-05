'use client';
// AIV-P1-266: what another person holds, which board S.1 has no place for, kept under the action cards as "Moving on
// its own", collapsed (the ticket's deviation): scoring guides with the hiring owner or approved this past week
// (AIV-P1-014), and shortlist links waiting on the client (AIV-P2-015). Evidence still with candidates moved to the
// "waiting on proof" cards. Each row's button is 40 px (AGENTS.md 4 targets); copy says "job", not "role".

import { useTranslations } from '@credalent/i18n/react';
import { StatusBadge } from '@credalent/ui';
import type { OthersItem } from '../domain/desk.ts';
import { QueueRow } from './QueueRow.tsx';

/** "Moving on its own (N)", a native disclosure, closed until the member opens it; nothing renders with no item. */
export function MovingOnItsOwn({ items }: { items: OthersItem[] }) {
  const t = useTranslations('desk');
  if (!items.length) return null;
  return (
    <details className="rounded-card border border-border bg-surface p-4 shadow-1">
      <summary className="cursor-pointer text-card font-semibold">
        {t('simple.moving', { count: items.length })}
      </summary>
      <ul className="mt-3 flex flex-col">
        {items.map((item) =>
          item.kind === 'approval' ? (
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
          ) : (
            <QueueRow
              key={item.key}
              title={t('clientWaiting')}
              context={t('clientWaitingFor', { job: item.job, client: item.client })}
              age={item.age}
              action={{ href: item.href, label: t('open'), name: t('openPackLabel', { job: item.job }) }}
            />
          ),
        )}
      </ul>
    </details>
  );
}
