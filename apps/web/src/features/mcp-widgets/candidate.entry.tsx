import type { Messages } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { createRoot } from 'react-dom/client';
import { CandidateCard } from './components/CandidateCard.tsx';
import { useCandidateController } from './hooks/useCandidateController.ts';

// The candidate card's entry (AIV-P1-239): build.ts bundles it into ui://credalent/candidate, run in the host's frame.

/** Injected by build.ts: only the catalogue keys the widgets show. */
declare const WIDGET_MESSAGES: Messages;

function Candidate() {
  const { view, requesting, reply, failed, requestEvidence, open } = useCandidateController();
  return (
    <CandidateCard
      view={view}
      requesting={requesting}
      reply={reply}
      failed={failed}
      onRequestEvidence={requestEvidence}
      onOpen={open}
    />
  );
}

createRoot(document.body.appendChild(document.createElement('div'))).render(
  <IntlProvider locale="en" timeZone="Asia/Dubai" messages={WIDGET_MESSAGES}>
    <Candidate />
  </IntlProvider>,
);
