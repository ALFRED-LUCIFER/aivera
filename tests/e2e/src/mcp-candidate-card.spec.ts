import type { Frame, Page } from '@playwright/test';
import { expectAccessible, themes } from './gallery.ts';
import { expect, test } from './csp.ts';

// AIV-P1-239: the candidate card (ui://credalent/candidate) in the MCP Apps host harness (/dev/mcp-widgets), which loads
// the resource in a sandboxed frame and plays the host's messages as ChatGPT and Claude send them. The tool's link to
// the resource is proven in assessment.test.ts; the view model in its unit test. Synthetic cast only. The harness's
// `window.mcpHost` is declared in mcp-ranking-widget.spec.ts.

const ORIGIN = 'https://app.credalent.example';
const SARA = '00000000-0000-4000-8000-000000000001';
const JOB = '0d3c1b52-7a4e-4f61-9b2a-5c8e7d6f1a20';
const PROFILE = `${ORIGIN}/app/candidates/${SARA}?job=${JOB}`;
const cite = (kind: string, label: string, anchor: string) => ({
  kind,
  label,
  date: '2026-11-20',
  link: `${PROFILE}#evidence-item-${anchor}`,
});

/** Sara Al Qahtani's get_candidate_evidence result for "Senior AI Engineer", as the tool returns it. */
const sara = {
  content: [{ type: 'text', text: 'evidence' }],
  structuredContent: {
    candidateId: SARA,
    jobId: JOB,
    name: 'Sara Al Qahtani',
    state: 'assessed',
    basis: 'observed',
    score: { backed: 36, upTo: 64, basis: 'observed', text: '36 of 100 backed by evidence · up to 64 if claims hold' },
    competencies: [
      {
        name: 'Evaluation design',
        proven: 3,
        upTo: 4,
        needed: 4,
        text: 'Proven 3 of 5. Up to 4 if claims hold. The job needs 4: 1 short.',
        limits: ['Authorship unverified.'],
        evidence: [
          {
            provenance: 'Sent by the candidate',
            strength: 'Strong',
            provenanceKind: 'submitted',
            strengthKind: 'strong',
            counts: 'backed',
            text: 'Repository · llm-eval-harness · Strong · Sent by the candidate',
            citation: cite('Repository', 'llm-eval-harness', 'repo'),
          },
          {
            provenance: 'Claim, not yet shown in work',
            strength: 'Claim only',
            provenanceKind: 'claim',
            strengthKind: 'claim',
            counts: 'claimed',
            text: 'CV claim · nothing to inspect · counts zero',
            citation: cite('CV', 'CV', 'cv'),
          },
        ],
      },
      {
        name: 'LLM systems',
        proven: 0,
        upTo: 3,
        needed: 3,
        text: 'Proven 0 of 5. Up to 3 if claims hold. The job needs 3: 3 short.',
        limits: [],
        evidence: [
          {
            provenance: 'Sources disagree',
            strength: 'Supporting',
            provenanceKind: 'contradictory',
            strengthKind: 'supporting',
            counts: 'nothing',
            text: 'Shipped product · Merchant assistant · Supporting · Sources disagree',
            citation: cite('Shipped product', 'Merchant assistant', 'disagree'),
          },
        ],
      },
    ],
    gaps: [
      { competency: 'Evaluation design', nextStep: 'Request evidence' },
      { competency: 'LLM systems', nextStep: 'Request evidence' },
    ],
    link: PROFILE,
    summary: 'evidence',
  },
};
const PREVIEW_SUMMARY =
  'Request evidence from Sara Al Qahtani for Senior AI Engineer. It asks for:\n' +
  '1. States they built a Gulf Arabic evaluation set. Nothing to inspect yet.\n' +
  "Sent to the candidate's email on file.\nNothing is sent until you confirm.";
const preview = {
  content: [{ type: 'text', text: PREVIEW_SUMMARY }],
  structuredContent: {
    candidate: 'Sara Al Qahtani',
    items: ['States they built a Gulf Arabic evaluation set. Nothing to inspect yet.'],
    message: 'Hi Sara, could you share the evaluation set you described?',
    followUp: 'Follow up automatically after 2 days, at most twice',
    link: PROFILE,
    summary: PREVIEW_SUMMARY,
    confirmationId: '5b0c2a0e-1d2f-4e3a-8b4c-6d7e8f9a0b1c',
  },
};

