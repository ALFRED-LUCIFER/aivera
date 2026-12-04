// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BrandingView } from '@/features/branding/domain/branding.ts';
import type { PackPreview as Preview } from '../domain/pack.ts';
import { PackPreview } from './PackPreview.tsx';

// AIV-P1-116: the pack as the hiring owner will see it. Synthetic cast and ids only.
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const id = (n: number) => `0190d4a2-0000-7000-9000-${String(n).padStart(12, '0')}`;
const row = (competencyId: string, name: string, proven: number, claimed: number, needed: number) => ({
  competencyId,
  name,
  proven,
  claimed,
  needed,
});
const preview: Preview = {
  workspace: 'Gulf Talent Partners',
  name: 'Round 2 shortlist',
  job: 'Senior AI Engineer',
  preparedFor: null,
  competencies: null,
  counts: { cvsRead: 12, assessed: 4, asOf: new Date('2026-11-17T08:00:00.000Z') },
  // 21:30 UTC is 17 Nov in Dubai.
  preparedAt: new Date('2026-11-16T21:30:00.000Z'),
  note: null,
  decided: null,
  members: [
    {
      candidateId: id(1),
      name: 'Sara Al Qahtani',
      backedScore: 68,
      upperBound: 84,
      facts: null,
      levels: null,
      questions: { status: 'not_suggested' },
      decision: null,
      summary: {
        status: 'ready',
        summary: {
          strengths: [
            {
              text: 'The candidate authored 412 of 460 commits in llm-eval-harness.',
              citations: [
                { itemId: id(20), label: 'llm-eval-harness', quote: 'authored 412 of 460 commits', claim: false },
              ],
            },
          ],
          risks: [
            {
              text: 'Cost and reliability is a claim with nothing to inspect.',
              citations: [
                { itemId: null, label: 'Assessment', quote: 'Cost and reliability, 15% of the weight', claim: false },
              ],
            },
          ],
          round1: null,
          recommendation: {
            action: 'advance',
            focus: 'Cost and reliability',
            citations: [{ itemId: null, label: 'Assessment', quote: 'Work meets the need', claim: false }],
          },
        },
      },
    },
    {
      candidateId: id(2),
      name: 'Arjun Menon',
      backedScore: 64,
      upperBound: 76,
      facts: null,
      levels: null,
      questions: { status: 'not_suggested' },
      decision: null,
      summary: {
        status: 'unavailable',
        strengths: [row(id(10), 'LLM systems in production', 4, 4, 3)],
        risks: [row(id(11), 'Cost and reliability', 1, 4, 2)],
      },
    },
    {
      candidateId: id(3),
      name: 'Huda Al Mansoori',
      backedScore: 61,
      upperBound: 82,
      facts: null,
      levels: null,
      questions: { status: 'not_suggested' },
      decision: null,
      summary: { status: 'preparing' },
    },
  ],
};

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const PHONE = /\+?\d[\d\s().-]{7,}\d/;

const NO_BRANDING: BrandingView = { name: 'Gulf Talent Partners', logoSrc: null, accent: 'ink' };

function renderPreview(preparedFor: string | null = null, branding = NO_BRANDING) {
  return render(
    <IntlProvider {...intl}>
      <PackPreview jobId={id(30)} packId={id(31)} preview={{ ...preview, preparedFor }} branding={branding} />
    </IntlProvider>,
  );
}

