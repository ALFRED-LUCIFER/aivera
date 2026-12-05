import { useTranslations } from '@credalent/i18n/react';
import { Button, EvidenceHighlight, ProvenanceTag, ScoreWithUncertainty, ValueBasis } from '@credalent/ui';
import type { RankingView } from '../domain/ranking.ts';

// The ranking widget for ChatGPT and Claude (AIV-P1-238): get_ranking's result condensed from the Candidates artboard
// (docs/01-design/artboards/Candidates.dc.html) for a chat-width frame. Deviations from the artboard:
// - a list, not a table: a chat frame is narrow, and each row reads top to bottom (rank, name, backed score, its top
//   cited reason, missing evidence, "Open in Credalent");
// - no "Meets the job's need", confidence, last review or next action columns, no selection and no bulk bar: the tool
//   returns none of them, and no action that changes anything lives in the widget (the tools with previews do that);
// - no page header, job switcher, filters or search: the chat names the job, and the tool pages the list;
// - the host's frame and fonts: the widget has no logo or app shell, and its type falls back to the system font, since
//   the frame loads nothing from outside (no network of its own).
// Lower-ranked candidates stay in view: no row is hidden or dimmed for its score (AGENTS.md 1.5).

export type RankingWidgetProps = {
  view: RankingView | null;
  loading: boolean;
  failed: boolean;
  /** The rank whose link takes focus: the first row "Show more" added. */
  focusRank: number | null;
  onShowMore: () => void;
  onOpen: (url: string) => void;
};

export function RankingWidget({ view, loading, failed, focusRank, onShowMore, onOpen }: RankingWidgetProps) {
  const t = useTranslations();
  if (!view) return null;
  const basisLabel = view.basis === 'observed' ? t('ranking.observed') : t('ranking.notYetAvailable');
  // The ranking will still change while CVs are being assessed (AIV-P1-246): the counts, with their basis.
  const progress = view.progress && (
    <p className="flex flex-wrap items-center gap-2 text-meta text-text-2">
      {t('mcp.ranking.stillAssessing', { count: view.progress.stillAssessing, total: view.progress.received })}
      <ValueBasis basis="observed" label={t('ranking.observed')} />
    </p>
  );
  if (view.rows.length === 0)
    return (
      <main className="flex flex-col gap-3 p-4 text-body text-text">
        {progress}
        <p className="flex flex-wrap items-center gap-2">
          {t('mcpWidgets.ranking.empty')}
          <ValueBasis basis={view.basis} label={basisLabel} />
        </p>
      </main>
    );
  return (
    <main className="flex flex-col gap-3 p-4 text-body text-text">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p aria-live="polite" className="text-meta text-text-2">
          {t('mcpWidgets.ranking.shown', { shown: view.rows.length, total: view.total })}
        </p>
        <ValueBasis basis={view.basis} label={basisLabel} />
      </div>
      {progress}
      <ol aria-label={t('mcpWidgets.ranking.label')} className="flex flex-col divide-y divide-border">
        {view.rows.map((row) => (
          <li key={row.candidateId} className="grid grid-cols-[2rem_1fr] gap-x-3 py-3">
            <span className="pt-0.5 text-meta font-semibold text-text-2 tabular-nums">{row.rank}</span>
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-x-3">
                <span className="font-semibold">{row.name}</span>
                <a
                  href={row.link}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={t('mcpWidgets.ranking.openFor', { name: row.name })}
                  ref={row.rank === focusRank ? (link) => link?.focus() : undefined}
                  onClick={(event) => {
                    event.preventDefault();
                    onOpen(row.link);
                  }}
                  className="inline-flex min-h-10 items-center rounded-xs text-meta font-medium underline underline-offset-3"
                >
                  {t('mcpWidgets.ranking.open')}
                </a>
              </div>
              <ScoreWithUncertainty
                compact
                backed={row.score.backed}
                upTo={row.score.upTo}
                backedLabel={(backed) => t('score.backed', { backed })}
                captionLabel={(backed, upTo) => t('score.backedUpToCompact', { backed, upTo })}
                upToLabel={(upTo) => t('score.upToCompact', { upTo })}
                scaleLabel={(score) => t('score.ofHundred', { score })}
                unavailableLabel={t('score.unavailable')}
              />
              {row.reason && (
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-text-2">
                  {row.reason.claim && <ProvenanceTag provenance="claim" label={t('evidence.provenance.claim')} />}
                  <span>{row.reason.text}</span>
                  {row.reason.citation && (
                    <span>
                      {t('mcpWidgets.ranking.cited')}{' '}
                      <CitedSource
                        text={[row.reason.citation.kind, row.reason.citation.label, row.reason.citation.date].join(
                          ' · ',
                        )}
                        markLabel={t('candidateProfile.markLabel')}
                      />
                    </span>
                  )}
                </p>
              )}
              {row.gaps.length > 0 && (
                <p className="text-meta text-text-2">
                  {t('mcpWidgets.ranking.missing', { competencies: row.gaps.join(', ') })}
                </p>
              )}
            </div>
          </li>
        ))}
      </ol>
      {view.nextCursor && (
        <Button className="self-start" disabled={loading} onClick={onShowMore}>
          {t('mcpWidgets.ranking.showMore')}
        </Button>
      )}
      {loading && <output className="text-meta text-text-2">{t('mcpWidgets.ranking.loadingMore')}</output>}
      {failed && (
        <p role="alert" className="text-meta text-err-text">
          {t('mcpWidgets.ranking.moreFailed')}
        </p>
      )}
      <p className="text-meta text-text-2">{t('mcpWidgets.ranking.orders')}</p>
    </main>
  );
}

/** The cited source, under the highlighter: it marks cited evidence and nothing else (DESIGN.md). */
function CitedSource({ text, markLabel }: { text: string; markLabel: string }) {
  return (
    <span>
      <EvidenceHighlight
        text={text}
        citations={[{ start: 0, end: text.length, sourceId: 'S1' }]}
        markLabel={markLabel}
      />
    </span>
  );
}
