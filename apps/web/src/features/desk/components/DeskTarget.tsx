'use client';
// Deviations from the Desk artboard's target card, each with its reason:
// - No "Fastest moves today" beside it: those suggestions are AIV-P2-019.
// - The row of boxes, one per job of the target, is drawn up to 30 jobs; past that the figures alone carry it, as 30+
//   boxes no longer read as a count.

import type { MetricValue, MonthlyTarget } from '@credalent/insights';
import { useTranslations } from '@credalent/i18n/react';
import { Card, ValueBasis } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';

const BOXES_MAX = 30;

/** The count as text; a figure always has its basis beside it (AGENTS.md 1.7). */
const figure = (metric: MetricValue) => (metric.value === null ? '' : String(metric.value));

/**
 * My desk's monthly target (AIV-P2-016): "November target: 15 jobs closed", the jobs closed this month marked Observed,
 * those likely to close marked Projection, and the days left. With no target set it shows "Set a monthly target" and
 * no figure; an admin's links to Settings.
 */
export function DeskTarget({
  target,
  today,
  settingsHref,
}: {
  target: MonthlyTarget;
  /** Names the month, in the workspace's time zone. */
  today: Date;
  /** Admins only: where the target is set. */
  settingsHref: Route | null;
}) {
  const t = useTranslations('desk.target');
  const tb = useTranslations('insights.basis');
  if (!target.set)
    return (
      <Card title={t('unsetTitle')} level={2}>
        {settingsHref ? (
          <Link href={settingsHref} className="text-body underline underline-offset-2">
            {t('unset')}
          </Link>
        ) : (
          <div className="flex flex-col gap-1">
            <p className="font-semibold">{t('unset')}</p>
            <p className="text-text-2">{t('unsetHelp')}</p>
          </div>
        )}
      </Card>
    );
  const closed = target.closed.value ?? 0;
  const likely = target.likely.value ?? 0;
  return (
    <Card title={t('title', { today, target: target.target })} level={2}>
      <div className="flex flex-col gap-3.5">
        {target.target <= BOXES_MAX && (
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a row of boxes has no HTML tag; ARIA img names it
          <div role="img" aria-label={t('chart', { closed, target: target.target, likely })} className="flex gap-1">
            {Array.from({ length: target.target }, (_, i) => (
              <i
                key={i}
                className={`h-7 flex-1 rounded-xs ${
                  i < closed
                    ? 'score-solid'
                    : i < closed + likely
                      ? 'score-hatch'
                      : 'shadow-[inset_0_0_0_1.5px_var(--border-strong)]'
                }`}
              />
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <span className="flex items-center gap-2">
            <strong className="text-section tabular-nums">{figure(target.closed)}</strong> {t('closed')}
            <ValueBasis basis="observed" label={tb('observed')} />
          </span>
          <span className="flex items-center gap-2">
            <strong className="text-section tabular-nums">{figure(target.likely)}</strong> {t('likely')}
            <ValueBasis basis="projection" label={tb('projection')} />
          </span>
          <span className="text-meta text-text-2">{t('daysLeft', { days: target.daysLeft })}</span>
        </div>
      </div>
    </Card>
  );
}
