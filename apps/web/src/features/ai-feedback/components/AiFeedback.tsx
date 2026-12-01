'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button, Label, Select } from '@credalent/ui';
import { useEffect, useId, useRef } from 'react';
import { REASON_CODES, type FeedbackView } from '../domain/feedback.ts';

// AIV-P1-126: "Helpful", "Not helpful" and "Correct…" beside an AI output. Deviation: no artboard draws a feedback
// control (Candidate.dc.html, Interview.dc.html); this ticket adds it, pending the owner's or designer's approval in
// the PR. Words on every button (no icon alone), the 40 px standard size, ghost buttons so the page keeps its one
// primary action; "Not helpful" and "Correct…" open a reason list (the reason codes, no free text) and "Record" sends.

export function AiFeedback({ view }: { view: FeedbackView }) {
  const t = useTranslations('aiFeedback');
  const id = useId();
  const reason = useRef<HTMLSelectElement>(null);
  // The reason list takes focus when it opens, so the keyboard goes on from there (WCAG 2.4.3).
  useEffect(() => {
    if (view.asking) reason.current?.focus();
  }, [view.asking]);
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="sr-only">{t(`group.${view.kind}`)}</legend>
      <div className="flex flex-wrap items-center gap-1">
        <Button variant="ghost" disabled={view.pending} onClick={view.onHelpful}>
          {t('helpful')}
        </Button>
        {(['not_helpful', 'corrected'] as const).map((verdict) => (
          <Button
            key={verdict}
            variant="ghost"
            disabled={view.pending}
            aria-expanded={view.asking === verdict}
            aria-controls={view.asking === verdict ? `${id}-ask` : undefined}
            onClick={() => view.onAsk(verdict)}
          >
            {t(verdict === 'corrected' ? 'correct' : 'notHelpful')}
          </Button>
        ))}
      </div>
      {view.asking && (
        <form
          id={`${id}-ask`}
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            view.onSend();
          }}
        >
          <span className="flex flex-col gap-1">
            <Label htmlFor={`${id}-reason`}>{t('reason')}</Label>
            <Select
              id={`${id}-reason`}
              ref={reason}
              required
              value={view.reason}
              onChange={(event) => view.onReasonChange(event.target.value as FeedbackView['reason'])}
            >
              <option value="">{t('choose')}</option>
              {REASON_CODES.map((code) => (
                <option key={code} value={code}>
                  {t(`reasons.${code}`)}
                </option>
              ))}
            </Select>
          </span>
          <Button type="submit" disabled={view.pending}>
            {t('record')}
          </Button>
        </form>
      )}
      <output className="text-meta text-text-2 empty:hidden">{view.recorded && t('thanks')}</output>
      {view.failed && (
        <p role="alert" className="text-meta font-semibold text-err-text">
          {t('failed')}
        </p>
      )}
    </fieldset>
  );
}
