'use client';

import { useTranslations } from '@credalent/i18n/react';
import {
  AVAILABILITY_MAX,
  LANGUAGE_MAX,
  LANGUAGES_MAX,
  LOCATION_MAX,
  NOTICE_MAX_DAYS,
  SALARY_CURRENCIES,
} from '@credalent/decisions';
import { Button, Card, Dialog, Input, Label, Select, Textarea } from '@credalent/ui';
import { useId, type ReactNode } from 'react';
import { NOTE_MAX, type FactsForm, type FactsView, type NoteView, type PackPage } from '../domain/pack.ts';

// AIV-P1-174: the recruiter's "Note for the hiring owner" above the members, and each member's "Add what you know" /
// "Edit what you know" dialog. Neither is drawn on the Pack artboard (docs/01-design/artboards/Pack.dc.html): the
// owner's screenshot of 29 Nov 2026, recorded in AIV-P1-176 (#709), shows only how the hiring owner reads them.
// Deviations:
// - the forms are the shared Card, Dialog and fields, laid out as the other pack dialogs (CorrectName, ScheduleDialog);
// - the dialog's state is a controller hook with the domain zod schema, as every form in this app, not React Hook Form,
//   which is not installed (AGENTS.md 6.1);
// - languages are one field separated by commas, not a list of chips;
// - "Save note" and the dialog's "Save" are secondary and primary in their own views: the pack's one primary action
//   stays "Record decisions".

// The schema's messages are keys of this catalogue (domain/facts.ts in @credalent/decisions), checked by its test; the
// typed keys' union is too large to narrow a string to.
const message = (t: ReturnType<typeof useTranslations>, key: string) => (t as unknown as (key: string) => string)(key);

/** "Note for the hiring owner": only for those who may write it (`mayPrepare`). */
export function PackNote({ view }: { view: NoteView }) {
  const t = useTranslations('decisionPack.note');
  const tAll = useTranslations();
  const id = useId();
  return (
    <Card>
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          view.onSave();
        }}
      >
        <Label htmlFor={`${id}-note`}>{t('label')}</Label>
        <p id={`${id}-hint`} className="text-meta text-text-2">
          {t('hint')}
        </p>
        <Textarea
          id={`${id}-note`}
          rows={3}
          maxLength={NOTE_MAX}
          // Free text about candidates: the browser keeps no form history of it (AGENTS.md 1.2).
          autoComplete="off"
          aria-describedby={view.error ? `${id}-hint ${id}-error` : `${id}-hint`}
          aria-invalid={view.error ? true : undefined}
          value={view.note}
          onChange={(event) => view.onNoteChange(event.target.value)}
        />
        {view.error && (
          <p id={`${id}-error`} role="alert" className="text-meta font-semibold text-err-text">
            {view.error === 'failed' ? t('failed') : message(tAll, view.error)}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={view.pending}>
            {view.pending ? t('saving') : t('save')}
          </Button>
          {view.saved && <output className="text-meta text-text-2">{t('saved')}</output>}
        </div>
      </form>
    </Card>
  );
}

