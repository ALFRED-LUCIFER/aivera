'use client';
// Deviation (AIV-P1-165 §15): copy follows the plain-words pass ("scoring guide", "evidence score", provenance in
// plain words, "N of 100"), not the artboard's terms.
// Deviation (AIV-P1-190): a competency with code anchors shows "What each level looks like in code" under its evidence;
// the Rubric artboard draws no level text, and the ticket asks for the anchors where the competency is read.

import { useTranslations } from '@credalent/i18n/react';
import { Button, Card, DataTable, Label, StatusBadge, StrengthMeter, Textarea } from '@credalent/ui';
import { useId, type ReactNode } from 'react';
import { STRENGTHS, weightsTotal, type RubricEditorView, type RubricView } from '../domain/rubric.ts';
import { cells, type Row } from './RubricCells.tsx';

export type RubricState =
  { status: 'loading' } | { status: 'error'; onRetry: () => void } | { status: 'ready'; rubric: RubricView };

type Props = {
  state: RubricState;
  /** Edit mode, for admins and recruiters only (AIV-P1-013); absent for everyone else. */
  editor?: RubricEditorView | undefined;
  /** Who approves the new version, for the "sent" message. */
  hiringOwner?: string | null;
  /**
   * Panels first in the side column: the hiring owner's approval panel (AIV-P1-014) and, for admins and recruiters,
   * Publish (AIV-P1-015); absent for everyone else.
   */
  aside?: ReactNode;
};

/**
 * The job's rubric (AIV-P1-012): agreed competencies, what success means, scoring definitions and approval history.
 * In edit mode (AIV-P1-013) weights, levels and types change locally, and competencies can be added or removed;
 * nothing changes until the recruiter saves the draft or sends it for approval.
 * Deviations from the Rubric artboard, each asked for by AIV-P1-165: every "Level N of 5" carries a one-line meaning;
 * the intro adds "Mandatory never rejects anyone automatically."; the scoring definitions sit under a "Show scoring
 * definitions" toggle; approving goes through the preview-confirm card with a reason (RubricDecision).
 */
