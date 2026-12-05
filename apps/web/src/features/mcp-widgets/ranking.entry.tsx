import type { Messages } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { createRoot } from 'react-dom/client';
import { RankingWidget } from './components/RankingWidget.tsx';
import { useRankingController } from './hooks/useRankingController.ts';

// The ranking widget's entry (AIV-P1-238): build.ts bundles it into ui://credalent/ranking, run inside the host's frame.

/** Injected by build.ts: only the catalogue keys the widget shows. */
declare const WIDGET_MESSAGES: Messages;

function Ranking() {
  const { view, loading, failed, focusRank, onFocused, showMore, open } = useRankingController();
  return (
    <RankingWidget
      view={view}
      loading={loading}
      failed={failed}
      focusRank={focusRank}
      onFocused={onFocused}
      onShowMore={showMore}
      onOpen={open}
    />
  );
}

createRoot(document.body.appendChild(document.createElement('div'))).render(
  // The workspace default (@credalent/i18n defaultTimeZone), written out: importing it would bundle the whole catalogue.
  // The widget formats no dates of its own; the tool sends them formatted.
  <IntlProvider locale="en" timeZone="Asia/Dubai" messages={WIDGET_MESSAGES}>
    <Ranking />
  </IntlProvider>,
);
