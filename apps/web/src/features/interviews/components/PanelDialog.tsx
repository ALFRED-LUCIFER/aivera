'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Label, PreviewConfirmCard, Select, Textarea } from '@credalent/ui';
import { useId } from 'react';
import { PANEL_REASON_MAX, type PanelView } from '../domain/interviews.ts';
import type { InterviewerOption } from '../domain/schedule.ts';

// AIV-P1-281: "Add interviewer" to a scheduled round, and "Not taking part" for one of a round's interviewers. No
// artboard draws either; both take the shared preview-confirm card with a reason, which the audit log records.

export function PanelDialog({ view, interviewers }: { view: PanelView; interviewers: InterviewerOption[] }) {
  const t = useTranslations('interviews.panel');
  const tr = useTranslations('interviews');
  const id = useId();
  const { row } = view;
  const round = row ? (row.roundName ?? tr('roundNumber', { n: row.round })) : '';
  const name = row ? (row.candidate ?? tr('unnamed')) : '';
  const adding = view.mode === 'add';
  return (
    <PreviewConfirmCard
      title={
        adding
          ? t('addTitle', { round, name })
          : t('withdrawTitle', { interviewer: row?.interviewer ?? tr('you'), round })
      }
      open={row !== null}
      onOpenChange={(open) => {
        if (!open) view.onClose();
      }}
      closeLabel={t('close')}
      confirmLabel={t(adding ? 'confirmAdd' : 'confirmWithdraw')}
      pendingLabel={t('pending')}
      cancelLabel={t('cancel')}
      footer={t('footer')}
      errorMessage={view.error ? t('onPanel') : t('failed')}
      confirmDisabled={!view.canConfirm}
      onConfirm={view.onConfirm}
      onCancel={view.onClose}
      consequence={t(adding ? 'addConsequence' : 'withdrawConsequence')}
    >
      <div className="flex flex-col gap-4">
        {adding && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-who`}>{t('interviewer')}</Label>
            <Select
              id={`${id}-who`}
              value={view.interviewerUserId}
              onChange={(event) => view.onInterviewerChange(event.target.value)}
            >
              <option value="">{t('choose')}</option>
              {interviewers
                .filter((option) => option.value !== row?.interviewerUserId)
                .map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
            </Select>
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-reason`}>{t('reason')}</Label>
          <Textarea
            id={`${id}-reason`}
            required
            rows={2}
            maxLength={PANEL_REASON_MAX}
            value={view.reason}
            onChange={(event) => view.onReasonChange(event.target.value)}
          />
        </div>
      </div>
    </PreviewConfirmCard>
  );
}
