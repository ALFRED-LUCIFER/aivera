import { type Page } from '@playwright/test';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { css, expectAccessible, themes } from './gallery.ts';
import { expectSharedHeader } from './pageHeader.ts';

// AIV-P1-047, Simple mode AIV-P1-265 (board S.5): compare the candidates ticked on the ranking, one row per skill, the
// strongest marked ★, computed lines, then the trade-offs. In AP's workspace "Demo" (seed.ts) on Senior AI Engineer:
// Sara Al Qahtani (68%), Arjun Menon (64%), Tarek Mansour (63%), Huda Al Mansoori (61%), Daniel Novak (55%) and Priya
// Nair (49%); only Sara, Arjun, Huda and Daniel have skill levels written, and nobody is suggested Interview, so the page
// names no safest pick here (the rule with one is unit- and component-tested: compare.test.ts, Compare.test.tsx). The
// model is stubbed at the port: ai-fixtures.json answers the trio's trade-offs prompt, and fails the prompt for Arjun and
// Huda alone with a 503.
const AP = 'ap@example.com';

/** Ticks the named candidates on Senior AI Engineer's ranking and opens their comparison from the bulk bar. */
async function compare(page: Page, names: string[]) {
  await signIn(page, { email: AP });
  await page.goto('/app/jobs');
  await page.getByRole('link', { name: 'Senior AI Engineer' }).click();
  await expect(page).toHaveTitle('Senior AI Engineer: Ranking · Credalent');
  const table = page.getByRole('table', { name: 'Ranked candidates' });
  // A click before the page hydrates is lost; check() does nothing once the box is ticked, so it is safe to repeat.
  for (const name of names)
    await expect(() => table.getByRole('checkbox', { name: `Select ${name}` }).check({ timeout: 1000 })).toPass();
  await page.getByRole('region', { name: 'Bulk actions' }).getByRole('button', { name: 'Compare' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Compare candidates' })).toBeVisible();
  await expectSharedHeader(page, 'Compare candidates', 'Jobs');
}
const grid = (page: Page) => page.getByRole('table', { name: 'Candidates compared skill by skill' });
const row = (page: Page, name: string) => grid(page).getByRole('row', { name: new RegExp(`^${name}`) });
const lines = (page: Page) => page.getByRole('region', { name: 'What the figures say' });
const tradeoffs = (page: Page) => page.getByRole('region', { name: 'How they differ' });
const TRIO = ['Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori'];
const SIX = ['Priya Nair', 'Daniel Novak', 'Huda Al Mansoori', 'Tarek Mansour', 'Arjun Menon', 'Sara Al Qahtani'];

test('Scenario: Three compared, one row per skill, with computed stars and recommendation lines', async ({ page }) => {
  await compare(page, TRIO);
  await expect(page).toHaveTitle('Compare candidates · Credalent');
  await expect(page.getByText('One row per skill. ★ marks who is strongest on it.')).toBeVisible();
  // Each column: the match, the name and the suggestion.
  await expect(grid(page).getByRole('columnheader')).toHaveText([
    'Skill',
    '68%matchSara Al QahtaniVerify first',
    '64%matchArjun MenonVerify first',
    '61%matchHuda Al MansooriVerify first',
  ]);
  // Heaviest skill first, each with its weight and need.
  await expect(grid(page).getByRole('rowheader').first()).toHaveText('LLM systems in productionweight 25% · needs 4');
  const arabic = row(page, 'Arabic and bilingual NLP');
  await expect(arabic.getByRole('rowheader')).toHaveText('Arabic and bilingual NLPweight 10% · needs 2');
  // Huda alone has Arabic proven: hers is the ★. Sara's Arabic is a claim from Round 1: striped, proven 0, no ★.
  await expect(arabic.getByRole('cell').nth(2).getByRole('img', { name: 'Strongest' })).toBeVisible();
  await expect(
    arabic
      .getByRole('cell')
      .first()
      .getByRole('img', { name: /^Arabic and bilingual NLP: 0 proven/ }),
  ).toBeVisible();
  await expect(arabic.getByRole('img', { name: 'Strongest' })).toHaveCount(1);
  await expect(grid(page).getByRole('img', { name: 'Strongest' })).toHaveCount(6);
  // The overall row: skills won and the verified share.
  await expect(row(page, 'Overall').getByRole('cell')).toHaveText([
    '4 skills won0% verified',
    '1 skill won23% verified',
    '1 skill won16% verified',
  ]);
  // Nobody is suggested Interview: no safest pick; the first two ★ holders, in rank order, get a line each.
  await expect(lines(page)).not.toContainText('safest pick');
  await expect(lines(page)).toContainText('Pick Sara Al Qahtani if LLM systems in production matters most');
  await expect(lines(page)).toContainText('Pick Arjun Menon if python service engineering matters most');
  await expect(lines(page)).toContainText('The strongest of those compared there. Suggestion: verify first.');
  await expect(lines(page)).not.toContainText('Huda Al Mansoori');
  // "Change selection" goes back to the ranking with the same three still ticked.
  await page.getByRole('link', { name: 'Change selection' }).click();
  await expect(page.getByRole('region', { name: 'Bulk actions' }).getByRole('status')).toHaveText('3 selected');
});

test('Scenario Outline: six candidates show in rank order, and the skill column stays as she scrolls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // Ticked lowest first: the columns still follow the ranking.
  await compare(page, SIX);
  await expect(grid(page).getByRole('columnheader').getByRole('link')).toHaveText(SIX.toReversed());
  const skill = grid(page).getByRole('rowheader').first();
  const before = await skill.boundingBox();
  const priya = grid(page).getByRole('link', { name: 'Priya Nair' });
  await expect(priya).not.toBeInViewport();
  await grid(page)
    .locator('xpath=..')
    .evaluate((scroller) => scroller.scrollTo({ left: scroller.scrollWidth }));
  await expect(priya).toBeInViewport();
  expect((await skill.boundingBox())?.x).toBe(before?.x);
  // Every rule applies unchanged: Daniel's Cost and reliability is proven 1, below Sara's 2, so the ★ stays hers.
  const cost = row(page, 'Cost and reliability');
  await expect(cost.getByRole('cell').first().getByRole('img', { name: 'Strongest' })).toBeVisible();
  await expect(cost.getByRole('img', { name: 'Strongest' })).toHaveCount(1);
});

test('Scenario: Keyboard: every column header, ★ and the send action, with a visible focus ring', async ({ page }) => {
  await compare(page, TRIO);
  const send = page.getByRole('button', { name: 'Add these to a shortlist' });
  await send.focus();
  await expect(send).toBeFocused();
  // Tab from the send action to the trade-offs, noting each stop.
  const stops: string[] = [];
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab');
    const name = await page.evaluate(
      () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '',
    );
    if (name === 'Show how they differ') break;
    stops.push(name);
  }
  expect(stops).toEqual([...TRIO, ...Array.from({ length: 6 }, () => 'Strongest')]);
  const star = grid(page).getByRole('img', { name: 'Strongest' }).last();
  await star.focus();
  expect(await css(star, 'outline-style')).not.toBe('none');
});

