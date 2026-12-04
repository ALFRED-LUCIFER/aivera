import { QUESTION_MAX, type ContextLine } from '@credalent/assistant';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { afterConfirm, pageContextOf, type AssistantView, type Turn } from '../domain/assistant.ts';
import * as actions from '../services/assistant.ts';
import { jobParam } from '../services/location.ts';

type Services = Pick<typeof actions, 'askAssistant' | 'confirmAssistantAction' | 'describeAssistantContext'>;

/**
 * The drawer on every recruiter page (AIV-P2-029): the page's context (read when it opens), the questions asked and
 * their answers, and each preview's confirm or cancel (AIV-P2-030). A cancel only closes the preview: nothing was
 * written for it to undo.
 */
export function useAssistantController(services: Services = actions): AssistantView {
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // Keyed on the path, so another page's line is never shown. shortcut: the candidate page's ?job= is not in the key;
  // add it if a recruiter moves between one candidate's jobs with the drawer open.
  const [context, setContext] = useState<{ path: string; line: ContextLine | null } | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const next = useRef(0);
  const current = () => pageContextOf(pathname, jobParam());
  const update = (turnId: number, change: (turn: Turn) => Turn) =>
    setTurns((all) => all.map((t) => (t.id === turnId ? change(t) : t)));

  // The line is read when the drawer opens, and again when the recruiter moves to another page with it open.
  const loaded = context?.path;
  useEffect(() => {
    if (!open || loaded === pathname) return;
    let live = true;
    services
      .describeAssistantContext(pageContextOf(pathname, jobParam()))
      .catch(() => null)
      .then((line) => live && setContext({ path: pathname, line }));
    return () => {
      live = false;
    };
  }, [open, pathname, loaded, services]);

  return {
    open,
    onOpenChange: setOpen,
    page: pageContextOf(pathname, null).page,
    context: context?.path === pathname ? context.line : null,
    turns,
    onAsk(question) {
      const id = ++next.current;
      const tooLong = question.length > QUESTION_MAX;
      setTurns((all) => [
        ...all,
        { id, question, answer: tooLong ? 'too_long' : 'thinking', previews: [], skipped: [] },
      ]);
      if (tooLong) return;
      services
        .askAssistant({ context: current(), question })
        .catch(() => ({ status: 'unavailable' }) as const)
        .then((answer) =>
          update(id, (t) => ({
            ...t,
            answer,
            previews:
              answer.status === 'answered' ? answer.previews.map((preview) => ({ preview, outcome: null })) : [],
            skipped: answer.status === 'answered' ? answer.skipped : [],
          })),
        );
    },
    async onConfirm(turnId, proposalId) {
      const outcome = await services.confirmAssistantAction(proposalId);
      update(turnId, (t) => afterConfirm(t, proposalId, outcome));
      // The page behind the drawer shows the change (a planned round, a saved draft).
      if (outcome.status === 'applied') router.refresh();
    },
    onCancel(turnId, proposalId) {
      update(turnId, (t) => ({
        ...t,
        previews: t.previews.map((p) => (p.preview.proposalId === proposalId ? { ...p, outcome: 'cancelled' } : p)),
      }));
    },
  };
}