export function Rubric({ state, editor, hiringOwner = null, aside }: Props) {
  const t = useTranslations('rubric');
  const ta = useTranslations('access');
  const successId = useId();
  const rubric = state.status === 'ready' ? state.rubric : null;
  const editing = editor?.editing ? editor : null;
  const shown = editing?.competencies ?? rubric?.shown?.competencies ?? [];
  const anchors = (!editing && rubric?.shown && rubric.codeAnchors[rubric.shown.version]) || {};
  const rows: Row[] = shown.map((c, index) => ({
    ...c,
    id: String(index),
    index,
    editor: editing,
    anchors: anchors[c.name] ?? null,
  }));
  const total = editing?.total ?? weightsTotal(rows);
  const columns = cells.map((column) => ({ ...column, header: t(`columns.${column.id}`) }));
  const message = editor && editor.status !== 'idle' && (
    <div
      role={editor.status === 'saved' || editor.status === 'sent' ? 'status' : 'alert'}
      className="mx-5 mb-5 rounded-control border border-border bg-surface-subtle px-3 py-2 text-body"
    >
      {editor.status === 'sent'
        ? hiringOwner
          ? t('edit.sent', { name: hiringOwner })
          : t('edit.sentNoOwner')
        : editor.status === 'saveFailed' || editor.status === 'saveForbidden'
          ? ta(editor.status)
          : t(`edit.${editor.status}`)}
    </div>
  );

  return (
    <div className="flex flex-wrap items-start gap-6">
      <section className="min-w-0 flex-[8_1_600px] rounded-card border border-border bg-surface shadow-1">
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-5 pb-3.5">
          <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-0.5">
            <h2 className="text-section">{t('competencies')}</h2>
            <p className="text-meta text-text-2">{t('intro')}</p>
            <p className="text-meta text-text-2">{t('mandatoryNote')}</p>
          </div>
          {editor && !editing && rubric?.edit && <Button onClick={editor.onStart}>{t('edit.start')}</Button>}
        </div>
        <DataTable
          caption={t('competencies')}
          columns={columns}
          rows={rows}
          getRowId={(c) => c.id}
          emptyMessage={t('noRubric')}
          loading={state.status === 'loading'}
          loadingLabel={t('loading')}
          {...(state.status === 'error' && {
            error: { message: t('error'), retryLabel: t('retry'), onRetry: state.onRetry },
          })}
        />
        {(rows.length > 0 || editing) && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-4">
            <StatusBadge
              status={total === 100 ? 'supported' : 'needsValidation'}
              label={total === 100 ? t('weightsTotal', { total }) : t('edit.weightsWrong', { total })}
            />
            {editing && (
              <div className="flex flex-wrap gap-2">
                <Button onClick={editing.onAdd}>{t('edit.add')}</Button>
                <Button variant="ghost" onClick={editing.onCancel}>
                  {t('edit.cancel')}
                </Button>
                <Button
                  variant={editing.onSend ? 'secondary' : 'primary'}
                  disabled={!editing.canSave}
                  onClick={editing.onSave}
                >
                  {t('edit.save')}
                </Button>
                {editing.onSend && (
                  <Button variant="primary" disabled={!editing.canSave} onClick={editing.onSend}>
                    {t('edit.send')}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
        {message}
      </section>
      {rubric && (
        <div className="flex min-w-0 flex-[4_1_320px] flex-col gap-6">
          {aside}
          <Card title={editing ? undefined : t('success')} level={2}>
            {editing ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor={successId} className="text-card">
                  {t('success')}
                </Label>
                <Textarea
                  id={successId}
                  value={editing.successStatement}
                  maxLength={2000}
                  onChange={(e) => editing.onSuccessStatement(e.target.value)}
                />
              </div>
            ) : (
              <p className="text-text-2">{rubric.shown?.successStatement || t('successEmpty')}</p>
            )}
          </Card>
          <Card title={t('scoring')} level={2}>
            {/* Collapsed until asked for (AIV-P1-165); the summary takes focus and opens with Enter or Space. */}
            <details>
              <summary className="min-h-10 cursor-pointer py-2 font-semibold pointer-coarse:min-h-11">
                {t('showScoring')}
              </summary>
              <dl className="mt-2 flex flex-col gap-3">
                {STRENGTHS.map((s) => (
                  <div key={s} className="flex flex-col gap-0.5">
                    <dt>
                      <StrengthMeter strength={s} label={t(`strength.${s}`)} />
                    </dt>
                    <dd className="text-meta text-text-2">{t(`strengthMeaning.${s}`)}</dd>
                  </div>
                ))}
              </dl>
            </details>
          </Card>
          <Card title={t('approval')} level={2}>
            <ol className="flex flex-col">
              {rubric.history.map((h) => (
                <li key={h.version} className="flex flex-col gap-1 border-border py-3 first:pt-0 not-first:border-t">
                  <span className="font-semibold">
                    {t('version', { version: h.version, status: t(`status.${h.status}`) })}
                  </span>
                  {(h.approved || h.note) && (
                    <span className="text-meta text-text-2">
                      {/* Two lines on screen, one sentence when read: "Version 2, approved · Head of Engineering · …". */}
                      <span className="sr-only">{t('separator')}</span>
                      {h.approved
                        ? h.approved.by
                          ? t('approvedBy', { name: h.approved.by, date: h.approved.at })
                          : t('approvedOn', { date: h.approved.at })
                        : h.note}
                    </span>
                  )}
                  {h.returnNote && (
                    <span className="text-meta text-text-2">{t('returnNote', { note: h.returnNote })}</span>
                  )}
                </li>
              ))}
            </ol>
            <p className="mt-3 text-meta text-text-2">{t('editNote')}</p>
          </Card>
        </div>
      )}
    </div>
  );
}
