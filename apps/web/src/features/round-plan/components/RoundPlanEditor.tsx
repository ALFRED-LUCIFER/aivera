'use client';

// The interview rounds of a job, or the workspace default (AIV-P2-096). Deviation: no artboard draws this editor; it is
// built from the Case file tokens and the shared form controls, as the settings form is. "Save rounds" is a secondary
// button: the job's Interviews tab already has its one primary action ("Go to ranking") when it is empty.
import { useTranslations } from '@credalent/i18n/react';
import { ROUND_FORMATS, ROUND_NAME_MAX, type RoundFormat } from '@credalent/interviews';
import { Button, Card, Checkbox, Input, Label, RadioGroup, Select } from '@credalent/ui';
import { testsOf, type RoundPlanView, type Tests } from '../domain/roundPlan.ts';

export function RoundPlanEditor({ view }: { view: RoundPlanView }) {
  const t = useTranslations('roundPlan');
  const choosable = view.competencies !== null && view.competencies.length > 0;
  const tests: Tests[] = view.jobId === null || !choosable ? ['gaps', 'none'] : ['gaps', 'chosen', 'none'];
  return (
    <Card>
      <section aria-labelledby="round-plan-title" className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="round-plan-title" className="font-display text-section text-text">
            {t('title')}
          </h2>
          <p className="max-w-[72ch] text-body text-text-2">
            {t(view.jobId === null ? 'introDefault' : `intro.${view.source}`)}
          </p>
        </div>
        <ol className="flex flex-col gap-3">
          {view.rounds.map((round, i) => {
            const label = t('roundNumber', { n: i + 1 });
            const shown = testsOf(round, choosable);
            return (
              // Rounds have no identity of their own: their place in the plan is what they are.
              <li key={i} className="flex flex-col gap-3 rounded-control border border-border p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold text-text">{label}</h3>
                  {view.canEdit && (
                    <span className="flex flex-wrap gap-2">
                      <Button
                        disabled={i === 0}
                        onClick={() => view.onMove(i, i - 1)}
                        aria-label={t('moveUp', { round: label })}
                      >
                        {t('up')}
                      </Button>
                      <Button
                        disabled={i === view.rounds.length - 1}
                        onClick={() => view.onMove(i, i + 1)}
                        aria-label={t('moveDown', { round: label })}
                      >
                        {t('down')}
                      </Button>
                      <Button
                        disabled={view.rounds.length === 1}
                        onClick={() => view.onRemove(i)}
                        aria-label={t('removeRound', { round: label })}
                      >
                        {t('remove')}
                      </Button>
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-4">
                  <div className="flex min-w-0 flex-[2_1_240px] flex-col gap-1.5">
                    <Label htmlFor={`round-${i}-name`}>{t('name')}</Label>
                    <Input
                      id={`round-${i}-name`}
                      value={round.name ?? ''}
                      maxLength={ROUND_NAME_MAX}
                      placeholder={label}
                      disabled={!view.canEdit}
                      onChange={(e) => view.onName(i, e.target.value)}
                    />
                  </div>
                  <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-1.5">
                    <Label htmlFor={`round-${i}-format`}>{t('format')}</Label>
                    <Select
                      id={`round-${i}-format`}
                      value={round.format}
                      disabled={!view.canEdit}
                      onChange={(e) => view.onFormat(i, e.target.value as RoundFormat)}
                    >
                      {ROUND_FORMATS.map((format) => (
                        <option key={format} value={format}>
                          {t(`formats.${format}`)}
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>
                <RadioGroup
                  legend={t('tests', { round: label })}
                  name={`round-${i}-tests`}
                  options={tests.map((value) => ({ value, label: t(`testsOptions.${value}`) }))}
                  value={shown}
                  disabled={!view.canEdit}
                  onValueChange={(value) => view.onTests(i, value as Tests)}
                />
                {shown === 'chosen' && (
                  <fieldset className="flex flex-col gap-2 ps-6">
                    <legend className="sr-only">{t('competencies', { round: label })}</legend>
                    {view.competencies?.map((c) => (
                      <Checkbox
                        key={c.id}
                        label={c.name}
                        checked={round.competencyIds?.includes(c.id) ?? false}
                        disabled={!view.canEdit}
                        onChange={(e) => view.onToggle(i, c.id, e.target.checked)}
                      />
                    ))}
                  </fieldset>
                )}
              </li>
            );
          })}
        </ol>
        {view.canEdit && (
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={!view.canAdd} onClick={view.onAdd}>
              {t('add')}
            </Button>
            <Button disabled={view.saving} onClick={view.onSave}>
              {t('save')}
            </Button>
            {/* Stays mounted so the change of its text is announced. */}
            <output className="text-meta text-text-2">
              {view.saving ? t('saving') : view.outcome ? t(`outcomes.${view.outcome}`) : ''}
            </output>
          </div>
        )}
        <p className="text-meta text-text-2">{t('changesNothing')}</p>
      </section>
    </Card>
  );
}
