import type { Answer, ConfirmResult, ContextLine, PageContext, Preview, Skipped } from '@credalent/assistant';

// The Ask Credalent drawer (AIV-P2-029, AIV-P2-030): which page the recruiter is on, and the conversation's state.

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (value: string | null | undefined) => (value && ID.test(value) ? value : undefined);

const page = (name: PageContext['page'], ids: Omit<PageContext, 'page'> = {}): PageContext => ({
  page: name,
  ...Object.fromEntries(Object.entries(ids).filter(([, v]) => v !== undefined)),
});

/**
 * The page context the drawer sends for a recruiter path, from the path and the candidate page's `?job=`. Ids are only
 * passed on: the server checks each one against the member's workspace (403 otherwise).
 */
export function pageContextOf(pathname: string, jobParam: string | null): PageContext {
  const [, section, a, b, c] = pathname.split('/').filter(Boolean);
  switch (section) {
    case undefined:
      return page('desk');
    case 'inbox':
    case 'pool':
    case 'value':
    case 'settings':
      return page(section);
    case 'packs':
      return page('packs');
    case 'candidates':
      return a ? page('candidate', { candidateId: id(a), jobId: id(jobParam) }) : page('people');
    case 'interviews':
      return a ? page('interview', { interviewId: id(a) }) : page('interviews');
    case 'jobs': {
      if (!a) return page('jobs');
      if (a === 'new') return page('job_new');
      const jobId = id(a);
      if (b === 'packs' && c) return page('pack', { jobId, packId: id(c) });
      const tab: Record<string, PageContext['page']> = {
        candidates: 'candidates',
        rubric: 'rubric',
        evidence: 'evidence',
        requests: 'evidence',
        import: 'import',
        calibrate: 'calibrate',
        compare: 'compare',
        pack: 'packs',
      };
      return page((b ? tab[b] : undefined) ?? 'job', { jobId });
    }
    default:
      return page('desk');
  }
}

/** The context line's ICU values: every part present, so a missing one never breaks the message. */
export const contextValues = (line: ContextLine) => ({
  title: line.title ?? '',
  subtitle: line.subtitle ?? '',
  count: line.count ?? 0,
  number: line.number ?? 0,
});

/** A preview in the drawer and what became of it. */
export type PreviewState = {
  preview: Preview;
  outcome: null | 'applied' | 'cancelled' | 'expired' | 'stale';
};

/** One question and its answer as the drawer shows them. */
export type Turn = {
  id: number;
  question: string;
  /** `too_long`: over QUESTION_MAX, refused before it is sent. */
  answer: Answer | 'thinking' | 'too_long';
  previews: PreviewState[];
  skipped: Skipped[];
};

/** What a confirm comes back with: the module's result, or a preview that expired or is no longer there. */
export type ConfirmOutcome = ConfirmResult | { status: 'expired' } | { status: 'not_found' };

/** The turn after a confirm of `proposalId`: the preview's outcome, and any new preview a stale one came back with. */
export function afterConfirm(turn: Turn, proposalId: string, outcome: ConfirmOutcome): Turn {
  const mark = (state: PreviewState['outcome']) =>
    turn.previews.map((p) => (p.preview.proposalId === proposalId ? { ...p, outcome: state } : p));
  switch (outcome.status) {
    case 'applied':
      return { ...turn, previews: mark('applied') };
    case 'stale':
      return {
        ...turn,
        previews: [...mark('stale'), ...(outcome.preview ? [{ preview: outcome.preview, outcome: null }] : [])],
        skipped: outcome.skipped ? [...turn.skipped, outcome.skipped] : turn.skipped,
      };
    default:
      return { ...turn, previews: mark('expired') };
  }
}

/** What the drawer shows and does, from the controller (hooks/useAssistantController.ts). */
export type AssistantView = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  page: PageContext['page'];
  /** Null until the line's parts load, or when they cannot be read. */
  context: ContextLine | null;
  turns: Turn[];
  onAsk: (question: string) => void;
  /** Resolves when the change is applied or refused; rejects when it did not go through (the preview says so). */
  onConfirm: (turnId: number, proposalId: string) => Promise<void>;
  onCancel: (turnId: number, proposalId: string) => void;
};
