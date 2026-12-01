'use client';

import { useTimeZone, useTranslations } from '@credalent/i18n/react';
import { Button, Card, Dialog, Label, Textarea } from '@credalent/ui';
import { useId } from 'react';
import type { NotesView } from '../domain/notes.ts';

// AIV-P1-208: "Notes" on the candidate evidence profile. The Candidate artboard (docs/01-design/artboards/Candidate.dc.html)
// draws no notes panel; this ticket adds it. Deviations, each for this ticket or a rule:
// - a full-width card below "Interview history and score changes", in the style of that card (the shared Card, the
//   section heading and 14 px body);
// - "Add note" is a secondary button: the profile keeps its one primary action (DESIGN.md);
// - each note's time is in the workspace's time zone, named, as the Audit trail writes it;
// - "Delete" asks first in the shared Dialog; the dialog's Delete is its one primary button.

export function NotesPanel({ view }: { view: NotesView }) {
  const t = useTranslations('candidateProfile.notes');
  const tHistory = useTranslations('candidateProfile.history');
  const timeZone = useTimeZone();
  const id = useId();
  return (
    <Card>
      <section aria-labelledby="notes" className="flex flex-col gap-3.5">
        <h2 id="notes" tabIndex={-1} className="scroll-mt-6 font-display text-section text-text">
          {t('title')}
        </h2>
        <p className="max-w-[72ch] text-body text-text-2">{t('intro')}</p>
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            view.onAdd();
          }}
        >
          <Label htmlFor={`${id}-body`}>{t('label')}</Label>
          <Textarea
            id={`${id}-body`}
            rows={3}
            required
            // The browser keeps no copy: a note about a candidate is not kept in its form history (AGENTS.md 1.2).
            autoComplete="off"
            value={view.draft}
            aria-invalid={view.tooLong || undefined}
            aria-describedby={view.tooLong ? `${id}-limit` : undefined}
            onChange={(event) => view.onDraftChange(event.target.value)}
          />
          {view.tooLong && (
            <p id={`${id}-limit`} className="text-meta font-semibold text-err-text">
              {t('tooLong')}
            </p>
          )}
          {view.failed && (
            <p role="alert" className="text-meta font-semibold text-err-text">
              {t('failed')}
            </p>
          )}
          <div>
            <Button type="submit" disabled={view.pending}>
              {t('add')}
            </Button>
          </div>
        </form>
        {view.notes.length === 0 ? (
          <p className="text-body text-text-2">{t('empty')}</p>
        ) : (
          <ol aria-label={t('listLabel')} className="flex flex-col">
            {view.notes.map((note) => (
              <li
                key={note.id}
                className="flex flex-col gap-1 border-border not-first:mt-3 not-first:border-t not-first:pt-3"
              >
                <span id={`${id}-${note.id}`} className="text-body font-semibold text-text">
                  {note.authorName ?? tHistory('byUnknown')}{' '}
                  <span className="font-normal text-text-2 tabular-nums">
                    {tHistory('atTime', { at: new Date(note.at), timeZone })}
                  </span>
                </span>
                <p className="text-body whitespace-pre-wrap text-text">{note.body}</p>
                {note.mine && (
                  <div>
                    <Dialog
                      open={view.confirming === note.id}
                      onOpenChange={(open) => view.onConfirmChange(open ? note.id : null)}
                      title={t('deleteTitle')}
                      description={t('deleteBody')}
                      closeLabel={t('close')}
                      closeDisabled={view.pending}
                      trigger={
                        <Button size="compact" aria-describedby={`${id}-${note.id}`}>
                          {t('delete')}
                        </Button>
                      }
                    >
                      <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" onClick={() => view.onConfirmChange(null)} disabled={view.pending}>
                          {t('cancel')}
                        </Button>
                        <Button type="button" variant="primary" onClick={view.onDelete} disabled={view.pending}>
                          {t('confirmDelete')}
                        </Button>
                      </div>
                    </Dialog>
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
    </Card>
  );
}
