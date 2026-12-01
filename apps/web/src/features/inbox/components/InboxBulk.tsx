'use client';

import { useTranslations } from '@credalent/i18n/react';
import { BulkActionBar, PreviewBanner, SuccessBanner } from '@credalent/ui';
import { MAX_MOVE, MOVES, type InboxBulkView, type Move } from '../domain/bulk.ts';

// AIV-P1-023: the Inbox artboard's bulk bar and its preview. Deviations, each for a ticket or a rule:
// - no "Request evidence" in the bar: its preview and send are AIV-P1-038/039 (the ticket's "Not in this ticket");
// - the bar and the preview sit above the views, not in the table card's header strip: the shared BulkActionBar is a
//   card of its own, as on the ranking; the preview is the shared inline PreviewBanner, listing everyone it moves;
// - no per-row action buttons: a single row is acted on by selecting it, through the same bar and preview;
// - a person in several jobs is assessed fully for their best-fit job only and may stay in the Inbox under another
//   (the owner's decision on #87); the talent pool takes every new application of theirs.

/** The outcome of the last confirmed move, the open preview, and the bar while people are selected. */
export function InboxBulk({ bulk }: { bulk: InboxBulkView }) {
  const t = useTranslations('inbox.bulk');
  const { preview, done } = bulk;
  return (
    <>
      <SuccessBanner>
        {done && (
          <>
            {done.skipped.length === 0
              ? t(`done.${done.to}`, { count: done.done })
              : t('done.some', { done: done.done, total: done.total })}
            {done.skipped.map((s) => ` ${t(`done.${s.reason}`, { name: s.name ?? t('unnamed') })}`).join('')}
          </>
        )}
      </SuccessBanner>
      {preview && (
        <PreviewBanner
          key={bulk.opened}
          level={2}
          title={t(`preview.${preview.to}`, { count: preview.people.length })}
          confirmLabel={t(`actions.${preview.to}`)}
          pendingLabel={t('preview.pending')}
          cancelLabel={t('preview.cancel')}
          footer={t('preview.footer')}
          errorMessage={t('preview.failed')}
          onConfirm={bulk.onConfirm}
          onCancel={bulk.onCancel}
        >
          <ul className="flex flex-col divide-y divide-border">
            {preview.people.map((person) => (
              <li key={person.id} className="py-2 font-semibold">
                {person.name ?? t('unnamed')}
              </li>
            ))}
          </ul>
        </PreviewBanner>
      )}
      <BulkActionBar<{ to: Move; ids: readonly string[] }>
        label={t('label')}
        selectedIds={bulk.selectedIds}
        selectedLabel={t('selected', { count: bulk.selectedIds.length })}
        previewNote={t('previewNote')}
        actions={MOVES.map((to) => ({
          id: to,
          label: bulk.tooMany(to) ? t('tooMany', { max: MAX_MOVE }) : t(`actions.${to}`),
          disabled: bulk.tooMany(to),
          preview: (ids: readonly string[]) => ({ to, ids }),
        }))}
        onPreview={({ to, ids }) => bulk.onPreview(to, ids)}
      />
    </>
  );
}
