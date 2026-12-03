// The Ask Credalent drawer on every recruiter page (AIV-P2-029) and its previews (AIV-P2-030), from the assistant
// panel every recruiter artboard draws (Candidates.dc.html and the others) and the Foundations preview card.
// Deviations from the artboards:
// - Answers appear whole, after "Thinking…", not word by word: each answer is checked against its citations before it
//   is shown (AGENTS.md 1.6), so no unchecked sentence is ever on screen.
// - The preview has no "Edit": a planned round's interviewer and questions are edited on the interview page once
//   confirmed, and a draft request on the candidate's profile; Cancel then asking again changes the proposal.
// - The drawer overlays the page below 1024 px and sits beside it above (the shared AssistantDrawer), where the artboard
//   draws it as a column of the page. The shared drawer (AIV-P0-024, its gallery baselines) also puts the "Context: …"
//   line at the top of the body rather than under the title, has no "Ask Credalent" placeholder (the label says it),
//   and keeps "Ask" secondary: the page beside it keeps its one primary button (DESIGN.md).
// - Suggestion buttons are semibold, as every Button is, where the artboard draws them medium.
// - Suggestions name no person and no pronoun, and ask only what the page's sources can answer: the artboards' "Why is
//   Sara ranked above Arjun?" and "Explain her ranking" would name people a pilot workspace does not have and assume
//   every candidate's gender (AGENTS.md 1.5).
import type { Preview, Skipped } from '@credalent/assistant';
import { useTranslations } from '@credalent/i18n/react';
import { AssistantDrawer, Button, PreviewBanner, SuccessBanner } from '@credalent/ui';
import { contextValues, type AssistantView, type Turn } from '../domain/assistant.ts';
import { Citation } from './Citation.tsx';

const sparkle = (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    className="size-4"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinejoin="round"
  >
    <path d="M12 3.5 13.9 9l5.6 2-5.6 2-1.9 5.5-1.9-5.5-5.6-2 5.6-2z" />
  </svg>
);

export function AssistantPanel({ view }: { view: AssistantView }) {
  const t = useTranslations('assistant');
  // Two or three per page, as each artboard draws them: read whole, since the count differs by page.
  const raw = t.raw as (key: string) => unknown; // typed for single messages; this one is the page's group
  const suggestions = Object.values(raw(`suggestions.${view.page}`) as Record<string, string>);
  return (
    <AssistantDrawer
      open={view.open}
      onOpenChange={view.onOpenChange}
      title={t('title')}
      context={view.context ? t(`context.${view.context.page}`, contextValues(view.context)) : t('contextLoading')}
      inputLabel={t('inputLabel')}
      askLabel={t('ask')}
      footer={t('footer')}
      closeLabel={t('close')}
      onAsk={view.onAsk}
      trigger={
        <Button>
          {sparkle}
          {t('open')}
        </Button>
      }
    >
      <div className="flex flex-col gap-2">
        <h3 className="text-meta font-semibold text-text-2">{t('suggested')}</h3>
        {suggestions.map((question) => (
          // A wrapping question cannot keep a Button's fixed height, so it is a plain button in the Button's ink.
          <button
            key={question}
            type="button"
            className="min-h-11 cursor-pointer rounded-control border border-border-strong bg-surface px-3.5 py-2.5 text-start text-body font-semibold text-text transition-colors duration-120 ease-case hover:bg-surface-subtle motion-reduce:transition-none"
            onClick={() => view.onAsk(question)}
          >
            {question}
          </button>
        ))}
      </div>
      <ol aria-live="polite" className="mt-6 flex flex-col gap-6">
        {view.turns.map((turn) => (
          <li key={turn.id} className="flex flex-col gap-3">
            <p className="rounded-control bg-surface-subtle p-3 text-body text-text">
              <span className="sr-only">{`${t('you')} `}</span>
              {turn.question}
            </p>
            <TurnAnswer turn={turn} view={view} />
          </li>
        ))}
      </ol>
    </AssistantDrawer>
  );
}

function TurnAnswer({ turn, view }: { turn: Turn; view: AssistantView }) {
  const t = useTranslations('assistant');
  const { answer } = turn;
  // Inside the list's live region, which announces it once.
  if (answer === 'thinking') return <p className="text-body text-text-2">{t('thinking')}</p>;
  if (answer === 'too_long') return <p className="text-body text-text">{t('tooLong')}</p>;
  if (answer.status !== 'answered')
    return (
      <p role={answer.status === 'unavailable' ? 'alert' : undefined} className="text-body text-text">
        {t(answer.status)}
      </p>
    );
  return (
    <div className="flex flex-col gap-3">
      {answer.refused && <p className="text-body font-medium text-text">{t(`refused.${answer.refused}`)}</p>}
      {answer.statements.map((s, i) => (
        <div key={i} className="text-body text-text">
          <p>
            {s.claim && <span className="me-2 text-meta font-semibold text-text-2">{t('claim')}</span>}
            {s.text}
          </p>
          <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-meta">
            <span className="sr-only">{`${t('sources')} `}</span>
            {s.citations.map((c) => (
              <Citation key={c.sourceId} citation={c} />
            ))}
          </p>
        </div>
      ))}
      {turn.skipped.map((s) => (
        <SkippedNote key={`${s.candidateName}:${s.reason}`} skipped={s} />
      ))}
      {turn.previews.map(({ preview, outcome }) => (
        <PreviewItem
          key={preview.proposalId}
          preview={preview}
          outcome={outcome}
          onConfirm={() => view.onConfirm(turn.id, preview.proposalId)}
          onCancel={() => view.onCancel(turn.id, preview.proposalId)}
        />
      ))}
    </div>
  );
}

function SkippedNote({ skipped }: { skipped: Skipped }) {
  const t = useTranslations('assistant.preview.skipped');
  return <p className="text-body text-text-2">{t(skipped.reason, { name: skipped.candidateName })}</p>;
}

function PreviewItem({
  preview,
  outcome,
  onConfirm,
  onCancel,
}: {
  preview: Preview;
  outcome: Turn['previews'][number]['outcome'];
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}) {
  const t = useTranslations('assistant.preview');
  const move = preview.type === 'move_stage';
  if (outcome === 'applied')
    return (
      <SuccessBanner>
        {move
          ? t('moved', { name: preview.candidateName, round: preview.toRound })
          : t('drafted', { name: preview.candidateName })}
      </SuccessBanner>
    );
  if (outcome) return <p className="text-body text-text-2">{t(outcome === 'stale' ? 'stale' : outcome)}</p>;
  return (
    <PreviewBanner
      title={
        move
          ? t('moveTitle', { name: preview.candidateName, round: preview.toRound })
          : t('requestTitle', { name: preview.candidateName })
      }
      consequence={move ? t('moveConsequence', { count: preview.questions }) : t('requestConsequence')}
      confirmLabel={move ? t('confirmMove') : t('confirmRequest')}
      pendingLabel={move ? t('moving') : t('saving')}
      cancelLabel={t('cancel')}
      footer={t('footer')}
      errorMessage={t('failed')}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      {move && (
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-control bg-surface-subtle p-3">
            <div className="text-meta text-text-2">{t('currentStage')}</div>
            <div className="font-semibold">{t('roundComplete', { round: preview.fromRound })}</div>
          </div>
          <div className="rounded-control p-3 ring-[1.5px] ring-action ring-inset">
            <div className="text-meta text-text-2">{t('proposedStage')}</div>
            <div className="font-semibold">{t('roundInterview', { round: preview.toRound })}</div>
          </div>
        </div>
      )}
    </PreviewBanner>
  );
}
