'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Card, StatusBadge } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import type { AnsweredItem } from '../domain/desk.ts';

/**
 * My desk's answered evidence requests (AIV-P1-042): "Sara Al Qahtani answered your evidence request", once what she
 * sent has been read, each opening her profile for the job; a file the malware scan refused says so in words. The Desk
 * artboard draws these as rows of its "Waiting on you" card. Deviations, each with its reason:
 * - Its own card, "Evidence answered", beside the two queues, not rows of "Waiting on you": an answer read is news to
 *   open, with no waiting time the queue's oldest-first order could place (AIV-P2-017 keeps it apart).
 * - "Open" is a text link, as in the other desk cards here, not a small button: one style for every card's rows.
 * Nothing is rendered when there is nothing answered, so the desk keeps its two cards.
 */
export function DeskAnswered({ items }: { items: AnsweredItem[] }) {
  const t = useTranslations('desk');
  if (!items.length) return null;
  return (
    <Card title={t('answered')} level={2}>
      <ul className="flex flex-col">
        {items.map((item) => (
          <li
            key={item.requestId}
            className="flex flex-wrap items-center justify-between gap-3 border-border py-3 first:pt-0 not-first:border-t"
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-semibold">
                {t('answeredBy', { named: item.candidate ? 'yes' : 'no', name: item.candidate ?? '' })}
              </span>
              <span className="text-meta text-text-2">{item.job}</span>
              {item.refused > 0 && (
                <StatusBadge status="needsValidation" label={t('refusedFiles', { count: item.refused })} />
              )}
            </div>
            <Link
              href={item.href as Route}
              aria-label={t('openAnswered', { named: item.candidate ? 'yes' : 'no', name: item.candidate ?? '' })}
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
