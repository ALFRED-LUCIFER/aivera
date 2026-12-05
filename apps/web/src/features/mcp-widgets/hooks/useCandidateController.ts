import { useEffect, useRef, useState } from 'react';
import { candidateView, requestReply, type CandidateView, type RequestReply } from '../domain/candidate.ts';
import { connectToHost, type Host, type Theme } from '../services/bridge.ts';

/**
 * The candidate card (AIV-P1-239): the evidence from the host's tool result, the host's theme, and "Request evidence",
 * which asks the host to call request_evidence without a confirmationId: its preview saves the draft and sends nothing.
 * The card never confirms and never hands the preview's confirmationId to the model: a request that contacts a
 * candidate is sent by a person's click in Credalent, which the preview links to (ADR-021 point 3c).
 * shortcut: whether a host adds a widget-called tool's result to the model's context is the host's behaviour, not the
 * widget's; checked in ChatGPT and Claude in AIV-P1-240 (#902).
 */
export function useCandidateController() {
  const [view, setView] = useState<CandidateView | null>(null);
  const [theme, setTheme] = useState<Theme>('light');
  const [requesting, setRequesting] = useState(false);
  const [reply, setReply] = useState<RequestReply | null>(null);
  const [failed, setFailed] = useState(false);
  const host = useRef<Host | null>(null);

  useEffect(() => {
    host.current ??= connectToHost({
      onToolResult: (result) => setView(candidateView(result.structuredContent)),
      onTheme: setTheme,
    });
  }, []);
  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  async function requestEvidence() {
    if (!view || !host.current || requesting) return;
    setRequesting(true);
    setFailed(false);
    setReply(null);
    try {
      const result = await host.current.callTool('request_evidence', {
        candidateId: view.candidateId,
        jobId: view.jobId,
      });
      const shown = requestReply(result);
      if (!shown) setFailed(true);
      setReply(shown);
    } catch {
      setFailed(true);
    } finally {
      setRequesting(false);
    }
  }

  return {
    view,
    requesting,
    reply,
    failed,
    requestEvidence: () => void requestEvidence(),
    // The host opens it; a host that refuses leaves the chat as it was.
    open: (url: string) => void host.current?.openLink(url).catch(() => undefined),
  };
}
