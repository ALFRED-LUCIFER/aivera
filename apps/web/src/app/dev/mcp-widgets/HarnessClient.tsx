'use client';

import { useEffect, useRef } from 'react';

type Message = { jsonrpc: '2.0'; id?: number; method?: string; params?: unknown; result?: unknown };

/** What a Playwright test drives: the host's side of the MCP Apps bridge. */
export type McpHost = {
  /** Every message the widget sent, in order. */
  messages: Message[];
  /** `ui/notifications/tool-result`: the tool's CallToolResult, as the host relays it. */
  toolResult: (result: unknown) => void;
  /** `ui/notifications/host-context-changed` with the new theme. */
  setTheme: (theme: 'light' | 'dark') => void;
  /** Answers a widget's request (tools/call, ui/open-link) with this result. */
  answer: (id: number, result: unknown) => void;
};

declare global {
  interface Window {
    mcpHost?: McpHost;
  }
}

/**
 * The host side, as the MCP Apps specification (SEP-1865, 2026-01-26) has hosts behave: the frame is sandboxed, the host
 * answers `ui/initialize` with its theme, sends nothing before `ui/notifications/initialized`, sizes the frame to the
 * widget's `size-changed`, and leaves `tools/call` and `ui/open-link` for the test to answer.
 */
export function HarnessClient({ name, html, theme }: { name: string; html: string; theme: 'light' | 'dark' }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const messages: Message[] = [];
    const post = (message: Omit<Message, 'jsonrpc'>) =>
      frame.current?.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*');
    const onMessage = (event: MessageEvent<Message>) => {
      if (event.source !== frame.current?.contentWindow || event.data?.jsonrpc !== '2.0') return;
      const message = event.data;
      messages.push(message);
      if (message.method === 'ui/initialize' && message.id !== undefined)
        post({
          id: message.id,
          result: {
            protocolVersion: '2026-01-26',
            hostInfo: { name: 'credalent-harness', version: '1.0.0' },
            hostCapabilities: { serverTools: {}, openLinks: {} },
            hostContext: { theme, displayMode: 'inline' },
          },
        });
      const size = message.params as { height?: number } | undefined;
      if (message.method === 'ui/notifications/size-changed' && frame.current && size?.height)
        frame.current.style.height = `${size.height}px`;
    };
    window.addEventListener('message', onMessage);
    // Loaded only now, as a host does: a frame rendered with the page would speak before anyone listens.
    if (frame.current) frame.current.srcdoc = html;
    window.mcpHost = {
      messages,
      toolResult: (result) => post({ method: 'ui/notifications/tool-result', params: result }),
      setTheme: (next) => post({ method: 'ui/notifications/host-context-changed', params: { theme: next } }),
      answer: (id, result) => post({ id, result }),
    };
    return () => window.removeEventListener('message', onMessage);
  }, [html, theme]);
  return (
    <iframe
      ref={frame}
      title={name}
      // As MCP Apps hosts sandbox a widget (SEP-1865), on their own origin: here same-origin lets the test read the
      // frame's storage. A development-only page, never built.
      // oxlint-disable-next-line react/iframe-missing-sandbox -- the hosts' own sandbox, explained above
      sandbox="allow-scripts allow-same-origin"
      className="block h-96 w-full max-w-2xl border border-border"
    />
  );
}
