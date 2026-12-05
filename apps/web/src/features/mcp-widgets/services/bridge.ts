// The MCP Apps bridge (SEP-1865, stable 2026-01-26) from inside a widget's iframe: JSON-RPC 2.0 over postMessage to the
// host, ChatGPT or Claude, which both implement it. Shared by every Credalent widget (AIV-P1-238, AIV-P1-239). The
// widget holds no token and makes no request of its own: data arrives as tool results, and "call a tool" or "open a
// link" are asks the host carries out with its own connection and its own checks.

export type Theme = 'light' | 'dark';
/** A CallToolResult as the host relays it; its structured content is parsed by the widget's domain, never trusted. */
export type ToolResult = { structuredContent?: unknown; content?: unknown; isError?: boolean };

export type HostHandlers = {
  /** The host delivers the result of the tool the widget is linked to (and later ones it re-renders). */
  onToolResult: (result: ToolResult) => void;
  /** The host's theme, at start and when it changes. */
  onTheme: (theme: Theme) => void;
};

export type Host = {
  /** Asks the host to call one of the server's tools; the host applies its own visibility and consent rules. */
  callTool: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
  /** Asks the host to open a link outside the chat. */
  openLink: (url: string) => Promise<unknown>;
};

type Message = {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
  result?: unknown;
  error?: unknown;
};

const themeOf = (value: unknown): Theme | null => (value === 'light' || value === 'dark' ? value : null);
const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const send = (message: Record<string, unknown>) => window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*');

/** Connects to the host: `ui/initialize`, then `ui/notifications/initialized`, and keeps the host told of the size. */
export function connectToHost(handlers: HostHandlers): Host {
  let nextId = 1;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const request = (method: string, params: Record<string, unknown>) =>
    new Promise<unknown>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });

  window.addEventListener('message', (event: MessageEvent<Message>) => {
    // Only the embedding host speaks to the widget.
    if (event.source !== window.parent) return;
    const message = event.data;
    if (message?.jsonrpc !== '2.0') return;
    if (typeof message.id === 'number' && pending.has(message.id) && message.method === undefined) {
      const waiting = pending.get(message.id);
      pending.delete(message.id);
      if (message.error !== undefined) waiting?.reject(new Error('The host refused the request.'));
      else waiting?.resolve(message.result);
      return;
    }
    if (message.method === 'ui/notifications/tool-result') handlers.onToolResult(record(message.params));
    if (message.method === 'ui/notifications/host-context-changed') {
      const theme = themeOf(record(message.params)['theme']);
      if (theme) handlers.onTheme(theme);
    }
  });

  void request('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'credalent-widget', version: '1.0.0' },
    appCapabilities: {},
  }).then((result) => {
    const theme = themeOf(record(record(result)['hostContext'])['theme']);
    if (theme) handlers.onTheme(theme);
    send({ method: 'ui/notifications/initialized', params: {} });
    // The host sizes the inline frame to the widget's content.
    new ResizeObserver(() =>
      send({
        method: 'ui/notifications/size-changed',
        params: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
      }),
    ).observe(document.body);
  });

  return {
    callTool: async (name, args) => record(await request('tools/call', { name, arguments: args })),
    openLink: (url) => request('ui/open-link', { url }),
  };
}
