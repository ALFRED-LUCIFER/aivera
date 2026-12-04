'use client';

import type { DuplicateResolution } from '@credalent/evidence';
import { useTranslations } from '@credalent/i18n/react';
import { Button, Dialog, RadioGroup } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import type { RefObject } from 'react';
import { RESOLUTIONS, type DuplicateNote, type DuplicateView } from '../domain/duplicates.ts';
import { icon } from './icon.tsx';

// AIV-P1-133: "Also submitted by another applicant" under a card's source chips, citing the other applicant's source,
// and "Resolve" with its reasons in the shared Dialog. The Candidate artboard (docs/01-design/artboards/Candidate.dc.html)
// draws no duplicate note; this is the ticket's deliverable. Neutral ink with an icon and the words: never the
// highlighter (the assessment does not rest on it) and never a warning colour (DESIGN.md: status is icon and word).
// A source cited on two competencies puts its note on both cards, so each note holds only the "Resolve" button and the
// view mounts one ResolveDialog: two dialogs never open at once.

const copyIcon = icon(
  <>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V6a2 2 0 0 1 2-2h9" />
  </>,
);
// A status travels with an icon and its words (DESIGN.md).
const checkIcon = icon(<path d="m5 12 5 5 9-10" />);

/** The button that last opened the dialog, so focus goes back to it on close: the dialog has no trigger of its own. */
type Opener = RefObject<HTMLElement | null>;

export function DuplicateNotes({
  notes,
  view,
  opener,
}: {
  notes: DuplicateNote[];
  view: DuplicateView | undefined;
  opener: Opener;
}) {
  const t = useTranslations('evidence.duplicate');
  const unnamed = useTranslations('ranking')('unnamed');
  return (
    <ul className="flex flex-col gap-2">
      {notes.map((note) => {
        const cites = t('cites', {
          kind: t(`kind.${note.kind}`),
          label: note.label,
          name: note.name ?? unnamed,
          at: note.capturedAt,
        });
        return (
          <li key={note.flagId} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-body text-text">
            <span className="inline-flex items-center gap-1.5 font-medium">
              {copyIcon}
              {t('flag')}
            </span>
            <span className="text-meta text-text-2">
              {/* href is built from opaque ids only (profileHref), which typed routes cannot check. */}
              {note.href ? (
                <Link href={note.href as Route} className="underline underline-offset-2 hover:text-text">
                  {cites}
                </Link>
              ) : (
                cites
              )}
            </span>
            {note.resolution && (
              <span className="inline-flex items-center gap-1 text-meta text-text-2">
                {checkIcon}
                {t('resolved', { reason: t(`resolution.${note.resolution}`) })}
              </span>
            )}
            {view && (
              <Button
                size="compact"
                aria-haspopup="dialog"
                onClick={(event) => {
                  opener.current = event.currentTarget;
                  view.onOpenChange(note.flagId, true);
                }}
              >
                {t('resolve')}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The one "Resolve" dialog of a view, for the flag `view.flagId` names. */
export function ResolveDialog({ view, opener }: { view: DuplicateView; opener: Opener }) {
  const t = useTranslations('evidence.duplicate');
  const { flagId } = view;
  return (
    <Dialog
      open={flagId !== null}
      onOpenChange={(next) => flagId && view.onOpenChange(flagId, next)}
      onCloseAutoFocus={(event) => {
        if (!opener.current?.isConnected) return;
        event.preventDefault();
        opener.current.focus();
      }}
      title={t('dialog.title')}
      description={t('dialog.description')}
      closeLabel={t('dialog.close')}
      closeDisabled={view.pending}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (view.resolution) view.onConfirm();
        }}
      >
        <RadioGroup
          legend={t('dialog.legend')}
          required
          options={RESOLUTIONS.map((value) => ({ value, label: t(`resolution.${value}`) }))}
          value={view.resolution ?? ''}
          onValueChange={(value) => view.onResolutionChange(value as DuplicateResolution)}
        />
        {view.failed && (
          <p role="alert" className="text-meta font-semibold text-err-text">
            {t('dialog.failed')}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" onClick={() => flagId && view.onOpenChange(flagId, false)} disabled={view.pending}>
            {t('dialog.cancel')}
          </Button>
          <Button type="submit" variant="primary" disabled={view.pending || !view.resolution}>
            {view.pending ? t('dialog.confirming') : t('dialog.confirm')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
