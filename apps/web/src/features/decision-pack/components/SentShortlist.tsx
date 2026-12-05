'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button, Input, Label, buttonClassName } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { useId } from 'react';
import { packHref } from '@/features/ranking/domain/pack.ts';
import type { SendPage, SendView, SentShortlist as Sent } from '../domain/send.ts';

// AIV-P1-268: board S.6's sent card: "Sent. We will tell you the moment Huda answers.", its four steps, and "Undo send"
// for 30 seconds, then "Revoke link" per link. Deviations: each step's bar is ink once reached and its word says the
// state too, so the bar is never the only signal; "Open decision pack" (record decisions and the hire) and "Send another
// shortlist" are added below it; with email off here, each link is shown once to copy.

export function SentShortlist({ page, sent, view }: { page: SendPage; sent: Sent; view: SendView }) {
  const t = useTranslations('decisionPack.send');
  const tShare = useTranslations('decisionPack.share');
  const linkId = useId();
  const steps = [
    [t('sentStep'), sent.today ? t('sentToday', { date: sent.sharedAt }) : t('sentAt', { date: sent.sharedAt }), true],
    [t('opened'), sent.openedAt ? t('sentAt', { date: sent.openedAt }) : t('notYet'), sent.openedAt !== null],
    [t('decided'), t('decidedOf', { decided: sent.decided, of: sent.of }), sent.decided > 0],
    [t('booked'), String(sent.interviews), sent.interviews > 0],
  ] as const;
  return (
    <section
      aria-labelledby="shortlist-sent"
      className="flex flex-col gap-4 rounded-card border-2 border-text bg-surface p-5.5 shadow-1"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="shortlist-sent" className="font-display text-section font-semibold text-text">
          {t('sent', { name: sent.client })}
        </h3>
        {view.undoOpen && (
          <Button size="compact" disabled={view.undoing} onClick={view.onUndo}>
            {view.undoing ? t('undoing') : t('undo')}
          </Button>
        )}
      </div>
      <ol aria-label={t('progress')} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {steps.map(([label, value, reached]) => (
          <li key={label} className="flex flex-col gap-1.5">
            <span aria-hidden="true" className={`h-1.5 rounded-full ${reached ? 'bg-text' : 'bg-surface-subtle'}`} />
            <span className="font-bold text-text">{label}</span>
            <span className="text-meta text-text-2">{value}</span>
          </li>
        ))}
      </ol>
      {view.undo === 'expired' && (
        <p role="alert" className="text-meta text-text">
          {t('undoExpired')}
        </p>
      )}
      {view.undo === 'failed' && (
        <p role="alert" className="text-meta text-err-text">
          {t('undoFailed')}
        </p>
      )}
      {!view.undoOpen && sent.links.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {sent.links.map((l) => (
            <li key={l.shareId}>
              <Button
                size="compact"
                disabled={view.revoking === l.shareId}
                aria-label={tShare('revokeFor', { client: l.client })}
                onClick={() => view.onRevoke(l.shareId)}
              >
                {tShare('revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {view.revokeFailed && (
        <p role="alert" className="text-meta text-err-text">
          {tShare('revokeFailed')}
        </p>
      )}
      {view.linked && (
        <div className="flex flex-col gap-3">
          <output className="block text-body text-text">{tShare('linked', { count: view.linked.length })}</output>
          {view.linked.map((link, i) => (
            <div key={link.url} className="flex flex-col gap-1.5">
              <Label htmlFor={`${linkId}-${i}`}>{tShare('copyFor', { client: link.client })}</Label>
              <Input id={`${linkId}-${i}`} readOnly value={link.url} onFocus={(event) => event.target.select()} />
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2.5">
        {/* packHref builds the path from opaque ids, which typed routes cannot check. */}
        <Link href={packHref(page.jobId, sent.packId) as Route} className={buttonClassName('secondary', 'compact')}>
          {t('openPack')}
        </Link>
        <Button size="compact" variant="ghost" onClick={view.onAnother}>
          {t('another')}
        </Button>
      </div>
    </section>
  );
}