test('Scenario: Sending opens the shortlist preview and sends nothing', async ({ page }) => {
  await compare(page, TRIO);
  // Demo's job has no client: "Add these to a shortlist". The client's name is proven in ranking-compare-trust.spec.ts.
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') sent.push(request.url());
  });
  await page.getByRole('button', { name: 'Add these to a shortlist' }).click();
  const preview = page.getByRole('region', { name: /^Preview: / });
  await expect(preview.getByRole('heading')).toHaveText('Preview: add 3 candidates to a decision pack');
  await expect(preview).toContainText('Nothing changes until you confirm.');
  await preview.getByRole('button', { name: 'Cancel' }).click();
  await expect(preview).toBeHidden();
  // Opening and cancelling the preview called no action.
  expect(sent.filter((url) => !url.includes('/_next/'))).toEqual([]);
});

test('Scenario: Trade-offs cite evidence, asked for by keyboard', async ({ page }) => {
  await compare(page, TRIO);
  // Nothing is shown, and no model is asked, until a person asks.
  await expect(tradeoffs(page).getByRole('listitem')).toHaveCount(0);
  await tradeoffs(page).getByRole('button', { name: 'Show how they differ' }).focus();
  await page.keyboard.press('Enter');
  const huda = tradeoffs(page).getByRole('list', { name: 'Huda Al Mansoori' }).getByRole('listitem');
  // The model only picks: the fixture quotes part of the line and part of the excerpt, and each is shown whole.
  await expect(huda).toHaveText([
    'Huda Al Mansoori is the only one compared with independently checked work on Arabic and bilingual NLP.',
    /^Cited evidence for Huda Al Mansoori:.*arabic-ocr: public and documented, with most commits their own\.Source: /,
  ]);
  await expect(huda.first().getByRole('link', { name: 'Huda Al Mansoori' })).toHaveAttribute(
    'href',
    /^\/app\/candidates\/[0-9a-f-]{36}\?job=[0-9a-f-]{36}$/,
  );
  // Cited work is highlighted with its source and links to that item on the candidate's profile.
  const work = tradeoffs(page).getByRole('list', { name: 'Sara Al Qahtani' }).getByRole('listitem').nth(1);
  await expect(work).toContainText('Cited evidence for Sara Al Qahtani:');
  await expect(work.locator('mark')).toHaveText('cited evidence authored 412 of 460 commits');
  await expect(work).toContainText('Source: llm-eval-harness');
  await expect(tradeoffs(page)).toContainText(
    '7 points separate the 3 candidates. If the open claims hold, they can change this order.',
  );
  await work.getByRole('link').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sara Al Qahtani' })).toBeVisible();
  expect(new URL(page.url()).hash).toMatch(/^#evidence-[0-9a-f-]{36}$/);
});

test('Scenario: Trade-offs unavailable', async ({ page }) => {
  await compare(page, ['Arjun Menon', 'Huda Al Mansoori']);
  await tradeoffs(page).getByRole('button', { name: 'Show how they differ' }).click();
  await expect(tradeoffs(page)).toContainText(
    'How they differ is not available right now. The grid above is complete.',
    {
      timeout: 30_000,
    },
  );
  // Two columns, and every rule applies: Arjun leads Python service engineering, Huda Arabic.
  await expect(grid(page).getByRole('columnheader')).toHaveCount(3);
  await expect(lines(page)).toContainText('Pick Arjun Menon if python service engineering matters most');
  await expect(lines(page)).toContainText('Pick Huda Al Mansoori if arabic and bilingual NLP matters most');
  await expect(tradeoffs(page).getByRole('button', { name: 'Try again' })).toBeEnabled();
});

test('Scenario: One candidate, and candidates from another job', async ({ page }) => {
  await compare(page, ['Sara Al Qahtani', 'Arjun Menon']);
  const url = new URL(page.url());
  const [sara] = (url.searchParams.get('ids') ?? '').split(',');
  await page.goto(`${url.pathname}?ids=${sara}`);
  await expect(page.getByText('Choose 2 to 10 candidates to compare')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Change selection' })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  // An id that is no applicant of this job (another job's applicant takes the same path: the only test is this job's
  // applicant list): not found, and nothing about anyone.
  // The page streams behind its loading state, so the not-found page arrives with the status already sent.
  await page.goto(`${url.pathname}?ids=${sara},0190d4a2-0000-7000-8000-00000000c0ff`);
  await expect(page.getByRole('heading', { level: 1, name: 'We could not find that page.' })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  expect(await page.content()).not.toContain('Sara Al Qahtani');
});

for (const theme of themes) {
  test(`axe passes on the comparison with the trade-offs shown (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await compare(page, TRIO);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expectAccessible(page);
    await tradeoffs(page).getByRole('button', { name: 'Show how they differ' }).click();
    await expect(tradeoffs(page).getByRole('listitem')).not.toHaveCount(0);
    await expectAccessible(page);
  });
}

// AIV-P1-165: the browser's own print of the comparison, with the trade-offs shown, is the hand-off. Light ink in
// either theme: the dark tokens are screen-only.
for (const theme of themes) {
  test(`AIV-P1-165 Scenarios: The print view is a clean, safe hand-off, and Printing creates and sends nothing (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await compare(page, TRIO);
    await tradeoffs(page).getByRole('button', { name: 'Show how they differ' }).click();
    await expect(tradeoffs(page).getByRole('listitem')).not.toHaveCount(0);
    const marks = await page.locator('main mark').count();
    const bases = await page.locator('main').getByText('Observed', { exact: true }).filter({ visible: true }).count();
    const sent: string[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET') sent.push(request.method());
    });
    let downloads = 0;
    page.on('download', () => downloads++);
    await page.emulateMedia({ media: 'print' });
    // The app, not the Next.js dev tools the e2e server shows.
    const app = page.locator('body > :not(nextjs-portal)');

    // No sidebar, top bar, breadcrumb, buttons or other controls.
    await expect(app.getByRole('navigation')).toHaveCount(0);
    await expect(app.getByRole('banner')).toHaveCount(0);
    await expect(app.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Change selection' })).toBeHidden();
    // The page, the date prepared and "Confidential", in ink.
    const heading = page.getByRole('heading', { level: 1, name: 'Compare candidates' });
    expect(await css(heading, 'color')).toBe('rgb(27, 23, 32)');
    await expect(page.getByText(/^Prepared \d{1,2} [A-Z][a-z]{2} \d{4} · Confidential$/)).toBeVisible();
    // Every candidate, the lines, the trade-offs, and every citation and value-basis marker shown on screen.
    for (const name of TRIO)
      await expect(grid(page).getByRole('columnheader', { name: new RegExp(name) })).toBeVisible();
    await expect(lines(page)).toBeVisible();
    await expect(
      tradeoffs(page).getByRole('list', { name: 'Huda Al Mansoori' }).getByRole('listitem').first(),
    ).toHaveText(
      'Huda Al Mansoori is the only one compared with independently checked work on Arabic and bilingual NLP.',
    );
    await expect(page.locator('main mark:visible')).toHaveCount(marks);
    await expect(page.locator('main').getByText('Observed', { exact: true }).filter({ visible: true })).toHaveCount(
      bases,
    );
    // No email, phone or other contact detail.
    const text = await page.locator('body').innerText();
    expect(text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
    expect(text).not.toMatch(/\+\d[\d\s().-]{7,}\d/);
    // Nothing generated, downloaded or sent.
    expect(sent).toEqual([]);
    expect(downloads).toBe(0);
  });
}
