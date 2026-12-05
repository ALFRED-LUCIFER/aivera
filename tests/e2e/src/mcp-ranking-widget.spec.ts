import type { Frame, FrameLocator, Page } from '@playwright/test';
import { expectAccessible, themes } from './gallery.ts';
import { expect, test } from './csp.ts';

// AIV-P1-238: the ranking widget (ui://credalent/ranking) in the MCP Apps host harness (/dev/mcp-widgets), which loads
// the resource in a sandboxed frame and plays the host's messages as ChatGPT and Claude send them. The tool's own result
// and its link to the resource are proven in mcp-journey.spec.ts; the view model in its unit test. Synthetic cast only.

declare global {
  interface Window {
    // The harness's host side (apps/web/src/app/dev/mcp-widgets/HarnessClient.tsx).
    mcpHost?: {
      messages: { id?: number; method?: string; params?: unknown }[];
      toolResult: (result: unknown) => void;
      setTheme: (theme: 'light' | 'dark') => void;
      answer: (id: number, result: unknown) => void;
    };
  }
}

const JOB = '0d3c1b52-7a4e-4f61-9b2a-5c8e7d6f1a20';
const ORIGIN = 'https://app.credalent.example';
const CAST = [
  'Sara Al Qahtani',
  'Arjun Menon',
  'Huda Al Mansoori',
  'Tarek Mansour',
  'Rana Malik',
  'Daniel Novak',
  'Priya Nair',
  'Omar Al Suwaidi',
  'Maria Santos',
];
const id = (rank: number) => `00000000-0000-4000-8000-${String(rank).padStart(12, '0')}`;
const nameOf = (rank: number) => CAST[rank - 1] ?? `Candidate ${rank}`;

/** One ranked candidate as get_ranking returns it: lower ranks have lower backed scores, down to 0. */
const candidate = (rank: number) => {
  const backed = Math.max(0, 80 - rank * 4);
  return {
    candidateId: id(rank),
    name: nameOf(rank),
    rank,
    score: {
      backed,
      upTo: backed + 12,
      basis: 'observed',
      text: `${backed} of 100 backed by evidence · up to ${backed + 12} if claims hold`,
    },
    reason:
      rank % 2 === 1
        ? {
            text: 'Backed: LLM systems in production at level 4',
            claim: false,
            citation: { kind: 'Repository', label: 'rag-service', date: '2026-11-12', link: `${ORIGIN}/x#e` },
          }
        : // A claim's reason still cites its item, as get_ranking sends it (explain.ts gives a claim lead an item).
          {
            text: 'No work inspected yet. Largest claim: Retrieval and evaluation, claimed at 4 of 5. A claim counts 0.',
            claim: true,
            citation: { kind: 'CV', label: 'CV', date: '2026-11-10', link: `${ORIGIN}/x#c` },
          },
    gaps: rank > 20 ? ['Retrieval and evaluation'] : [],
    link: `${ORIGIN}/app/candidates/${id(rank)}?job=${JOB}`,
  };
};
/** get_ranking's CallToolResult for "Senior AI Engineer": 25 assessed, 20 a page. */
const page1 = {
  content: [{ type: 'text', text: 'ranking' }],
  structuredContent: {
    jobId: JOB,
    basis: 'observed',
    total: 25,
    candidates: Array.from({ length: 20 }, (_, i) => candidate(i + 1)),
    nextCursor: '20',
    summary: 'ranking',
  },
};
const page2 = {
  content: [{ type: 'text', text: 'ranking' }],
  structuredContent: {
    jobId: JOB,
    basis: 'observed',
    total: 25,
    candidates: Array.from({ length: 5 }, (_, i) => candidate(i + 21)),
    summary: 'ranking',
  },
};

/** Opens the harness with the host theme and waits until the widget said it is initialized. */
async function openWidget(page: Page, theme: 'light' | 'dark') {
  await page.goto(`/dev/mcp-widgets?widget=ranking&theme=${theme}`);
  await expect
    .poll(() => page.evaluate(() => window.mcpHost?.messages.some((m) => m.method === 'ui/notifications/initialized')))
    .toBe(true);
  return page.frameLocator('iframe');
}
const deliver = (page: Page, result: unknown) => page.evaluate((r) => window.mcpHost?.toolResult(r), result);
const sent = (page: Page, method: string) =>
  page.evaluate((m) => window.mcpHost?.messages.filter((message) => message.method === m) ?? [], method);