/** "Add what you know" or, once something is stored, "Edit what you know", opening the member's dialog. */
export function MemberFacts({
  view,
  member,
  name,
}: {
  view: FactsView;
  member: Pick<PackPage['members'][number], 'candidateId' | 'facts'>;
  name: string;
}) {
  const t = useTranslations('decisionPack.facts');
  const tAll = useTranslations();
  const id = useId();
  const open = view.openFor === member.candidateId;
  const label = member.facts ? t('edit') : t('add');
  const field = (key: string, control: (props: { id: string; describedBy?: string }) => ReactNode, hint?: string) => {
    const error = open ? view.errors[key] : undefined;
    const describedBy = [hint && `${id}-${key}-hint`, error && `${id}-${key}-error`].filter(Boolean).join(' ');
    return (
      <div className="flex flex-col gap-1">
        {control({ id: `${id}-${key}`, ...(describedBy ? { describedBy } : {}) })}
        {hint && (
          <p id={`${id}-${key}-hint`} className="text-meta text-text-2">
            {hint}
          </p>
        )}
        {error && (
          <p id={`${id}-${key}-error`} className="text-meta font-semibold text-err-text">
            {message(tAll, error)}
          </p>
        )}
      </div>
    );
  };
  const text = (
    key: keyof FactsForm,
    max: number,
    props: { id: string; describedBy?: string },
    inputMode?: 'numeric' | 'decimal',
  ) => (
    <Input
      id={props.id}
      maxLength={max}
      autoComplete="off"
      {...(inputMode ? { inputMode } : {})}
      aria-describedby={props.describedBy}
      aria-invalid={view.errors[key === 'salaryMin' || key === 'salaryMax' ? 'salary' : key] ? true : undefined}
      value={view.form[key]}
      onChange={(event) => view.onFieldChange(key, event.target.value)}
    />
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => view.onOpenChange(member.candidateId, next)}
      title={t('title', { name })}
      description={t('hint')}
      closeLabel={t('close')}
      closeDisabled={view.pending}
      trigger={
        <Button size="compact" className="self-start" aria-label={t('openFor', { label, name })}>
          {label}
        </Button>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          view.onSave();
        }}
      >
        {field(
          'notice',
          (p) => (
            <>
              <Label htmlFor={p.id}>{t('fields.notice')}</Label>
              {text('notice', String(NOTICE_MAX_DAYS).length, p, 'numeric')}
            </>
          ),
          t('fields.noticeHint'),
        )}
        {field('salary', (p) => (
          <fieldset className="flex flex-col gap-1" aria-describedby={p.describedBy}>
            <legend className="text-meta font-semibold text-text">{t('fields.salary')}</legend>
            <div className="flex flex-wrap gap-2">
              <span className="flex min-w-28 flex-1 flex-col gap-1">
                <Label htmlFor={`${p.id}-min`}>{t('fields.salaryMin')}</Label>
                {text('salaryMin', 12, { id: `${p.id}-min` }, 'decimal')}
              </span>
              <span className="flex min-w-28 flex-1 flex-col gap-1">
                <Label htmlFor={`${p.id}-max`}>{t('fields.salaryMax')}</Label>
                {text('salaryMax', 12, { id: `${p.id}-max` }, 'decimal')}
              </span>
              <span className="flex min-w-24 flex-col gap-1">
                <Label htmlFor={`${p.id}-currency`}>{t('fields.currency')}</Label>
                <Select
                  id={`${p.id}-currency`}
                  value={view.form.currency}
                  onChange={(event) => view.onFieldChange('currency', event.target.value as FactsForm['currency'])}
                >
                  {SALARY_CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              </span>
            </div>
          </fieldset>
        ))}
        {field('location', (p) => (
          <>
            <Label htmlFor={p.id}>{t('fields.location')}</Label>
            {text('location', LOCATION_MAX, p)}
          </>
        ))}
        {field(
          'languages',
          (p) => (
            <>
              <Label htmlFor={p.id}>{t('fields.languages')}</Label>
              {
                // Room for every language and its comma.
                text('languages', (LANGUAGE_MAX + 2) * LANGUAGES_MAX, p)
              }
            </>
          ),
          t('fields.languagesHint'),
        )}
        {field('availability', (p) => (
          <>
            <Label htmlFor={p.id}>{t('fields.availability')}</Label>
            {text('availability', AVAILABILITY_MAX, p)}
          </>
        ))}
        {view.failed && (
          <p role="alert" className="text-meta font-semibold text-err-text">
            {t('failed')}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" onClick={() => view.onOpenChange(member.candidateId, false)} disabled={view.pending}>
            {t('cancel')}
          </Button>
          <Button type="submit" variant="primary" disabled={view.pending}>
            {view.pending ? t('saving') : t('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