async function openCard(page: Page, theme: 'light' | 'dark') {
  await page.goto(`/dev/mcp-widgets?widget=candidate&theme=${theme}`);
  await expect
    .poll(() => page.evaluate(() => window.mcpHost?.messages.some((m) => m.method === 'ui/notifications/initialized')))
    .toBe(true);
  return page.frameLocator('iframe');
}
const deliver = (page: Page, result: unknown) => page.evaluate((r) => window.mcpHost?.toolResult(r), result);
const sent = (page: Page, method: string) =>
  page.evaluate((m) => window.mcpHost?.messages.filter((message) => message.method === m) ?? [], method);
const cardFrame = (page: Page): Frame => {
  const frame = page.frames().find((f) => f !== page.mainFrame());
  if (!frame) throw new Error('No widget frame.');
  return frame;
};

test('Scenario: The card shows scores, provenance, strength and gaps', async ({ page }) => {
  const card = await openCard(page, 'light');
  await deliver(page, sara);
  await expect(card.getByRole('heading', { name: 'Sara Al Qahtani' })).toBeVisible();
  await expect(card.getByRole('img', { name: '36 of 100 backed by evidence · up to 64 if claims hold' })).toBeVisible();
  await expect(card.getByText('Observed', { exact: true })).toBeVisible();
  const evaluation = card
    .getByRole('listitem')
    .filter({ has: card.getByRole('heading', { name: 'Evaluation design' }) });
  await expect(evaluation).toContainText('Proven 3 of 5. Up to 4 if claims hold. The job needs 4: 1 short.');
  await expect(evaluation.getByText('Strong', { exact: true })).toBeVisible();
  await expect(evaluation.getByText('Sent by the candidate', { exact: true })).toBeVisible();
  await expect(evaluation).toContainText('What it does not show: Authorship unverified.');
  // A CV claim with nothing to inspect is labelled; references are plain text, never under the highlighter.
  await expect(evaluation.getByText('Claim only', { exact: true })).toBeVisible();
  await expect(evaluation.getByText('Counts zero', { exact: true })).toBeVisible();
  await expect(card.locator('mark')).toHaveCount(0);
  // A contradiction stays listed, with its icon and word.
  await expect(card.getByText('Sources disagree', { exact: true })).toBeVisible();
  // Gaps: status as an icon and a word, and the words that it is no reason to reject.
  const gaps = card.getByRole('region', { name: 'Gaps to close' });
  await expect(gaps.getByRole('listitem')).toHaveText(['GapEvaluation design', 'GapLLM systems']);
  await expect(gaps.getByRole('listitem').first().locator('svg')).toHaveCount(1);
  await expect(gaps).toContainText('Thin evidence is a gap to close, not a reason to reject.');
  // Citations are references with deep links the host opens.
  await card.getByRole('link', { name: 'Open Repository · llm-eval-harness · 2026-11-20 in Credalent' }).click();
  await card.getByRole('link', { name: 'Open the profile in Credalent' }).click();
  await expect
    .poll(() => sent(page, 'ui/open-link'))
    .toEqual([
      expect.objectContaining({ params: { url: `${PROFILE}#evidence-item-repo` } }),
      expect.objectContaining({ params: { url: PROFILE } }),
    ]);
});

test('Scenario: Request evidence goes through the preview tool', async ({ page }) => {
  const card = await openCard(page, 'light');
  await deliver(page, sara);
  await card.getByRole('button', { name: 'Request evidence' }).click();
  // SAFETY: mutation check: the card passed a confirmationId on its call -> this test failed
  await expect
    .poll(() => sent(page, 'tools/call'))
    .toEqual([
      expect.objectContaining({
        params: { name: 'request_evidence', arguments: { candidateId: SARA, jobId: JOB } },
      }),
    ]);
  const [call] = await sent(page, 'tools/call');
  await page.evaluate(([id, result]) => window.mcpHost?.answer(id, result), [call?.id ?? 0, preview] as const);
  // The preview shows in the card, and a person sends it in Credalent, never from the chat (ADR-021 point 3c).
  await expect(card.getByText('Preview: evidence request')).toBeVisible();
  await expect(card.getByText('Send it from Credalent, where you can check the message first.')).toBeVisible();
  // Focus stays on the button while the preview loads, so a keyboard user is not dropped to the page.
  await expect(card.getByRole('button', { name: 'Request evidence' })).toBeFocused();
  await card.getByRole('link', { name: 'Open the request in Credalent' }).click();
  await expect.poll(() => sent(page, 'ui/open-link')).toEqual([expect.objectContaining({ params: { url: PROFILE } })]);
  // SAFETY: mutation check: the card handed the preview to the model (ui/update-model-context) -> this test failed
  const all = await page.evaluate(() => JSON.stringify(window.mcpHost?.messages ?? []));
  expect(all).not.toContain(preview.structuredContent.confirmationId);
  // Only the one preview call: the card itself never confirms.
  expect(await sent(page, 'tools/call')).toHaveLength(1);
});

