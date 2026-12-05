'use client';

import { JOIN_TIMES_MAX, type TimeRange } from '@credalent/decisions';
import { useTimeZone, useTranslations } from '@credalent/i18n/react';
import { Button, Checkbox, Input, Label } from '@credalent/ui';
import { useId } from 'react';
import type { JoinDraft } from '../domain/client.ts';

// AIV-P1-282: with Interview, the hiring owner may say they will join it, and when they are free. Not on board S.7,
// which predates it; the fields follow the Schedule dialog's date and time fields, in the page's time zone.

/** "I'll join the interview" and up to three times that suit, or once sent what was sent. */
export function JoinFields({
  name,
  join,
  sent,
  readOnly,
  onChange,
}: {
  name: string;
  join: JoinDraft;
  /** What was sent; shown instead of the fields once the answers are sent. */
  sent: { willJoin: boolean; times: TimeRange[] } | undefined;
  readOnly: boolean;
  onChange: (join: JoinDraft) => void;
}) {
  const t = useTranslations('clientPack.simple.join');
  const timeZone = useTimeZone();
  const id = useId();
  if (readOnly)
    return sent?.willJoin ? (
      <p className="text-body text-text">
        {t('sent')}
        {sent.times.map((time) => (
          <span key={time.start} className="block text-meta text-text-2">
            {t('suits', { start: new Date(time.start), end: new Date(time.end), timeZone })}
          </span>
        ))}
      </p>
    ) : null;
  const setTime = (i: number, part: 'date' | 'from' | 'to', value: string) =>
    onChange({ ...join, times: join.times.map((time, j) => (j === i ? { ...time, [part]: value } : time)) });
  return (
    <div className="flex flex-col gap-2">
      <Checkbox
        label={t('willJoin')}
        checked={join.willJoin}
        onChange={(event) => onChange({ ...join, willJoin: event.target.checked })}
      />
      {join.willJoin && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-meta font-semibold text-text">{t('times', { name, timeZone })}</legend>
          {join.times.map((time, i) => (
            // The rows are only added, never reordered, so the index is stable.
            // oxlint-disable-next-line react/no-array-index-key
            <div key={i} className="flex flex-wrap items-end gap-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${id}-${i}-date`}>{t('date', { n: i + 1 })}</Label>
                <Input
                  id={`${id}-${i}-date`}
                  type="date"
                  value={time.date}
                  onChange={(e) => setTime(i, 'date', e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${id}-${i}-from`}>{t('from', { n: i + 1 })}</Label>
                <Input
                  id={`${id}-${i}-from`}
                  type="time"
                  value={time.from}
                  onChange={(e) => setTime(i, 'from', e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${id}-${i}-to`}>{t('to', { n: i + 1 })}</Label>
                <Input
                  id={`${id}-${i}-to`}
                  type="time"
                  value={time.to}
                  onChange={(e) => setTime(i, 'to', e.target.value)}
                />
              </div>
            </div>
          ))}
          {join.times.length < JOIN_TIMES_MAX && (
            <Button
              type="button"
              className="self-start"
              onClick={() => onChange({ ...join, times: [...join.times, { date: '', from: '', to: '' }] })}
            >
              {t('addTime')}
            </Button>
          )}
        </fieldset>
      )}
    </div>
  );
}
