import { useTranslations } from '@credalent/i18n/react';
import { Button, ProvenanceTag, ScoreWithUncertainty, StatusBadge, StrengthMeter, ValueBasis } from '@credalent/ui';
import type { CandidateView, CardEvidence, RequestReply } from '../domain/candidate.ts';

// The candidate card for ChatGPT and Claude (AIV-P1-239): get_candidate_evidence's result condensed from the Candidate
// artboard (docs/01-design/artboards/Candidate.dc.html), its header and "Competency by competency", for a chat-width
// frame. Deviations from the artboard:
// - no "Against what the job needs" shapes chart, "Why she is ranked here", live-verification probes, interview
//   history or "Across your roles": the tool returns none of them; each competency's level line says the same in words;
// - no Compare or "Open decision pack" buttons, and no weight per competency: the tool returns no weights, and no
//   action that changes anything lives in the card;
// - no subtitle (job title and stage) and no "Fit for <job>" heading: the tool returns neither, and the chat names the
//   job; the name is the frame's heading at body size, not 28 px, in a chat-width frame; no breadcrumb or assistant
//   panel, since the chat is both;
// - the score caption has no "meets the job's need on N of M competencies · rank N of M": the tool returns no rank,
//   and each competency's level line states the need;
// - "Request evidence" is one button for the candidate, not one per gap: request_evidence asks for every open claim on
//   the job at once and takes no gap (settled in AIV-P1-235, PR #957);
// - its preview has no "Send request", "Cancel" or "See what Sara will see" and no "Not sent yet" chip (the tool
//   returns no candidate-side view): a request that contacts a candidate is
//   sent by a person's click in Credalent, which the preview links to, never from the chat (ADR-021 point 3c); the
//   card shows the preview's text as the tool words it;
// - each item shows its strength and provenance, then its reference; the tool's one-line item text, which repeats
//   them, is left out, and "Limit:" reads "What it does not show:", the tool's words;
// - no highlighter: citations are references (kind, label, date) with a deep link, never the excerpt (ADR-021 point
//   1b), and the highlighter marks a cited excerpt only, as in the ranking widget;
// - the host's frame and fonts, as the ranking widget's.

export type CandidateCardProps = {
  view: CandidateView | null;
  requesting: boolean;
  reply: RequestReply | null;
  failed: boolean;
  onRequestEvidence: () => void;
  onOpen: (url: string) => void;
};

