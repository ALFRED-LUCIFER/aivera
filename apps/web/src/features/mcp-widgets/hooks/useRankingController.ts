import { useEffect, useRef, useState } from 'react';
import { firstPage, withNextPage, type RankingView } from '../domain/ranking.ts';
import { connectToHost, type Host, type Theme } from '../services/bridge.ts';

/**
 * The ranking widget (AIV-P1-238): the first page from the host's tool result, the host's theme, and "Show more", which
 * asks the host to call get_ranking with the cursor. Nothing here changes anything in Credalent.
 */
export function useRankingController() {
  const [view, setView] = useState<RankingView | null>(null);
  const [theme, setTheme] = useState<Theme>('light');
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  // The first row of the page "Show more" added: focus moves there, so a keyboard user carries on down the list.
  const [focusRank, setFocusRank] = useState<number | null>(null);
  const host = useRef<Host | null>(null);

  useEffect(() => {
    host.current ??= connectToHost({
      onToolResult: (result) => setView(firstPage(result.structuredContent)),
      onTheme: setTheme,
    });
  }, []);
  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  async function showMore() {
    if (!view?.nextCursor || !host.current) return;
    setLoading(true);
    setFailed(false);
    try {
      const result = await host.current.callTool('get_ranking', { jobId: view.jobId, cursor: view.nextCursor });
      if (result.isError) setFailed(true);
      else {
        setFocusRank((view.rows.at(-1)?.rank ?? 0) + 1);
        setView((shown) => shown && withNextPage(shown, result.structuredContent));
      }
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  return {
    view,
    loading,
    failed,
    focusRank,
    // Focus moves once: clearing it stops a later render (a theme change, another page) pulling focus back.
    onFocused: () => setFocusRank(null),
    showMore: () => void showMore(),
    // The host opens it; a host that refuses leaves the chat as it was.
    open: (url: string) => void host.current?.openLink(url).catch(() => undefined),
  };
}
