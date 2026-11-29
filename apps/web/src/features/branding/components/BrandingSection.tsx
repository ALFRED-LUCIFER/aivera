'use client';
// AIV-P2-077: the Settings artboard's Branding section (docs/01-design/artboards/Settings.dc.html): the title and lead,
// rows for the workspace name, the logo with "Replace", the accent colour, the preview of what a candidate sees, and
// "Save branding". Deviations:
// - "Candidate page address" and "Custom domain" are not built: ADR-016 point 6 defers them to the owner (AIV-P5-021);
// - it is its own page, Settings > Branding (linked from Settings, as Members and Clients are), not a section beside the
//   others under a sections menu: the sections layout is AIV-P1-108. So "Branding" is the page's h1 and the lead sits
//   at the top of the card;
// - the accents are a radio group drawn as segments (SegmentedControl) where the artboard draws pressed buttons: the
//   ticket asks for labelled radios; each keeps its swatch and its name;
// - the logo's hint ("Square, at least 256 px. PNG or SVG.") sits beside its button, as the shared FilePicker draws it,
//   not under the row's title; the upload's progress, status and refusal lines are the FilePicker's;
// - the preview card follows the theme's surface and text tokens where the artboard paints it white in both themes;
// - a recruiter, hiring owner or interviewer sees the values read-only with a line saying only an admin changes them,
//   and no "Replace" or "Save branding" (the ticket).

import { useTranslations } from '@credalent/i18n/react';
import { BrandTile, Button, Card, FilePicker, Input, Label, SegmentedControl, SuccessBanner } from '@credalent/ui';
import { initials } from '@/features/shell/domain/shell.ts';
import { ACCENTS, type Accent, type BrandingSectionView } from '../domain/branding.ts';

const row = 'flex flex-wrap items-center gap-x-6 gap-y-2.5 border-t border-border py-4';
const titleCol = 'flex min-w-0 flex-[1_1_280px] flex-col gap-0.5';
const note = 'text-meta text-text-2';
const SWATCH: Record<Accent, string> = {
  teal: 'bg-accent-teal',
  ink: 'bg-accent-ink',
  mulberry: 'bg-accent-mulberry',
  amber: 'bg-accent-amber',
};

export function BrandingSection({ view, canEdit }: { view: BrandingSectionView; canEdit: boolean }) {
  const t = useTranslations('branding');
  const tFiles = useTranslations('files');
  const { upload } = view;
  const busy = upload.phase === 'uploading' || upload.phase === 'checking';
  const tile = (
    <BrandTile
      label={t('logo.alt', { name: view.name })}
      initials={initials(view.name)}
      logoSrc={view.logoSrc}
      accent={view.accent}
    />
  );
  return (
    <div className="max-w-3xl">
      <Card>
        <form
          noValidate
          className="flex flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (canEdit && !busy) void view.onSave();
          }}
        >
          <p className={`${note} pb-1.5`}>{t('intro')}</p>
          {!canEdit && <p className="mb-3 rounded-card bg-surface-subtle p-3 text-body">{t('readOnly')}</p>}

          <div className={row}>
            <div className={titleCol}>
              <Label htmlFor="branding-name">{t('name.label')}</Label>
              <p id="branding-name-help" className={note}>
                {t('name.help')}
              </p>
            </div>
            <div className="flex flex-col gap-1">
              <Input
                id="branding-name"
                className="min-w-60"
                autoComplete="organization"
                value={view.name}
                readOnly={!canEdit}
                aria-invalid={view.nameMissing || undefined}
                aria-describedby={view.nameMissing ? 'branding-name-help branding-name-error' : 'branding-name-help'}
                onChange={(event) => view.onName(event.target.value)}
              />
              {view.nameMissing && (
                <p id="branding-name-error" role="alert" className="text-meta font-semibold text-err-text">
                  {t('name.required')}
                </p>
              )}
            </div>
          </div>

          <div className={row}>
            <div className={titleCol}>
              <span className="font-semibold text-text">{t('logo.label')}</span>
              {!canEdit && <p className={note}>{t('logo.help')}</p>}
            </div>
            <div className="flex items-start gap-3">
              {tile}
              {canEdit && (
                <FilePicker
                  label={view.logoSrc ? t('logo.replace') : t('logo.upload')}
                  hint={t('logo.help')}
                  accept={view.accept}
                  disabled={busy}
                  onSelect={(files) => files[0] && view.onLogo(files[0])}
                  progress={upload.phase === 'uploading' ? upload.percent : null}
                  status={
                    upload.phase === 'uploading'
                      ? tFiles('uploading', { percent: upload.percent })
                      : upload.phase === 'checking'
                        ? tFiles('stillChecking')
                        : null
                  }
                  error={
                    view.logoError
                      ? t(`logo.${view.logoError}`)
                      : upload.phase === 'error'
                        ? tFiles(upload.message)
                        : null
                  }
                />
              )}
            </div>
          </div>

          <div className={row}>
            <p id="branding-accent-help" className={`${note} flex-[1_1_280px]`}>
              {t('accent.help')}
            </p>
            <SegmentedControl
              legend={t('accent.label')}
              aria-describedby="branding-accent-help"
              value={view.accent}
              disabled={!canEdit}
              onValueChange={(value) => view.onAccent(value as Accent)}
              options={ACCENTS.map((accent) => ({
                value: accent,
                label: (
                  <span className="inline-flex items-center gap-2">
                    <span aria-hidden="true" className={`size-4 rounded-xs ${SWATCH[accent]}`} />
                    {t(`accents.${accent}`)}
                  </span>
                ),
              }))}
            />
          </div>

          <div className="flex flex-col gap-2.5 border-t border-border pt-4">
            <span className="text-meta font-semibold text-text-2">{t('preview.label')}</span>
            <div className="max-w-140 overflow-hidden rounded-card border border-border bg-surface">
              <div className="flex items-center gap-3 border-b border-border px-4.5 py-3.5">
                {tile}
                <span className="text-card font-bold text-text">{view.name}</span>
                <span className="ms-auto text-meta text-text-2">{t('preview.poweredBy')}</span>
              </div>
              <div className="flex flex-col gap-2 p-4.5">
                <span className="text-section font-bold text-text">{t('preview.job')}</span>
                <span className="text-body text-text-2">{t('preview.where')}</span>
                <span
                  className={`self-start rounded-control px-4 py-2.5 text-body font-semibold text-on-accent ${SWATCH[view.accent]}`}
                >
                  {t('preview.apply')}
                </span>
              </div>
            </div>
          </div>

          {canEdit && (
            <div className="flex flex-col gap-3 pt-4">
              <SuccessBanner>{view.status === 'saved' && t('saved')}</SuccessBanner>
              {view.status === 'failed' && (
                <p role="alert" className="text-body font-semibold text-err-text">
                  {t('failed')}
                </p>
              )}
              <div>
                <Button type="submit" variant="primary" disabled={busy || view.status === 'saving'}>
                  {view.status === 'saving' ? t('saving') : t('save')}
                </Button>
              </div>
            </div>
          )}
        </form>
      </Card>
    </div>
  );
}
