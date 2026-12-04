'use client';
// AIV-P1-227: the Settings artboard's Integrations section (docs/01-design/artboards/Settings.dc.html): the lead and a
// row in its pattern (title and line on the start side, the action on the end side, a rule above), for ChatGPT and
// Claude. "Turn on" and "Turn off" open the shared preview-confirm card with a required reason. Deviations:
// - the artboard has no "ChatGPT and Claude" row: its copy is the ticket's, until the canvas draws it (later artboard copy);
// - the artboard's other rows (applicant tracking system, calendar, email, team chat, single sign-on) are not built:
//   no ticket connects them yet, and a "Connect" button that does nothing would mislead;
// - it is its own page, Settings > Integrations (linked from Settings, as Branding and Members are), not a section
//   beside the others under a sections menu (AIV-P1-108). So "Integrations" is the page's h1 and the lead sits at the
//   top of the card, as on Branding;
// - the row shows its state ("On" or "Off", with an icon and the word) beside its button, which the artboard's
//   "Connect" rows do not need;
// - a recruiter sees the state read-only with a line saying only an admin changes it, and no button: only an admin
//   holds `workspace.settings`.

import { useTranslations } from '@credalent/i18n/react';
import { Button, Card, Chip, Label, PreviewConfirmCard, Textarea } from '@credalent/ui';
import { useId } from 'react';
import { CONNECTOR_REASON_MAX, PRIVACY_HREF, type ConnectorView } from '../domain/connector.ts';

const row = 'flex flex-wrap items-center gap-x-6 gap-y-2.5 border-t border-border py-4';
const note = 'text-meta text-text-2';

export function IntegrationsSection({
  view,
  canEdit,
  workspace,
}: {
  view: ConnectorView;
  canEdit: boolean;
  workspace: string;
}) {
  const t = useTranslations('integrations');
  const tc = useTranslations('integrations.connector');
  const reasonId = useId();
  const errorId = useId();
  const turn = view.enabled ? tc('turnOff') : tc('turnOn');
  return (
    <div className="max-w-3xl">
      <Card>
        <p className={`${note} pb-1.5`}>{t('intro')}</p>
        <div className={row}>
          <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-0.5">
            <h2 className="text-body font-semibold text-text">{tc('name')}</h2>
            <p className={note}>{tc('description')}</p>
            {!canEdit && <p className={note}>{tc('readOnly')}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Chip tone={view.enabled ? 'ok' : 'neutral'} icon={view.enabled ? <OnIcon /> : <OffIcon />}>
              {view.enabled ? tc('on') : tc('off')}
            </Chip>
            {canEdit && (
              <PreviewConfirmCard
                title={view.enabled ? tc('previewOff', { workspace }) : tc('previewOn', { workspace })}
                trigger={<Button size="compact">{turn}</Button>}
                open={view.open}
                onOpenChange={view.onOpenChange}
                closeLabel={tc('close')}
                consequence={view.enabled ? tc('consequenceOff', { workspace }) : tc('consequenceOn')}
                confirmLabel={turn}
                pendingLabel={view.enabled ? tc('pendingOff') : tc('pendingOn')}
                cancelLabel={tc('cancel')}
                footer={tc('footer')}
                errorMessage={tc('failed')}
                onConfirm={view.onConfirm}
                onCancel={() => {}}
              >
                <div className="flex flex-col gap-3">
                  {!view.enabled && (
                    <>
                      <p>{tc('leaves')}</p>
                      <p>{tc('never')}</p>
                      <p>{tc('who', { workspace })}</p>
                    </>
                  )}
                  <a href={PRIVACY_HREF} className="w-fit font-semibold text-text underline underline-offset-2">
                    {tc('privacy')}
                  </a>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={reasonId}>{tc('reason')}</Label>
                    <Textarea
                      id={reasonId}
                      required
                      rows={3}
                      maxLength={CONNECTOR_REASON_MAX}
                      aria-invalid={view.reasonError || undefined}
                      aria-describedby={view.reasonError ? errorId : undefined}
                      value={view.reason}
                      onChange={(event) => view.onReasonChange(event.target.value)}
                    />
                    {view.reasonError && (
                      <span id={errorId} role="alert" className="text-meta text-err-text">
                        {tc('reasonRequired')}
                      </span>
                    )}
                  </div>
                </div>
              </PreviewConfirmCard>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}

function OnIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-3.5 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
    >
      <path d="m3.5 8.5 3 3 6-7" />
    </svg>
  );
}

function OffIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-3.5 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
    >
      <circle cx="8" cy="8" r="5.75" />
      <path d="M5 8h6" />
    </svg>
  );
}