describe('PackPreview', () => {
  // AIV-P2-077 "No branding set": the initials tile on the default accent, and "Powered by Credalent".
  it('Scenario: No branding set: the "GT" tile on the default ink accent', () => {
    const { container } = renderPreview();
    const tile = screen.getByRole('img', { name: 'Gulf Talent Partners logo' });
    expect(tile.textContent).toBe('GT');
    expect(tile.className).toContain('bg-accent-ink');
    expect(container.querySelector('article > div')?.className).toContain('bg-accent-ink');
    expect(screen.getByText('Powered by Credalent')).toBeTruthy();
  });

  // AIV-P2-077 "The decision pack carries the workspace's branding" and "The accent never stands in for the highlighter".
  it('Scenario: the saved logo and accent head the preview; cited evidence keeps the highlighter only', () => {
    const { container } = renderPreview(null, {
      ...NO_BRANDING,
      logoSrc: `/api/branding/logo?v=${id(40)}`,
      accent: 'amber',
    });
    const logo = screen.getByRole('img', { name: 'Gulf Talent Partners logo' });
    expect(logo.tagName).toBe('IMG');
    expect(logo.getAttribute('src')).toBe(`/api/branding/logo?v=${id(40)}`);
    expect(container.querySelector('article > div')?.className).toContain('bg-accent-amber');
    const accented = [...container.querySelectorAll('[class*="accent-"]')];
    expect(accented.every((el) => !el.closest('section'))).toBe(true);
    const marks = [...container.querySelectorAll('section mark')];
    expect(marks.length).toBeGreaterThan(0);
    for (const m of marks) expect(m.className).toMatch(/\bbg-hl\b/);
  });

  it('Scenario: Open the preview: each name, score with its range and basis, the cited strengths, risks and recommendation', () => {
    renderPreview();
    expect(screen.getByRole('article', { name: 'Round 2 shortlist: Senior AI Engineer' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Who should you interview?' })).toBeTruthy();
    const sara = screen.getByRole('region', { name: 'Sara Al Qahtani' });
    expect(
      within(sara).getByRole('img', { name: '68 of 100 backed by evidence · up to 84 if claims hold' }),
    ).toBeTruthy();
    expect(within(sara).getByRole('list', { name: 'Proven by their work' }).textContent).toContain(
      'The candidate authored 412 of 460 commits in llm-eval-harness.',
    );
    expect(within(sara).getByRole('list', { name: 'Still their word: test in the interview' }).textContent).toContain(
      'Cost and reliability is a claim with nothing to inspect.',
    );
    expect(within(sara).getByText('authored 412 of 460 commits').closest('mark')).toBeTruthy();
    expect(within(sara).getByText('Source: llm-eval-harness')).toBeTruthy();
    // AIV-P1-165: the recommendation is the recruiter's workspace's, marked "Prepared with Credalent".
    expect(within(sara).getByText('Gulf Talent Partners recommends:').textContent).toBe(
      'Gulf Talent Partners recommends: advance, and look into Cost and reliability next [1]',
    );
    expect(within(sara).getByText('Prepared with Credalent')).toBeTruthy();
    // AIV-P1-165: an empty "Round 1 finding" is left out.
    expect(within(sara).queryByText('Round 1 finding')).toBeNull();
    // No usable cited answer: the assessment's own levels against the need, from the snapshot the member joined with.
    const arjun = screen.getByRole('region', { name: 'Arjun Menon' });
    expect(
      within(arjun).getByRole('img', { name: '64 of 100 backed by evidence · up to 76 if claims hold' }),
    ).toBeTruthy();
    expect(within(arjun).getByText('Summary unavailable')).toBeTruthy();
    expect(within(arjun).getByRole('list', { name: 'Proven by their work' }).textContent).toContain(
      'LLM systems in production',
    );
    expect(within(arjun).getByRole('list', { name: 'Still their word: test in the interview' }).textContent).toContain(
      'Cost and reliability',
    );
    const huda = screen.getByRole('region', { name: 'Huda Al Mansoori' });
    expect(within(huda).getByRole('status').textContent).toBe('Preparing summary');
    expect(screen.getAllByText('Observed').length).toBeGreaterThan(0);
    expect(screen.getByText('Powered by Credalent')).toBeTruthy();
    expect(screen.getByText('Prepared 17 Nov 2026 · Confidential')).toBeTruthy();
  });

  // AIV-P1-165 section 13: the top summary, in the order given (loadPack orders by evidence score), printed with the cards.
  it('Scenario: Ordered and summarised: the top summary lists each person with scores, one cited strength and one risk', () => {
    renderPreview();
    const rows = within(screen.getByRole('region', { name: 'Summary' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(rows).toEqual([
      'Sara Al Qahtani · 68 of 100 backed by evidence · up to 84 if claims holdHighest evidence score in this pack.Strength: The candidate authored 412 of 460 commits in llm-eval-harness. · Source: llm-eval-harnessRisk: Cost and reliability is a claim with nothing to inspect. · Source: the assessment',
      'Arjun Menon · 64 of 100 backed by evidence · up to 76 if claims hold4 points below Sara Al Qahtani on evidence score.Summary unavailable',
      'Huda Al Mansoori · 61 of 100 backed by evidence · up to 82 if claims hold3 points below Arjun Menon on evidence score.Preparing summary',
    ]);
  });

  // AIV-P1-165 section 13.
  it('Scenario: Agency packs name the client: "Prepared for Falcon Pay"', () => {
    renderPreview('Falcon Pay');
    expect(screen.getByText('Prepared for Falcon Pay')).toBeTruthy();
  });

  it('Scenario: Neutral copy for an in-house team: the hiring owner is named, with no client wording', () => {
    const { container } = renderPreview('Hassan Barakat');
    expect(screen.getByText(/^This is how the hiring owner will see this pack\./)).toBeTruthy();
    expect(container.querySelector('article header')?.textContent).toContain('Prepared for Hassan Barakat');
    expect(container.textContent).not.toMatch(/client/i);
  });

  it('neither a client nor a hiring owner: no "Prepared for" line', () => {
    renderPreview();
    expect(screen.queryByText(/^Prepared for/)).toBeNull();
  });

  it('Scenario: Branding: the header shows the workspace name and its mark', () => {
    const { container } = renderPreview();
    const header = container.querySelector('article header');
    expect(header?.textContent).toContain('Gulf Talent Partners');
    expect(header?.textContent).toContain('GT');
  });

  // SAFETY: mutation check: rendered "sara.alqahtani@example.com · +971 50 000 0001" under each name -> this test failed
  it('Scenario: No private data is shown, and Nothing leaves Credalent: no email, phone, file link, download or send', () => {
    const { container } = renderPreview();
    expect(container.textContent).not.toMatch(EMAIL);
    expect(container.textContent).not.toMatch(PHONE);
    // Only the hiring owner's choices, disabled: nothing here records, sends or downloads (AIV-P1-176).
    expect(screen.queryAllByRole('button').every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    // The only way out is back to the pack: no file, download, mail or share link.
    expect(screen.getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Back to the pack', `/app/jobs/${id(30)}/packs/${id(31)}`],
    ]);
  });
});

// AIV-P1-175: the top of the hiring owner's shortlist. The Background of its Gherkin: Meridian Talent, in-house
// "Senior AI Engineer" for Hassan Barakat, 5 competencies, 20 CVs read and 2 assessed, Sara and Arjun in the pack.
const COMPETENCIES = ['Retrieval', 'Evaluation', 'LLM application engineering', 'Production MLOps', 'Arabic NLP'].map(
  (name, i) => ({ competencyId: id(50 + i), name, weightPercent: 30 - i * 5, needed: 3 }),
);
/** [proven, claimed] per competency, in COMPETENCIES order; each needs 3. */
const levels = (...pairs: [number, number][]) =>
  pairs.map(([proven, claimed], i) => row(id(50 + i), COMPETENCIES[i]?.name ?? '', proven, claimed, 3));
const meridian: Preview = {
  workspace: 'Meridian Talent',
  name: 'Round 2 shortlist',
  job: 'Senior AI Engineer',
  preparedFor: 'Hassan Barakat',
  preparedAt: new Date('2026-11-29T08:00:00.000Z'),
  note: 'Sara and Arjun are both free next week.',
  decided: null,
  competencies: COMPETENCIES,
  counts: { cvsRead: 20, assessed: 2, asOf: new Date('2026-11-29T08:00:00.000Z') },
  members: [
    {
      candidateId: id(1),
      name: 'Sara Al Qahtani',
      backedScore: 16,
      upperBound: 41,
      // What the recruiter knows: never in a tile or the table.
      facts: {
        notice: 30,
        salary: { minMinor: 3_500_000, maxMinor: 4_500_000, currency: 'AED' },
        location: 'Dubai',
        languages: ['English', 'Arabic'],
        availability: 'Weekdays after 4 pm',
      },
      summary: { status: 'preparing' },
      levels: levels([1, 3], [1, 2], [0, 2], [0, 1], [0, 0]),
      questions: { status: 'not_suggested' },
      decision: null,
    },
    {
      candidateId: id(2),
      name: 'Arjun Menon',
      backedScore: 12,
      upperBound: 38,
      facts: null,
      summary: { status: 'preparing' },
      // "Claims never count as met": claimed at 4 and proven at 2 on LLM application engineering, which needs 3.
      levels: levels([0, 2], [0, 1], [2, 4], [0, 0], [0, 1]),
      questions: { status: 'not_suggested' },
      decision: null,
    },
  ],
};
const MERIDIAN: BrandingView = { name: 'Meridian Talent', logoSrc: null, accent: 'teal' };
const show = (p: Partial<Preview> = {}, share?: { sharedAt: Date; expiresAt: Date }) =>
  render(
    <IntlProvider {...intl}>
      {share ? (
        <PackPreview preview={{ ...meridian, ...p }} branding={MERIDIAN} share={share} />
      ) : (
        <PackPreview jobId={id(30)} packId={id(31)} preview={{ ...meridian, ...p }} branding={MERIDIAN} />
      )}
    </IntlProvider>,
  );
const tile = (label: string) => screen.getByText(label, { selector: 'p, h3' }).parentElement as HTMLElement;

describe('PackPreview: the top of the shortlist (AIV-P1-175)', () => {
  it('Scenario: Header and title block', () => {
    const { container } = show();
    const band = container.querySelector('article > div');
    expect(band?.className).toContain('bg-accent-teal');
    expect(band?.className).toContain('text-on-accent');
    expect(within(band as HTMLElement).getByRole('img', { name: 'Meridian Talent logo' }).textContent).toBe('MT');
    const header = within(container.querySelector('article header') as HTMLElement);
    expect(header.getByText('Meridian Talent')).toBeTruthy();
    expect(header.getByText('Prepared for Hassan Barakat')).toBeTruthy();
    expect(header.getByText('Prepared 29 Nov 2026 · Confidential')).toBeTruthy();
    expect(header.getByText('Not shared yet. The link and how long it works are set when you share.')).toBeTruthy();
    expect(screen.getByText('Shortlist · Senior AI Engineer')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Who should you interview?');
    const lead = screen.getByText(/^2 candidates, scored out of 100 against the 5 competencies you approved\./);
    expect(lead.textContent).toMatch(/Raw CVs stay with the recruiter\.$/);
  });

  it("Scenario: The shared link's header", () => {
    const { container } = show(
      {},
      {
        sharedAt: new Date('2026-12-01T08:00:00.000Z'),
        expiresAt: new Date('2026-12-15T08:00:00.000Z'),
      },
    );
    const header = within(container.querySelector('article header') as HTMLElement);
    expect(header.getByText('Shared 1 Dec 2026 · Confidential')).toBeTruthy();
    expect(header.getByText('Link works until 15 Dec 2026, for you only')).toBeTruthy();
    expect(header.queryByText(/^Prepared \d/)).toBeNull();
  });

  it('header variants: an agency job names its client; neither names no one', () => {
    show({ preparedFor: 'Falcon Pay' });
    expect(screen.getByText('Prepared for Falcon Pay')).toBeTruthy();
    cleanup();
    show({ preparedFor: null });
    expect(screen.queryByText(/^Prepared for/)).toBeNull();
  });

  it("Scenario: The recruiter's note, signed; no note, no card", () => {
    show();
    const note = screen.getByRole('region', { name: 'Recruiter’s note' });
    expect(within(note).getByText('Sara and Arjun are both free next week.')).toBeTruthy();
    expect(within(note).getByText('Your recruiter at Meridian Talent')).toBeTruthy();
    cleanup();
    show({ note: null });
    expect(screen.queryByRole('region', { name: 'Recruiter’s note' })).toBeNull();
  });

  // SAFETY: mutation check: removed the ValueBasis marker from "How this shortlist was formed" -> this test failed
  it('Scenario: Four tiles, each with its basis', () => {
    show();
    const tiles = within(screen.getByRole('region', { name: 'At a glance' }));
    const items = tiles.getAllByRole('listitem').filter((li) => li.parentElement?.parentElement?.tagName === 'SECTION');
    expect(items).toHaveLength(4);
    expect(tile('Top proven score').textContent).toBe('Top proven score16ObservedSara Al Qahtani, out of 100');
    expect(tile('Competencies met').textContent).toBe(
      'Competencies met0 of 5ObservedNo one is proven at the level needed yet',
    );
    expect(tile('Assessed in depth').textContent).toBe(
      'Assessed in depth2 of 20ObservedChosen from 20 CVs by the recruiter',
    );
    const formed = tile('How this shortlist was formed');
    expect(
      within(formed)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['CVs read 20', 'Assessed in depth 2', 'In this pack 2']);
    for (const item of items) expect(within(item).getByText('Observed')).toBeTruthy();
    // No amount, salary or contact detail: the recruiter's facts stay out of the tiles.
    const text = screen.getByRole('region', { name: 'At a glance' }).textContent ?? '';
    expect(text).not.toMatch(/AED|35,000|45,000|Dubai|Weekdays/);
    expect(text).not.toMatch(EMAIL);
    expect(text).not.toMatch(PHONE);
    expect(screen.getByText('Counts as of 29 Nov 2026.')).toBeTruthy();
  });

  it('Scenario: Side by side, with the numbers for every input method', async () => {
    show();
    const table = screen.getByRole('table', { name: 'Side by side, competency by competency' });
    const [head, ...rows] = within(table).getAllByRole('row');
    expect(
      within(head as HTMLElement)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Competency', 'Sara Al Qahtani', 'Arjun Menon']);
    expect(rows.map((r) => within(r).getByRole('rowheader').textContent)).toEqual([
      'Retrieval30% of the score · needs 3',
      'Evaluation25% of the score · needs 3',
      'LLM application engineering20% of the score · needs 3',
      'Production MLOps15% of the score · needs 3',
      'Arabic NLP10% of the score · needs 3',
    ]);
    const sentence = 'Proven 1 of 5. Up to 3 if claims hold. The job needs 3: 2 short.';
    const [saraRetrieval] = within(rows[0] as HTMLElement).getAllByRole('img');
    expect(saraRetrieval?.textContent).toBe('1 / 3');
    expect(saraRetrieval?.getAttribute('aria-label')).toBe(sentence);
    // Past "Back to the pack", Tab reaches the first bar; its sentence opens (tap: the shared Tooltip's own test).
    await userEvent.tab();
    await userEvent.tab();
    expect(document.activeElement).toBe(saraRetrieval);
    expect((await screen.findByRole('tooltip')).textContent).toBe(sentence);
    expect(screen.getByText(/^Proven by work Credalent inspected$/)).toBeTruthy();
    expect(screen.getByText('Still their word')).toBeTruthy();
    expect(screen.getByText('Level the job needs')).toBeTruthy();
    expect(
      screen.getByText(
        'Nobody is proven at the level needed on any competency yet. Sara comes closest on Retrieval and Evaluation.',
      ),
    ).toBeTruthy();
  });

  it('Scenario: Claims never count as met: Arjun claimed at 4, proven at 2, needing 3', () => {
    show();
    expect(tile('Competencies met').textContent).toContain('0 of 5');
    const line = screen.getByText(/^Nobody is proven at the level needed/);
    expect(line.textContent).not.toMatch(/Arjun/);
  });

  it('a competency met: the line names the leader and what they meet', () => {
    const [sara, arjun] = meridian.members as [Preview['members'][number], Preview['members'][number]];
    show({ members: [sara, { ...arjun, levels: levels([0, 2], [0, 1], [3, 4], [0, 0], [0, 1]) }] });
    expect(tile('Competencies met').textContent).toContain('1 of 5');
    expect(
      screen.getByText('Arjun is proven at the level needed on 1 of 5: LLM application engineering.'),
    ).toBeTruthy();
  });

  it('Scenario Outline: the pack has no members', () => {
    show({ members: [] });
    expect(screen.getByText('This pack has no candidates yet.')).toBeTruthy();
    const glance = within(screen.getByRole('region', { name: 'At a glance' }));
    expect(glance.getAllByText('Not yet available')).toHaveLength(4);
    expect(glance.queryByText('Observed')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it("Scenario Outline: every member's backed score is 0", () => {
    show({ members: meridian.members.map((m) => ({ ...m, backedScore: 0 })) });
    expect(tile('Top proven score').textContent).toBe(
      'Top proven score0ObservedNo one in this pack has inspected work yet. That is a gap to close, not a reason to pass.',
    );
  });

  // SAFETY: mutation check: a member with no levels was given the first member's levels in Cell -> this test failed
  it("Scenario Outline: Arjun's assessment was replaced after he joined", () => {
    const [sara, arjun] = meridian.members as [Preview['members'][number], Preview['members'][number]];
    show({ members: [sara, { ...arjun, levels: null }] });
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    // The cell names its member for the phone layout (AIV-P1-176), then "Not yet available".
    for (const r of rows) expect(within(r).getAllByRole('cell')[1]?.textContent).toBe('Arjun MenonNot yet available');
    expect(screen.getByText(/^Nobody is proven at the level needed/).textContent).not.toMatch(/Arjun/);
  });

  it('every assessment replaced: "Competencies met" is not yet available, never an observed 0', () => {
    // SAFETY: mutation check: dropped the members.some((m) => m.levels) guard in PackOverview -> this test failed
    show({ members: meridian.members.map((m) => ({ ...m, levels: null })) });
    expect(tile('Competencies met').textContent).not.toMatch(/0 of 5|Observed/);
  });
});

// AIV-P1-176: the candidate cards. The Background of its Gherkin: Meridian Talent's pack with Sara Al Qahtani (16, up to
// 41) and Arjun Menon (12, up to 38), Sara's facts as the recruiter gave them.
const cited = (text: string, itemId: string | null, label: string, quote: string, claim: boolean) => ({
  text,
  citations: [{ itemId, label, quote, claim }],
});
const READY: Preview['members'][number]['summary'] = {
  status: 'ready',
  summary: {
    strengths: [
      cited('Built the retrieval service end to end.', id(60), 'rag-service', 'authored 301 of 340 commits', false),
    ],
    risks: [cited('Evaluation rests on her CV.', id(61), 'CV', 'raised answer accuracy from 71% to 88%', true)],
    round1: null,
    recommendation: {
      action: 'advance',
      focus: 'Evaluation',
      citations: [{ itemId: null, label: 'Assessment', quote: 'Work meets the need', claim: false }],
    },
  },
};
const [SARA, ARJUN] = meridian.members as [Preview['members'][number], Preview['members'][number]];
const cards = (p: Partial<Preview> = {}) => {
  show({
    members: [
      { ...SARA, summary: READY },
      { ...ARJUN, summary: READY },
    ],
    ...p,
  });
  return within(screen.getByRole('region', { name: 'The candidates' }));
};
const column = (card: HTMLElement, title: string) =>
  within(card).getByText(title, { selector: 'span' }).parentElement as HTMLElement;

/** Sara's "Questions worth asking" with `questions` stored. */
const asked = (questions: Preview['members'][number]['questions']) => {
  cleanup();
  cards({ members: [{ ...SARA, summary: READY, questions }] });
  return column(screen.getByRole('region', { name: 'Sara Al Qahtani' }), 'Questions worth asking');
};
/** What the pack scores and ranks: identical with or without the recruiter's facts. */
const scored = () => ({
  scores: screen.getAllByRole('img', { name: /backed by evidence/ }).map((i) => i.getAttribute('aria-label')),
  glance: screen.getByRole('region', { name: 'At a glance' }).textContent,
  table: screen.getByRole('table').textContent,
  order: screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent),
});

describe('PackPreview: the candidate cards (AIV-P1-176)', () => {
  // SAFETY: mutation check: Sources showed a claim's quote through EvidenceHighlight (`shown.claim` read as false) -> this test failed
  it('Scenario: A card in proven-score order with cited, highlighted evidence', () => {
    const list = cards();
    expect(list.getByText('In order of proven score. A claim counts zero until someone can inspect it.')).toBeTruthy();
    const [sara, arjun] = list.getAllByRole('region');
    if (!sara || !arjun) throw new Error('two cards');
    expect(sara.textContent).toMatch(/^1Sara Al QahtaniHighest proven score in this pack/);
    expect(
      within(sara).getByRole('img', { name: '16 of 100 backed by evidence · up to 41 if claims hold' }),
    ).toBeTruthy();
    expect(arjun.textContent).toMatch(/^2Arjun Menon4 below Sara Al Qahtani/);
    const proven = column(sara, 'Proven by their work');
    expect(within(sara).getByRole('list', { name: 'Proven by their work' }).textContent).toBe(
      'Built the retrieval service end to end. [1]',
    );
    expect(within(proven).getByText('authored 301 of 340 commits').closest('mark')?.className).toMatch(/\bbg-hl\b/);
    expect(within(proven).getByText('Source: rag-service')).toBeTruthy();
    const word = column(sara, 'Still their word: test in the interview');
    expect(word.querySelector('mark')).toBeNull();
    expect(within(word).getByText('raised answer accuracy from 71% to 88%').closest('mark')).toBeNull();
    expect(within(word).getAllByText('Claim, not yet shown in work').length).toBeGreaterThan(0);
    // No source is a link, and no contact detail, CV or evidence file is shown.
    expect(within(sara).queryAllByRole('link')).toEqual([]);
    const text = screen.getByRole('region', { name: 'The candidates' }).textContent ?? '';
    expect(text).not.toMatch(EMAIL);
    expect(text).not.toMatch(PHONE);
  });

  it('Scenario Outline: Questions worth asking, in each state; nothing asks a model', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const suggested = asked({
      status: 'suggested',
      questions: [
        { text: 'Walk me through how you measured answer accuracy.', sources: ['CV, page 1'] },
        { text: 'Which evaluation set did you build?', sources: [null] },
      ],
    });
    expect(
      within(suggested)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Walk me through how you measured answer accuracy.Source: CV, page 1',
      "Which evaluation set did you build?Source: the job's scoring guide",
    ]);
    expect(within(suggested).queryAllByRole('link')).toEqual([]);
    expect(asked({ status: 'not_suggested' }).textContent).toContain('No questions suggested yet.');
    expect(asked({ status: 'stale' }).textContent).toContain('Questions are being updated for the latest evidence.');
    expect(asked({ status: 'no_gaps' }).textContent).toContain('Nothing here needs testing live.');
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  // SAFETY: mutation check: the card's backed score added 1 when a salary was given -> this test failed
  it('Scenario: What the recruiter knows, labelled as not checked, and never in a score, rank, tile or table', () => {
    const list = cards();
    const sara = list.getByRole('region', { name: 'Sara Al Qahtani' });
    const box = within(sara).getByText('From the recruiter · not checked by Credalent').parentElement as HTMLElement;
    expect(
      within(box)
        .getAllByRole('definition')
        // Intl puts a no-break space between the currency and the amount.
        .map((dd) => dd.parentElement?.textContent?.replaceAll('\u00a0', ' ')),
    ).toEqual([
      'Notice period 30 days',
      'Salary expectation AED 35,000 to 45,000 a month',
      'Location Dubai',
      'Languages English, Arabic',
      'Free for interview Weekdays after 4 pm',
    ]);
    const arjun = list.getByRole('region', { name: 'Arjun Menon' });
    expect(within(arjun).getByText('Nothing added by the recruiter yet.')).toBeTruthy();
    // The same pack with no facts at all reads the same everywhere but the box.
    const withFacts = scored();
    cleanup();
    cards({
      members: [
        { ...SARA, summary: READY, facts: null },
        { ...ARJUN, summary: READY },
      ],
    });
    expect(scored()).toEqual(withFacts);
  });

  it('a field not given reads "Not given"; no notice reads "Available now"', () => {
    cards({
      members: [{ ...SARA, facts: { notice: 0, salary: null, location: null, languages: [], availability: null } }],
    });
    const box = within(screen.getByRole('region', { name: 'Sara Al Qahtani' })).getByText(
      'From the recruiter · not checked by Credalent',
    ).parentElement as HTMLElement;
    expect(box.textContent).toContain('Notice period Available now');
    expect(within(box).getAllByText('Not given')).toHaveLength(4);
  });

  // SAFETY: mutation check: gave the Interview button onClick={() => fetch('/api/decisions')} and dropped disabled -> this test failed
  it('Scenario: The choice is shown but records nothing in the preview', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    cards();
    for (const name of ['Sara Al Qahtani', 'Arjun Menon']) {
      const card = within(screen.getByRole('region', { name }));
      const group = card.getByRole('group', { name: `The hiring owner’s choice for ${name}` });
      for (const label of ['Interview', 'Hold', 'Pass']) {
        const button = within(group).getByRole('button', { name: label }) as HTMLButtonElement;
        expect(button.disabled).toBe(true);
        // No handler at all: nothing could record a choice even if the button were enabled.
        const props = Object.entries(button).find(([k]) => k.startsWith('__reactProps'))?.[1] as object;
        expect(Object.keys(props).filter((k) => /^on[A-Z]/.test(k))).toEqual([]);
        await userEvent.click(button);
      }
      const note = within(group).getByRole('textbox', { name: 'Note for the recruiter (optional)' });
      expect((note as HTMLTextAreaElement).disabled).toBe(true);
      expect(group.getAttribute('aria-describedby')).toBeTruthy();
      expect(card.getByText('The hiring owner chooses here. Nothing is recorded in this preview.').id).toBe(
        group.getAttribute('aria-describedby'),
      );
    }
    // The keyboard never reaches them: Tab goes from "Back to the pack" to the table's first bar.
    await userEvent.tab();
    expect(document.activeElement?.textContent).toBe('Back to the pack');
    await userEvent.tab();
    expect(document.activeElement).toBe(within(screen.getByRole('table')).getAllByRole('img')[0]);
    await userEvent.keyboard('{Enter}');
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  // SAFETY: mutation check: passed a backed score of 0 the summary's strengths unchanged -> this test failed
  it('Scenario: Thin evidence is a gap, never a reason to pass', () => {
    const list = cards({
      members: [
        { ...SARA, summary: READY },
        { ...ARJUN, backedScore: 0, summary: READY },
      ],
    });
    const arjun = list.getByRole('region', { name: 'Arjun Menon' });
    const proven = column(arjun, 'Proven by their work');
    expect(proven.textContent).toBe('Proven by their workNo inspected work yet. A gap to close, not a reason to pass.');
    expect(proven.querySelector('mark')).toBeNull();
    expect(list.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual([
      'Sara Al Qahtani',
      'Arjun Menon',
    ]);
  });

  // SAFETY: mutation check: passed noStrengths "No inspected work yet…" whatever the backed score -> this test failed
  it('a backed score above 0 with no strengths stated never reads "No inspected work yet"', () => {
    const none = { ...READY.summary, strengths: [] };
    const list = cards({
      members: [{ ...SARA, backedScore: 40, summary: { status: 'ready', summary: none } }],
    });
    const proven = column(list.getByRole('region', { name: 'Sara Al Qahtani' }), 'Proven by their work');
    expect(proven.textContent).toBe('Proven by their workNone stated in this summary.');
  });

  it('Scenario Outline: Summary states: preparing in a live region; unavailable with the competencies met and short', () => {
    const list = cards({
      members: [
        { ...SARA, summary: { status: 'preparing' } },
        {
          ...ARJUN,
          summary: {
            status: 'unavailable',
            strengths: [row(id(50), 'Retrieval', 3, 3, 3)],
            risks: [row(id(51), 'Evaluation', 1, 3, 3)],
          },
        },
      ],
    });
    const sara = list.getByRole('region', { name: 'Sara Al Qahtani' });
    expect(within(sara).getByRole('status').textContent).toBe('Preparing summary');
    const arjun = list.getByRole('region', { name: 'Arjun Menon' });
    expect(within(arjun).getByText('Summary unavailable')).toBeTruthy();
    expect(within(arjun).getByRole('list', { name: 'Proven by their work' }).textContent).toContain('Retrieval');
    expect(within(arjun).getByRole('list', { name: 'Still their word: test in the interview' }).textContent).toContain(
      'Evaluation',
    );
    expect(within(arjun).getByText('Questions worth asking')).toBeTruthy();
  });

  it('print and phone: the cards are never split, and the choices are left out of the printout', () => {
    cards();
    for (const card of screen.getByRole('region', { name: 'The candidates' }).querySelectorAll('section'))
      expect(card.className).toContain('break-inside-avoid');
    for (const group of screen.getAllByRole('group', { name: /^The hiring owner’s choice for / }))
      expect(group.className).toContain('print:hidden');
  });
});