/** Waits for the widget's get_ranking call, then answers it with the next page, as the host would. */
async function answerShowMore(page: Page) {
  await expect.poll(async () => (await sent(page, 'tools/call')).length).toBe(1);
  const [call] = await sent(page, 'tools/call');
  await page.evaluate(([callId, result]) => window.mcpHost?.answer(callId, result), [call?.id ?? 0, page2] as const);
}
const rows = (widget: FrameLocator) => widget.getByRole('list', { name: 'Ranked candidates' }).getByRole('listitem');
const widgetFrame = (page: Page): Frame => {
  const frame = page.frames().find((f) => f !== page.mainFrame());
  if (!frame) throw new Error('No widget frame.');
  return frame;
};

test('Scenario: The widget shows the ranking with scores, bases and sources', async ({ page }) => {
  const widget = await openWidget(page, 'light');
  await deliver(page, page1);
  await expect(rows(widget)).toHaveCount(20);
  await expect(widget.getByText('20 of 25 assessed')).toBeVisible();
  await expect(widget.getByText('Observed', { exact: true })).toBeVisible();
  const first = rows(widget).first();
  await expect(first).toContainText('1Sara Al Qahtani');
  await expect(
    first.getByRole('img', { name: '76 of 100 backed by evidence · up to 88 if claims hold' }),
  ).toBeVisible();
  await expect(first).toContainText('Backed: LLM systems in production at level 4');
  await expect(first).toContainText('Cited: Repository · rag-service · 2026-11-12');
  // A claim's source reads as a plain reference, never as backing: the highlighter is for a cited excerpt, which the
  // tool does not send, so nothing in the widget is highlighted (AGENTS.md 1.6, DESIGN.md).
  // SAFETY: mutation check: the reason line put under a <mark> -> this test failed (a mark counted)
  await expect(rows(widget).nth(1)).toContainText('A claim counts 0. Cited: CV · CV · 2026-11-10');
  await expect(widget.locator('mark')).toHaveCount(0);
  for (const [i, row] of (await rows(widget).all()).entries()) {
    await expect(row).toContainText(nameOf(i + 1));
    await expect(row.getByRole('link', { name: `Open in Credalent: ${nameOf(i + 1)}` })).toHaveAttribute(
      'href',
      `${ORIGIN}/app/candidates/${id(i + 1)}?job=${JOB}`,
    );
  }
  // "Open in Credalent" asks the host to open the deep link.
  await first.getByRole('link', { name: 'Open in Credalent: Sara Al Qahtani' }).click();
  await expect
    .poll(() => sent(page, 'ui/open-link'))
    .toEqual([expect.objectContaining({ params: { url: `${ORIGIN}/app/candidates/${id(1)}?job=${JOB}` } })]);
});

test('Scenario: Show more keeps lower-ranked candidates in view', async ({ page }) => {
  const widget = await openWidget(page, 'light');
  await deliver(page, page1);
  await widget.getByRole('button', { name: 'Show more' }).click();
  // The widget asks the host to call get_ranking with the cursor; the host answers with the next page.
  await expect
    .poll(() => sent(page, 'tools/call'))
    .toEqual([expect.objectContaining({ params: { name: 'get_ranking', arguments: { jobId: JOB, cursor: '20' } } })]);
  await answerShowMore(page);
  await expect(rows(widget)).toHaveCount(25);
  await expect(widget.getByText('25 of 25 assessed')).toBeVisible();
  await expect(widget.getByRole('button', { name: 'Show more' })).toHaveCount(0);
  // Focus moves to the first added row, so a keyboard user carries on down the list.
  await expect(widget.getByRole('link', { name: 'Open in Credalent: Candidate 21' })).toBeFocused();
  // Moved once: the keyboard user tabs on, the host changes theme, and focus stays where they put it.
  // SAFETY: mutation check: the link's ref focused it on every render (no onFocused) -> this test failed (back on 21)
  await page.keyboard.press('Tab');
  await page.evaluate(() => window.mcpHost?.setTheme('dark'));
  await expect(widget.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(widget.getByRole('link', { name: 'Open in Credalent: Candidate 22' })).toBeFocused();
  // No row is hidden or dimmed for its score: the last (backed 0) reads as the first does.
  const looks = await widgetFrame(page).evaluate(() =>
    [...document.querySelectorAll('li')].map((li) => {
      const style = getComputedStyle(li);
      return `${style.opacity} ${style.visibility} ${style.display} ${style.color} ${li.getBoundingClientRect().height > 0}`;
    }),
  );
  expect(new Set(looks).size).toBe(1);
  await expect(rows(widget).last()).toContainText('Missing evidence: Retrieval and evaluation');
});

for (const theme of themes)
  test(`Scenario Outline: Light and dark, accessible (${theme})`, async ({ page }) => {
    const widget = await openWidget(page, theme);
    await deliver(page, page1);
    await expect(rows(widget)).toHaveCount(20);
    await expect(widget.locator('html')).toHaveAttribute('data-theme', theme);
    // The Case file token for the surface, as the app's own pages paint it in this theme.
    const surface = await widgetFrame(page).evaluate(() => ({
      body: getComputedStyle(document.body).backgroundColor,
      token: getComputedStyle(document.documentElement).getPropertyValue('--surface').trim(),
    }));
    expect(surface.token).not.toBe('');
    const probe = await widgetFrame(page).evaluate((token) => {
      const el = document.createElement('i');
      el.style.color = token;
      document.body.append(el);
      const color = getComputedStyle(el).color;
      el.remove();
      return color;
    }, surface.token);
    expect(surface.body).toBe(probe);
    await expectAccessible(page);

    // Keyboard: Tab from the top reaches every link and "Show more", each with the focus ring.
    const stops = 21;
    const reached: string[] = [];
    for (let presses = 0; presses < stops + 5 && reached.length < stops; presses++) {
      await page.keyboard.press('Tab');
      const focused = await widgetFrame(page).evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        return {
          name: el.getAttribute('aria-label') ?? el.textContent ?? '',
          outline: getComputedStyle(el).outlineStyle,
        };
      });
      if (focused) {
        expect(focused.outline, focused.name).toBe('solid');
        reached.push(focused.name);
      }
    }
    expect(reached).toEqual([
      ...Array.from({ length: 20 }, (_, i) => `Open in Credalent: ${nameOf(i + 1)}`),
      'Show more',
    ]);
  });

