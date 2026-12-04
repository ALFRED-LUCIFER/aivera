'use client';
// The Decision packs page (AIV-P1-219). Deviation: there is no artboard for this screen (docs/01-design/screens.md maps
// Pack.dc.html to the per-job pages only), so it follows the Interviews list's pattern (PageHeader over the shared
// DataTable, a status Chip with its icon and word) and reuses Pack's copy and type.
import type { Messages } from '@credalent/i18n';
import { useTranslations } from '@credalent/i18n/react';
import { buttonClassName, Chip, DataTable, type DataTableColumn } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { packHref } from '@/features/ranking/domain/pack.ts';
import { PACKS_COLUMNS, type PacksListRow } from '../domain/packsList.ts';

export type PacksListView =
  { status: 'loading' } | { status: 'error'; onRetry: () => void } | { status: 'ready'; rows: PacksListRow[] };

const glyph = (children: ReactNode) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    className="size-3.5 shrink-0"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {children}
  </svg>
);
const clock = glyph(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </>,
);
const tick = glyph(<path d="m5 12.5 4.5 4.5L19 7.5" />);
const link = glyph(
  <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
);
const unlinked = glyph(<path d="M15 9l3-3M6 18l3-3M9 6V3M15 21v-3M3 9h3M21 15h-3" />);
const dash = glyph(<path d="M6 12h12" />);

type Column = keyof Messages['packsList']['columns'];

// Module-level cell renderers (stable across renders); the component adds the translated headers.
const cells: Record<Column, (row: PacksListRow) => ReactNode> = {
  job: (row) => row.job,
  pack: (row) => (
    // packHref builds the path from opaque ids, which typed routes cannot check.
    <Link href={packHref(row.jobId, row.id) as Route} className="font-semibold text-text underline underline-offset-3">
      {row.name}
    </Link>
  ),
  candidates: (row) => <Members count={row.members} />,
  prepared: (row) => <Prepared at={row.preparedAt} />,
  shared: (row) => <Shared row={row} />,
  decision: (row) => <Decision decided={row.decided} />,
};

/** Every decision pack the member may read, newest first, each opening its page. */
export function PacksList({ view }: { view: PacksListView }) {
  const t = useTranslations('packsList');
  const columns: DataTableColumn<PacksListRow>[] = PACKS_COLUMNS.map((id) => ({
    id,
    header: t(`columns.${id}`),
    cell: cells[id],
  }));
  return (
    <DataTable
      caption={t('caption')}
      columns={columns}
      rows={view.status === 'ready' ? view.rows : []}
      getRowId={(row) => row.id}
      emptyMessage={
        <span className="flex flex-col items-start gap-3">
          <span>{t('empty')}</span>
          <Link href="/app/jobs" className={buttonClassName('primary')}>
            {t('toJobs')}
          </Link>
        </span>
      }
      loading={view.status === 'loading'}
      loadingLabel={t('loading')}
      {...(view.status === 'error' && {
        error: { message: t('error'), retryLabel: t('retry'), onRetry: view.onRetry },
      })}
    />
  );
}

function Members({ count }: { count: number }) {
  const t = useTranslations('packsList');
  return <span className="whitespace-nowrap tabular-nums">{t('members', { count })}</span>;
}

/** In the workspace time zone, which the IntlProvider carries. */
function Prepared({ at }: { at: string }) {
  const t = useTranslations('packsList');
  return <span className="whitespace-nowrap tabular-nums">{t('prepared', { date: new Date(at) })}</span>;
}

// Colour never alone: every state has its icon and its word (DESIGN.md).
function Shared({ row: { shared } }: { row: PacksListRow }) {
  const t = useTranslations('packsList');
  const icon = { none: dash, active: link, inactive: unlinked }[shared.state];
  return (
    <Chip icon={icon} className="whitespace-nowrap">
      {shared.state === 'active' ? t('shared.active', { count: shared.count }) : t(`shared.${shared.state}`)}
    </Chip>
  );
}

function Decision({ decided }: { decided: boolean }) {
  const t = useTranslations('packsList');
  return (
    <Chip tone={decided ? 'ok' : 'neutral'} icon={decided ? tick : clock} className="whitespace-nowrap">
      {t(decided ? 'decision.decided' : 'decision.waiting')}
    </Chip>
  );
}
