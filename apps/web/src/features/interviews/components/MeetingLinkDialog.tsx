'use client';

// AIV-P1-197: the interview's meeting link, from the Interviews list. No artboard draws this dialog; it follows the
// Schedule dialog's pattern with the shared Dialog and fields.
import { useTranslations } from '@credalent/i18n/react';
import { MEETING_URL_MAX } from '@credalent/interviews';
import { Button, Dialog, Input, Label } from '@credalent/ui';
import { useId } from 'react';
import type { MeetingLinkView } from '../domain/meetingLink.ts';

export function MeetingLinkDialog({ view }: { view: MeetingLinkView }) {
  const t = useTranslations('interviews');
  const id = useId();
  const { row } = view;
  return (
    <Dialog
      open={row !== null}
      onOpenChange={(open) => {
        if (!open) view.onClose();
      }}
      title={t('meetingLink.title')}
      description={row ? t('schedule.description', { name: row.candidate ?? t('unnamed'), job: row.job }) : undefined}
      closeLabel={t('meetingLink.close')}
      closeDisabled={view.pending}
    >
      {row && (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            view.onSave();
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-url`}>{t('meetingLink.label')}</Label>
            <Input
              id={`${id}-url`}
              type="url"
              inputMode="url"
              autoComplete="off"
              maxLength={MEETING_URL_MAX + 1}
              value={view.url}
              aria-invalid={view.error === 'refused'}
              aria-describedby={`${id}-help${view.error ? ` ${id}-error` : ''}`}
              onChange={(event) => view.onUrlChange(event.target.value)}
            />
            <p id={`${id}-help`} className="text-meta text-text-2">
              {t('meetingLink.help')}
            </p>
          </div>
          {view.error && (
            // The message names what is wanted; it never repeats what was pasted (AGENTS.md 1.2).
            <p id={`${id}-error`} role="alert" className="text-meta font-semibold text-err-text">
              {t(`meetingLink.errors.${view.error}`)}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {row.meetingUrl && (
              <Button type="button" variant="ghost" onClick={view.onRemove} disabled={view.pending}>
                {t('meetingLink.remove')}
              </Button>
            )}
            <Button type="button" onClick={view.onClose} disabled={view.pending}>
              {t('meetingLink.cancel')}
            </Button>
            <Button type="submit" variant="primary" disabled={view.pending}>
              {view.pending ? t('meetingLink.saving') : t('meetingLink.save')}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
