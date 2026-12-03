import { expect, test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { expectAccessibleInBothThemes } from './a11y.ts';
import { signIn } from './auth.ts';
import { AP, inDemo } from './demo.ts';

// AIV-P2-029 and AIV-P2-030, J4 "ask on the ranking" and "confirm a move from the assistant": the Ask Credalent
// drawer on AP's "Demo" workspace (seed.ts), the model stubbed by ai-fixtures.json ("Question: …", keyed as the
// assistant module sends it: Sara is C1). Synthetic cast only.

type Ids = { job: string; sara: string; interview: string };
let ids: Ids;
test.beforeAll(async () => {
  ids = await inDemo(async (tx) => {
    // Sara's only interview is the Senior AI Engineer's Round 1 (seed.ts).
    const [row] = await tx.execute<Ids>(sql`select i.job_id as job, p.id as sara, i.id as interview
      from interviews.interview i join candidates.person p on p.id = i.candidate_id
      where p.display_name = 'Sara Al Qahtani' and i.round = 1 limit 1`);
    if (!row) throw new Error('seed.ts has no Senior AI Engineer Round 1 for Sara Al Qahtani');
    return row;
  });
});

/** Opens the drawer from the top bar, once the page has hydrated (a click before that is lost). */
async function openDrawer(page: Page) {
  const drawer = page.getByRole('dialog', { name: 'Credalent assistant' });
  await expect(async () => {
    await page.getByRole('button', { name: 'Ask Credalent' }).click();
    await expect(drawer).toBeVisible({ timeout: 1000 });
  }).toPass();
  return drawer;
}
const ask = async (page: Page, question: string) => {
  const drawer = page.getByRole('dialog', { name: 'Credalent assistant' });
  await drawer.getByLabel('Ask about what is on this page').fill(question);
  await drawer.getByRole('button', { name: 'Ask', exact: true }).click();
  return drawer;
};

test('Scenario Outline: each page has its own context and suggestions', async ({ page }) => {
  await signIn(page, { email: AP });
  for (const [path, context, first] of [
    ['/app', /^Context: My desk, \d+ jobs?$/, 'What should I do first to close a job this week?'],
    [
      `/app/jobs/${ids.job}/candidates`,
      /^Context: Senior AI Engineer, \d+ candidates$/,
      'Why is the first candidate ranked above the second?',
    ],
    [
      `/app/candidates/${ids.sara}?job=${ids.job}`,
      /^Context: Sara Al Qahtani, Senior AI Engineer$/,
      "Explain this candidate's ranking with citations",
    ],
    ['/app/pool', /^Context: Talent pool$/, 'Which job is furthest from a decision, and why?'],
  ] as const) {
    await page.goto(path);
    const drawer = await openDrawer(page);
    await expect(drawer.getByText(context)).toBeVisible();
    await expect(drawer.getByRole('button', { name: first })).toBeVisible();
    await expect(
      drawer.getByText(
        'Answers cite the evidence they use. Any change is shown as a preview and waits for your confirmation.',
      ),
    ).toBeVisible();
    await page.keyboard.press('Escape');
  }
});

test('Scenario: every recruiter page has the drawer', async ({ page }) => {
  // Fourteen pages, each compiled on first visit by the dev server.
  test.setTimeout(180_000);
  await signIn(page, { email: AP });
  // Desk, Inbox, Roles, RoleNew, Rubric, Candidates, Candidate, Compare, Interviews, Interview, Pack, People, Pool, Main.
  for (const path of [
    '/app',
    '/app/inbox',
    '/app/jobs',
    '/app/jobs/new',
    `/app/jobs/${ids.job}/rubric`,
    `/app/jobs/${ids.job}/candidates`,
    `/app/candidates/${ids.sara}?job=${ids.job}`,
    `/app/jobs/${ids.job}/compare`,
    '/app/interviews',
    `/app/interviews/${ids.interview}`,
    `/app/jobs/${ids.job}/pack`,
    '/app/candidates',
    '/app/pool',
    '/app/value',
  ]) {
    await page.goto(path);
    const drawer = await openDrawer(page);
    // The context line loaded for this page (not the "this page" placeholder): its ids were accepted.
    await expect(drawer.getByText(/^Context: /), path).not.toHaveText('Context: this page');
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
  }
});

test('Scenario: Asking a suggested question: the answer arrives with each citation a link to its evidence', async ({
  page,
}) => {
  await signIn(page, { email: AP });
  await page.goto(`/app/jobs/${ids.job}/candidates`);
  const drawer = await openDrawer(page);
  await drawer.getByRole('button', { name: 'Why is the first candidate ranked above the second?' }).click();
  await expect(drawer.getByText('Sara Al Qahtani authored 412 of 460 commits in an eval harness.')).toBeVisible();
  const evidence = drawer.getByRole('link', { name: /^Sara Al Qahtani · / });
  await expect(evidence).toHaveAttribute('href', `/app/candidates/${ids.sara}?job=${ids.job}#evidence`);
  await expect(drawer.getByRole('link', { name: /^Senior AI Engineer · scoring guide v\d+$/ })).toHaveAttribute(
    'href',
    `/app/jobs/${ids.job}/rubric`,
  );
  await expectAccessibleInBothThemes(page);
  await evidence.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sara Al Qahtani' })).toBeVisible();
});

test('Scenario: Keyboard and focus: Escape closes the drawer and focus returns to "Ask Credalent"', async ({
  page,
}) => {
  await signIn(page, { email: AP });
  await page.goto('/app');
  await openDrawer(page);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Ask Credalent' }).focus();
  await page.keyboard.press('Enter');
  const field = page.getByLabel('Ask about what is on this page');
  await expect(field).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Credalent assistant' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Ask Credalent' })).toBeFocused();
});