test('the widget follows the host when its theme changes', async ({ page }) => {
  const widget = await openWidget(page, 'light');
  await deliver(page, page1);
  await page.evaluate(() => window.mcpHost?.setTheme('dark'));
  await expect(widget.locator('html')).toHaveAttribute('data-theme', 'dark');
});

// AIV-P1-246 (#908), handed to this ticket: the ranking widget shows the same line above the list.
test('the widget says how many CVs are still being assessed, above the list', async ({ page }) => {
  const widget = await openWidget(page, 'light');
  await deliver(page, {
    ...page1,
    structuredContent: { ...page1.structuredContent, progress: { stillAssessing: 3, received: 28, basis: 'observed' } },
  });
  const line = widget.getByText('3 of 28 still being assessed. The ranking will change as they finish.');
  await expect(line).toBeVisible();
  const list = widget.getByRole('list', { name: 'Ranked candidates' });
  expect((await line.boundingBox())?.y ?? Infinity).toBeLessThan((await list.boundingBox())?.y ?? 0);
});

test('Scenario: Empty and not-yet-available', async ({ page }) => {
  const widget = await openWidget(page, 'light');
  await deliver(page, {
    content: [{ type: 'text', text: 'none' }],
    structuredContent: { jobId: JOB, basis: 'not_yet_available', total: 0, candidates: [], summary: 'none' },
  });
  await expect(widget.getByText('No one is assessed yet.')).toBeVisible();
  await expect(widget.getByText('Not yet available', { exact: true })).toBeVisible();
  await expect(widget.getByRole('list')).toHaveCount(0);
});

test('Scenario: The widget holds no secret and stores nothing', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.frame() !== page.mainFrame()) requests.push(request.url());
  });
  const widget = await openWidget(page, 'light');
  const html = await page.locator('iframe').getAttribute('srcdoc');
  expect(html).toContain('ui/initialize');
  for (const secret of [/access_token/i, /refresh_token/i, /Bearer /, /authorization/i, /@example\.com/])
    expect(html).not.toMatch(secret);
  // The frame's own policy forbids any connection, whatever the host allows.
  expect(html).toContain("connect-src 'none'");

  await deliver(page, page1);
  await widget.getByRole('button', { name: 'Show more' }).click();
  await answerShowMore(page);
  await expect(rows(widget)).toHaveCount(25);
  await page.evaluate(() => window.mcpHost?.setTheme('dark'));
  await expect(widget.locator('html')).toHaveAttribute('data-theme', 'dark');

  // SAFETY: mutation check: the widget saved its rows to localStorage -> this test failed
  expect(
    await widgetFrame(page).evaluate(async () => ({
      local: localStorage.length,
      session: sessionStorage.length,
      cookie: document.cookie,
      databases: (await indexedDB.databases()).length,
    })),
  ).toEqual({ local: 0, session: 0, cookie: '', databases: 0 });
  // Data came only through the host's messages: the frame fetched nothing.
  expect(requests).toEqual([]);
});
