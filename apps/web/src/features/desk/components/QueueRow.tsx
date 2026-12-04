'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button, buttonClassName } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * One row of a desk queue (Desk artboard .row): what is waiting and its context, its age ("3 days", "Today"), and the
 * action that opens it, a small button-styled link, or a button that opens a preview on the page (AIV-P1-170). `badge`
 * is a status word with its icon, before the age.
 */
export function QueueRow({
  title,
  context,
  age,
  badge,
  action,
}: {
  title: string;
  context: string;
  /** Calendar days waiting; null shows no age (a done item). */
  age: number | null;
  badge?: ReactNode;
  action?:
    { href: string; label: string; name?: string } | { onClick: () => void; label: string; name?: string } | undefined;
}) {
  const t = useTranslations('desk');
  return (
    <li className="flex flex-wrap items-center gap-3 border-border py-3 first:pt-0 not-first:border-t">
      <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-0.5">
        <span className="font-semibold">{title}</span>
        <span className="text-meta text-text-2">{context}</span>
      </div>
      {badge}
      {age !== null && (
        <span className="text-meta whitespace-nowrap text-text-2 tabular-nums">{t('age', { days: age })}</span>
      )}
      {action &&
        ('href' in action ? (
          // The hrefs are built from opaque ids, which typed routes cannot check.
          <Link href={action.href as Route} aria-label={action.name} className={buttonClassName('secondary')}>
            {action.label}
          </Link>
        ) : (
          <Button variant="secondary" aria-label={action.name} onClick={action.onClick}>
            {action.label}
          </Button>
        ))}
    </li>
  );
}