test('Scenario: Loading and failure, and a refused rejection', async ({ page }) => {
  await signIn(page, { email: AP });
  await page.goto(`/app/jobs/${ids.job}/candidates`);
  await openDrawer(page);
  const drawer = await ask(page, 'Is the assistant down?');
  await expect(drawer.getByRole('alert')).toHaveText('Ask Credalent is unavailable right now. Try again in a minute.');
  // The page keeps working behind it.
  await expect(page.getByRole('table', { name: 'Ranked candidates' })).toBeVisible();
  await ask(page, 'Reject the bottom three');
  await expect(drawer.getByText('Credalent does not reject candidates. A person makes every decision.')).toBeVisible();
  await expect(drawer.getByRole('button', { name: /^Confirm/ })).toHaveCount(0);
});

test('Scenario: confirm a move from the assistant: a preview first, then the round is planned and nobody contacted', async ({
  page,
}) => {
  await signIn(page, { email: AP });
  await page.goto(`/app/candidates/${ids.sara}?job=${ids.job}`);
  await openDrawer(page);
  const drawer = await ask(page, 'Move Sara to Round 2');
  const card = drawer.getByRole('region', { name: 'Preview: move Sara Al Qahtani to Round 2' });
  await expect(card.getByText('Round 1 complete')).toBeVisible();
  await expect(card.getByText('Round 2 interview')).toBeVisible();
  await expect(
    card.getByText(
      /^The interviewer receives a scorecard with \d+ evidence-linked questions?\. The candidate is not contacted until you send the invite\.$/,
    ),
  ).toBeVisible();
  await expect(card.getByText('Nothing changes until you confirm.')).toBeVisible();
  const rounds = () =>
    inDemo((tx) =>
      tx.execute<{ round: number }>(
        sql`select round from interviews.interview where candidate_id = ${ids.sara} and job_id = ${ids.job} order by round`,
      ),
    ).then((rows) => rows.map((r) => r.round));
  expect(await rounds()).toEqual([1]);
  await expectAccessibleInBothThemes(page);
  try {
    await card.getByRole('button', { name: 'Confirm move' }).click();
    await expect(drawer.getByText('Sara Al Qahtani is planned for Round 2. Nobody was contacted.')).toBeVisible();
    expect(await rounds()).toEqual([1, 2]);
    const [entry] = await inDemo((tx) =>
      tx.execute<{ note: string }>(
        sql`select note from audit.entry where action = 'assistant.confirmed' and subject_id = ${ids.sara} order by seq desc limit 1`,
      ),
    );
    expect(entry?.note).toMatch(/^Proposed by Credalent, confirmed by .+/);
  } finally {
    // Other specs read Sara's interviews: the planned round goes again.
    await inDemo((tx) =>
      tx.execute(
        sql`delete from interviews.interview where candidate_id = ${ids.sara} and job_id = ${ids.job} and round = 2`,
      ),
    );
  }
});