export function CandidateCard({ view, requesting, reply, failed, onRequestEvidence, onOpen }: CandidateCardProps) {
  const t = useTranslations();
  if (!view) return null;
  const open = (url: string) => (event: { preventDefault: () => void }) => {
    event.preventDefault();
    onOpen(url);
  };
  const profileLink = (
    <a
      href={view.link}
      target="_blank"
      rel="noopener noreferrer"
      onClick={open(view.link)}
      className="inline-flex min-h-10 items-center rounded-xs text-meta font-medium underline underline-offset-3"
    >
      {t('mcpWidgets.candidate.open')}
    </a>
  );
  const basis = (
    <ValueBasis
      basis={view.basis}
      label={view.basis === 'observed' ? t('ranking.observed') : t('ranking.notYetAvailable')}
    />
  );
  return (
    <main className="flex flex-col gap-4 p-4 text-body text-text">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <h1 className="text-body font-semibold">{view.name}</h1>
          {profileLink}
        </div>
        {view.score ? (
          <div className="flex flex-wrap items-center gap-3">
            <ScoreWithUncertainty
              compact
              backed={view.score.backed}
              upTo={view.score.upTo}
              backedLabel={(backed) => t('score.backed', { backed })}
              captionLabel={(backed, upTo) => t('score.backedUpToCompact', { backed, upTo })}
              upToLabel={(upTo) => t('score.upToCompact', { upTo })}
              scaleLabel={(score) => t('score.ofHundred', { score })}
              unavailableLabel={t('score.unavailable')}
            />
            {basis}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <p>{view.state === 'awaiting_rubric' ? t('mcp.ranking.awaitingRubric') : t('mcp.evidence.reading')}</p>
            {basis}
          </div>
        )}
      </header>

      {view.competencies.length > 0 && (
        <section aria-labelledby="competencies" className="flex flex-col gap-2">
          <h2 id="competencies" className="text-meta font-semibold text-text-2">
            {t('mcpWidgets.candidate.competencies')}
          </h2>
          <ul className="flex flex-col divide-y divide-border">
            {view.competencies.map((competency) => (
              <li key={competency.name} className="flex flex-col gap-2 py-3">
                <div>
                  <h3 className="font-semibold">{competency.name}</h3>
                  <p className="text-meta text-text-2">{competency.text}</p>
                </div>
                {competency.evidence.map((evidence) => (
                  <Evidence key={evidence.citation.link} evidence={evidence} onOpen={open} />
                ))}
                {competency.limits.length > 0 && (
                  <p className="text-meta text-text-2">
                    {t('mcp.evidence.limits', { limits: competency.limits.join(' ') })}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {view.gaps.length > 0 && (
        <section aria-labelledby="gaps" className="flex flex-col gap-2">
          <h2 id="gaps" className="text-meta font-semibold text-text-2">
            {t('mcpWidgets.candidate.gaps')}
          </h2>
          <ul className="flex flex-col gap-1.5">
            {view.gaps.map((gap) => (
              <li key={gap.competency} className="flex flex-wrap items-center gap-2">
                <StatusBadge status="needsValidation" label={t('mcpWidgets.candidate.gap')} />
                <span>{gap.competency}</span>
              </li>
            ))}
          </ul>
          <p className="text-meta text-text-2">{t('mcp.ranking.thin')}</p>
          {/* Not disabled while it runs: a disabled button drops a keyboard user's focus (see PreviewConfirm). */}
          <Button className="self-start" aria-busy={requesting} onClick={onRequestEvidence}>
            {t('mcp.evidence.request')}
          </Button>
          {/* Always mounted, so screen readers announce what appears in it. */}
          <div aria-live="polite" className="flex flex-col gap-2">
            {requesting && <p className="text-meta text-text-2">{t('mcpWidgets.candidate.requesting')}</p>}
            {reply && (
              <div className="flex flex-col gap-1 rounded-card border border-border p-3">
                {reply.preview && <p className="font-semibold">{t('mcpWidgets.candidate.preview')}</p>}
                <p className="text-meta whitespace-pre-line">{reply.text}</p>
                {reply.preview && reply.link && (
                  <p className="text-meta text-text-2">
                    {t('mcpWidgets.candidate.sendInCredalent')}{' '}
                    <a
                      href={reply.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={open(reply.link)}
                      className="inline-flex min-h-10 items-center rounded-xs font-medium text-text underline underline-offset-3"
                    >
                      {t('mcpWidgets.candidate.openRequest')}
                    </a>
                  </p>
                )}
              </div>
            )}
          </div>
          {failed && (
            <p role="alert" className="text-meta text-err-text">
              {t('mcpWidgets.candidate.requestFailed')}
            </p>
          )}
        </section>
      )}
    </main>
  );
}

/** One cited item: strength and provenance in neutral ink, then its reference as a deep link. */
function Evidence({
  evidence,
  onOpen,
}: {
  evidence: CardEvidence;
  onOpen: (url: string) => (event: { preventDefault: () => void }) => void;
}) {
  const t = useTranslations();
  const { citation } = evidence;
  const reference = [citation.kind, citation.label, citation.date].join(' · ');
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <StrengthMeter
          strength={evidence.strengthKind}
          label={evidence.strength}
          countsAsZeroLabel={t('mcpWidgets.candidate.countsZero')}
        />
        <ProvenanceTag provenance={evidence.provenanceKind} label={evidence.provenance} />
      </div>
      <a
        href={citation.link}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={t('mcpWidgets.candidate.openSource', { source: reference })}
        onClick={onOpen(citation.link)}
        className="inline-flex min-h-10 items-center self-start rounded-xs text-meta underline underline-offset-3"
      >
        {reference}
      </a>
    </div>
  );
}