test('a refused request shows why, and no preview', async ({ page }) => {
  const card = await openCard(page, 'light');
  await deliver(page, sara);
  await card.getByRole('button', { name: 'Request evidence' }).click();
  await expect.poll(async () => (await sent(page, 'tools/call')).length).toBe(1);
  const [call] = await sent(page, 'tools/call');
  const why = 'Sara Al Qahtani already has a request sent for this job. Open it in Credalent: ' + PROFILE;
  await page.evaluate(([id, result]) => window.mcpHost?.answer(id, result), [
    call?.id ?? 0,
    { isError: true, content: [{ type: 'text', text: why }] },
  ] as const);
  await expect(card.getByText(why)).toBeVisible();
  await expect(card.getByText('Preview: evidence request')).toHaveCount(0);
});

for (const theme of themes)
  test(`Scenario Outline: Accessible in both themes (${theme})`, async ({ page }) => {
    const card = await openCard(page, theme);
    await deliver(page, sara);
    await expect(card.getByRole('heading', { name: 'Sara Al Qahtani' })).toBeVisible();
    await expect(card.locator('html')).toHaveAttribute('data-theme', theme);
    await expectAccessible(page);

    // Keyboard: Tab reaches the profile link, every citation and "Request evidence", each with the focus ring.
    const expected = [
      'Open the profile in Credalent',
      'Open Repository · llm-eval-harness · 2026-11-20 in Credalent',
      'Open CV · CV · 2026-11-20 in Credalent',
      'Open Shipped product · Merchant assistant · 2026-11-20 in Credalent',
      'Request evidence',
    ];
    const reached: string[] = [];
    for (let presses = 0; presses < expected.length + 5 && reached.length < expected.length; presses++) {
      await page.keyboard.press('Tab');
      const focused = await cardFrame(page).evaluate(() => {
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
    expect(reached).toEqual(expected);
  });

test('Scenario: Not assessed yet', async ({ page }) => {
  const card = await openCard(page, 'light');
  await deliver(page, {
    content: [{ type: 'text', text: 'reading' }],
    structuredContent: {
      ...sara.structuredContent,
      state: 'reading',
      basis: 'not_yet_available',
      score: null,
      competencies: [],
      gaps: [],
    },
  });
  await expect(card.getByText('Credalent is still reading the evidence.')).toBeVisible();
  await expect(card.getByText('Not yet available', { exact: true })).toBeVisible();
  await expect(card.getByRole('img')).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Request evidence' })).toHaveCount(0);
});

test('the card holds no secret and stores nothing', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.frame() !== page.mainFrame()) requests.push(request.url());
  });
  const card = await openCard(page, 'light');
  const html = await page.locator('iframe').getAttribute('srcdoc');
  for (const secret of [/access_token/i, /refresh_token/i, /Bearer /, /@example\.com/])
    expect(html).not.toMatch(secret);
  expect(html).toContain("connect-src 'none'");
  await deliver(page, sara);
  await expect(card.getByRole('heading', { name: 'Sara Al Qahtani' })).toBeVisible();
  expect(
    await cardFrame(page).evaluate(async () => ({
      local: localStorage.length,
      session: sessionStorage.length,
      cookie: document.cookie,
      databases: (await indexedDB.databases()).length,
    })),
  ).toEqual({ local: 0, session: 0, cookie: '', databases: 0 });
  expect(requests).toEqual([]);
});
