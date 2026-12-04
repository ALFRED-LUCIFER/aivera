'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button, Dialog, DialogClose, Input, Label, Select, Textarea } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { useId } from 'react';
import { DESCRIPTION_MAX, TEXT_MAX } from '@/features/job-new/domain/jobNew.ts';
import type { EditDetailsView } from '../domain/editDetails.ts';
import { jobPageHref } from '../domain/jobHeader.ts';

/**
 * "Edit job details" in the job header's menu (AIV-P1-207): the job's title, description, location and next deadline
 * (AIV-P2-018, what "Jobs by pace" on My desk measures it against), prefilled, with
 * "Save details" as the one primary button. The scoring guide never changes here; the form says so and links to it.
 * Deviations: the Rubric artboard draws no edit form for the job fields (this ticket adds it); a controller hook with
 * the add-a-job zod rules instead of React Hook Form, which is not installed (AGENTS.md 4 allows a small form).
 */
export function EditJobDetails({
  view,
  jobId,
  published,
}: {
  view: EditDetailsView;
  jobId: string;
  published: boolean;
}) {
  const t = useTranslations('jobHeader.details');
  const tCard = useTranslations('jobHeader.owner');
  const ta = useTranslations('access');
  const id = useId();
  return (
    <Dialog
      title={t('title')}
      closeLabel={tCard('close')}
      open={view.open}
      onOpenChange={view.onOpenChange}
      trigger={<Button>{t('open')}</Button>}
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void view.onSave();
        }}
      >
        <p className="text-body text-text-2">
          {t('rubricUnchanged')}{' '}
          {/* The header stays mounted across job pages, so the dialog closes as the link leaves for the rubric. */}
          <DialogClose asChild>
            <Link href={jobPageHref(jobId, 'rubric') as Route} className="underline underline-offset-2">
              {t('rubricLink')}
            </Link>
          </DialogClose>
        </p>
        {published && <p className="text-body text-text-2">{t('published')}</p>}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-title`}>{t('jobTitle')}</Label>
          <Input
            id={`${id}-title`}
            maxLength={TEXT_MAX}
            aria-required="true"
            aria-invalid={view.titleError || undefined}
            aria-describedby={view.titleError ? `${id}-title-error` : undefined}
            value={view.values.title}
            onChange={(event) => view.onChange('title', event.target.value)}
          />
          {view.titleError && (
            <span id={`${id}-title-error`} role="alert" className="text-meta text-err-text">
              {t('titleRequired')}
            </span>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-description`}>{t('description')}</Label>
          <Textarea
            id={`${id}-description`}
            rows={8}
            maxLength={DESCRIPTION_MAX}
            value={view.values.description}
            onChange={(event) => view.onChange('description', event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-location`}>{t('location')}</Label>
          <Input
            id={`${id}-location`}
            maxLength={TEXT_MAX}
            value={view.values.location}
            onChange={(event) => view.onChange('location', event.target.value)}
          />
        </div>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-body font-semibold">{t('deadline')}</legend>
          <p id={`${id}-deadline-help`} className="text-meta text-text-2">
            {t('deadlineHelp')}
          </p>
          <div className="flex flex-wrap gap-3">
            <div className="flex min-w-40 flex-1 flex-col gap-1.5">
              <Label htmlFor={`${id}-deadline-kind`}>{t('deadlineKind')}</Label>
              <Select
                id={`${id}-deadline-kind`}
                value={view.values.deadlineKind}
                onChange={(event) => view.onChange('deadlineKind', event.target.value)}
              >
                <option value="shortlist">{t('kinds.shortlist')}</option>
                <option value="decision">{t('kinds.decision')}</option>
              </Select>
            </div>
            <div className="flex min-w-40 flex-1 flex-col gap-1.5">
              <Label htmlFor={`${id}-deadline-on`}>{t('deadlineOn')}</Label>
              <Input
                id={`${id}-deadline-on`}
                type="date"
                aria-describedby={`${id}-deadline-help`}
                value={view.values.deadlineOn}
                onChange={(event) => view.onChange('deadlineOn', event.target.value)}
              />
            </div>
          </div>
        </fieldset>
        {view.failed && (
          <p role="alert" className="text-meta text-err-text">
            {view.failed === 'saveForbidden' ? ta('saveForbidden') : t('failed')}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary">
            {view.pending ? t('saving') : t('save')}
          </Button>
          <DialogClose asChild>
            <Button type="button">{tCard('cancel')}</Button>
          </DialogClose>
        </div>
      </form>
    </Dialog>
  );
}
