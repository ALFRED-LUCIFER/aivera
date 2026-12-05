import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { widgets } from '@/features/mcp-widgets';
import { HarnessClient } from './HarnessClient.tsx';

export const metadata: Metadata = { title: 'MCP Apps host harness' };

/**
 * An MCP Apps host for Playwright (AIV-P1-238): `?widget=ranking&theme=dark` loads that widget's ui:// resource in a
 * sandboxed frame, as ChatGPT and Claude do, and the test plays the host's messages through `window.mcpHost`.
 * Development only, like the gallery: a build never routes page.dev.tsx (next.config.ts); the guard is a second layer.
 */
// Typed routes leave out page.dev.tsx routes, so the props are spelt out.
export default async function McpWidgetHarness({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.NODE_ENV !== 'development') notFound();
  const { widget, theme } = await searchParams;
  const found = widgets.find((w) => w.name === widget);
  if (!found) notFound();
  return (
    <main aria-label={`${found.name} host`}>
      <h1 className="sr-only">{found.name}</h1>
      <HarnessClient name={found.name} html={found.html} theme={theme === 'dark' ? 'dark' : 'light'} />
    </main>
  );
}
