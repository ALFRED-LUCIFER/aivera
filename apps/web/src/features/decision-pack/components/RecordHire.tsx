'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button, Card, Label, PreviewBanner, Textarea } from '@credalent/ui';
import { useId } from 'react';
import { NOTE_MAX, type HireView, type PackPage } from '../domain/pack.ts';

// AIV-P2-032: "Record the hire", under "Record the decision" once the pack is decided. The Pack artboard
// (docs/01-design/artboards/Pack.dc.html) does not draw it; it follows "Record the decision": the shared Card, one
// "Record hire" (secondary) per member advanced on the pack, then the shared preview-confirm banner with a required
// reason written to the audit trail (AGENTS.md 1.5: who, when and why). A recruiter or an admin records (AIV-P1-217);
// anyone else reads who recorded each hire. Nothing contacts a candidate.

const focusOnMount = (element: HTMLElement | null) => element?.focus();

export function HireSection({
  pack,
  hire,
  names,
}: {
  pack: PackPage;
  /** The recorder's controls; without them the hires are read-only. */
  hire: HireView | undefined;
  names: ReadonlyMap<string, string>;
}) {
  const t = useTranslations('decisionPack.hire');
  const reasonId = useId();
  const errorId = useId();
  const advanced = pack.members.filter((m) => m.decision === 'advance');
  const recorded = new Map(pack.hires.map((h) => [h.candidateId, h] as const));
  const owner = pack.mayDecide && hire;
  return (
    <section aria-labelledby="hire-title">
      <Card>
        <div className="flex flex-col gap-3">
          <h3 id="hire-title" className="text-section text-text">
            {t('title')}
          </h3>
          {advanced.length === 0 ? (
            <p className="text-body text-text-2">{t('none')}</p>
          ) : (
            <>
              <p className="max-w-[72ch] text-body text-text-2">{owner ? t('lead') : t('onlyOwner')}</p>
              <ul className="flex flex-col divide-y divide-border">
                {advanced.map((m) => {
                  const name = names.get(m.candidateId) ?? '';
                  const done = recorded.get(m.candidateId);
                  return (
                    <li key={m.candidateId} className="flex flex-col gap-2 py-3">
                      {done ? (
                        <p className="text-body text-text">
                          {done.by
                            ? t('hired', { name, by: done.by, date: done.at })
                            : t('hiredUnknown', { name, date: done.at })}
                        </p>
                      ) : owner && hire.choosing === m.candidateId ? (
                        <PreviewBanner
                          title={t('preview.title', { name })}
                          consequence={t('preview.consequence')}
                          confirmLabel={t('preview.confirm')}
                          pendingLabel={t('preview.pending')}
                          cancelLabel={t('preview.cancel')}
                          footer={t('preview.footer')}
                          errorMessage={t(hire.error === 'recorded' ? 'preview.recorded' : 'preview.failed')}
                          onConfirm={hire.onConfirm}
                          onCancel={hire.onCancel}
                        >
                          <div className="flex flex-col gap-1.5">
                            <Label htmlFor={reasonId}>{t('preview.reason')}</Label>
                            <Textarea
                              ref={focusOnMount}
                              id={reasonId}
                              required
                              rows={2}
                              maxLength={NOTE_MAX}
                              aria-invalid={hire.reasonError || undefined}
                              aria-describedby={hire.reasonError ? errorId : undefined}
                              value={hire.reason}
                              onChange={(event) => hire.onReasonChange(event.target.value)}
                              onBlur={hire.onReasonBlur}
                            />
                            {hire.reasonError && (
                              <span id={errorId} role="alert" className="text-meta text-err-text">
                                {t('preview.reasonRequired')}
                              </span>
                            )}
                          </div>
                        </PreviewBanner>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <span className="font-semibold">{name}</span>
                          {owner && (
                            <Button
                              size="compact"
                              aria-label={t('openLabel', { name })}
                              onClick={() => hire.onOpen(m.candidateId)}
                            >
                              {t('open')}
                            </Button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      </Card>
    </section>
  );
}
