'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Card } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import type { ClientLinkItem } from '../domain/desk.ts';

/**
 * My desk's "Client decisions received" (AIV-P2-015): a client answered one of the member's shortlist links, each row
 * opening the pack, where the client's choices sit next to each candidate. Deviation: the Desk artboard draws no such
 * row; it is its own card, as "Evidence answered" is: news to open, with no waiting time for the queues' order
 * (AIV-P2-017). Nothing renders when none.
 */
export function DeskClientDecisions({ items }: { items: ClientLinkItem[] }) {
  const t = useTranslations('desk');
  if (!items.length) return null;
  return (
    <Card title={t('clientDecisions')} level={2}>
      <ul className="flex flex-col">
        {items.map((item) => (
          <li
            key={item.shareId}
            className="flex flex-wrap items-center justify-between gap-3 border-border py-3 first:pt-0 not-first:border-t"
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-semibold">{t('clientDecisionsFor', { job: item.job })}</span>
              <span className="text-meta text-text-2">{t('clientDecisionsFrom', { client: item.client })}</span>
            </div>
            <Link
              href={item.href as Route}
              aria-label={t('openPackLabel', { job: item.job })}
              className="text-body underline underline-offset-2"
            >
              {t('open')}
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
