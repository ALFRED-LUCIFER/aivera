// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { radarShape, type NeedRow } from '../domain/needs.ts';
import { AgainstNeed } from './AgainstNeed.tsx';

// AIV-P1-044: the ticket's scenarios on Sara as the Candidate artboard draws her; the e2e seed gives her other levels.
// Synthetic cast only (docs/00-product/personas.md).
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const rows = (levels: [name: string, proven: number, claimed: number, needed: number][]): NeedRow[] =>
  levels.map(([name, proven, claimed, needed]) => ({ competencyId: name, name, proven, claimed, needed }));
const SARA = rows([
  ['LLM systems in production', 5, 5, 4],
  ['Retrieval and evaluation', 5, 5, 4],
  ['Python service engineering', 3, 4, 3],
  ['Product judgement', 3, 4, 3],
  ['Cost and reliability', 1, 4, 2],
  ['Arabic and bilingual NLP', 0, 4, 2],
]);
const show = (needs: NeedRow[]) =>
  render(
    <IntlProvider {...intl}>
      <AgainstNeed rows={needs} />
    </IntlProvider>,
  );
const rowOf = (name: string) => {
  const row = screen.getAllByRole('listitem').find((li) => li.textContent.startsWith(name));
  if (!row) throw new Error(`no row for ${name}`);
  return row;
};

// AIV-P1-257 "A needed-level row says 'Not inspected yet' only when nothing was inspected".
const QA = (inspected: boolean[]): NeedRow[] =>
  rows([
    ['Test automation frameworks', 0, 4, 4],
    ['API and contract testing', 0, 0, 3],
    ['CI pipeline ownership', 1, 1, 3],
    ['Performance testing', 0, 2, 3],
  ]).map((row, i) => ({ ...row, inspected: inspected[i] ?? true }));
const chipOf = (name: string) => rowOf(name).firstElementChild?.lastElementChild as HTMLElement;
/** What must not change with the wording: the count, every bar's text and the footnote. */
const read = () => ({
  heading: screen.getByRole('heading', { level: 3 }).textContent,
  bars: screen.getAllByRole('img').map((img) => img.getAttribute('aria-label')),
  footnote: screen.getByText(/^Solid is proven/).textContent,
});

describe('Feature: Against what the job needs', () => {
  it.each([
    ['LLM systems in production', 'Proven 5 of 5 · job needs 4', 'Above the needed level'],
    ['Python service engineering', 'Proven 3 of 5 · job needs 3', 'At the needed level'],
    ['Cost and reliability', 'Proven 1 of 5 · job needs 2', '1 short, claimed'],
    ['Arabic and bilingual NLP', 'Proven 0 of 5 · job needs 2', '2 short, claimed'],
  ])("Scenario Outline: Sara's competencies: %s shows %s and %s", (name, line, verdict) => {
    show(SARA);
    expect(rowOf(name).textContent).toBe(name + line + verdict);
  });

  it('Scenario: Summary count, with the legend, the intro and the footnote', () => {
    show(SARA);
    const section = screen.getByRole('region', { name: 'Against what the job needs' });
    expect(within(section).getByRole('heading', { level: 3 }).textContent).toBe(
      'At the needed level on 4 of 6 competencies',
    );
    expect(
      within(section).getByText(
        'Each competency (a skill or knowledge the job needs) is judged against the level this job needs, set in the scoring guide. Where the proven shape falls inside the needed one, there is a gap.',
      ),
    ).toBeTruthy();
    for (const legend of ['Proven by evidence', 'Claimed', 'What the job needs'])
      expect(within(section).getByText(legend, { exact: true })).toBeTruthy();
    expect(
      within(section).getByText(
        'Solid is proven, striped is claimed, and the tall line is the level the job needs. The two gaps would close if their claims hold.',
      ),
    ).toBeTruthy();
  });

  it('Scenario: Screen reader text: every bar and the radar have a text equivalent that names the competency', () => {
    show(SARA);
    const radar = screen.getByRole('group', { name: /^Radar of 6 competencies/ }).getAttribute('aria-label');
    const bars = screen
      .getAllByRole('img')
      .filter((img) => img.tagName === 'SPAN')
      .map((img) => img.getAttribute('aria-label'));
    expect(bars).toEqual([
      'LLM systems in production: proven 5, claimed 5, job needs 4',
      'Retrieval and evaluation: proven 5, claimed 5, job needs 4',
      'Python service engineering: proven 3, claimed 4, job needs 3',
      'Product judgement: proven 3, claimed 4, job needs 3',
      'Cost and reliability: proven 1, claimed 4, job needs 2',
      'Arabic and bilingual NLP: proven 0, claimed 4, job needs 2',
    ]);
    expect(radar).toBe(`Radar of 6 competencies. ${bars.join('; ')}`);
  });

  it('Scenario: A gap with no claim reads "2 short", and the footnote promises nothing', () => {
    show(rows([['Cost and reliability', 1, 1, 3]]));
    expect(rowOf('Cost and reliability').textContent).toBe('Cost and reliabilityProven 1 of 5 · job needs 32 short');
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('At the needed level on 0 of 1 competency');
    expect(screen.queryByText(/would close/)).toBeNull();
    // Fewer than three competencies enclose no shape: no radar, no legend, no "proven shape" sentence.
    expect(screen.getAllByRole('img')).toHaveLength(1);
    expect(screen.queryByText('Proven by evidence')).toBeNull();
    expect(screen.queryByText(/proven shape/)).toBeNull();
  });

  // SAFETY: mutation check: `row.inspected === false ?` -> `row.proven === 0 ?` (the label applied whenever proven is
  // 0) -> the "Performance testing" row failed (a work sample at level 0 read "Not inspected yet · claimed")
  it.each([
    ['Test automation frameworks', 'Not inspected yet · claimed', 'text-text-2'],
    ['API and contract testing', 'Not inspected yet', 'text-text-2'],
    ['CI pipeline ownership', '2 short', 'text-warn-text'],
    ['Performance testing', '3 short, partly claimed', 'text-warn-text'],
  ])('Scenario Outline: %s reads "%s", with an icon and its tone', (name, verdict, tone) => {
    show(QA([false, false, true, true]));
    const chip = chipOf(name);
    expect(chip.textContent).toBe(verdict);
    expect(chip.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(chip.className.split(' ')).toContain(tone);
  });

  it('Scenario: The counts do not change: 0 of 4, the bars and the footnote read as with "N short"', () => {
    show(QA([true, true, true, true]));
    const before = read();
    cleanup();
    show(QA([false, false, true, true]));
    expect(read()).toEqual(before);
    expect(before.heading).toBe('At the needed level on 0 of 4 competencies');
    expect(before.footnote).toContain('1 of the 4 gaps would close if their claims hold.');
  });

  it('says how many gaps would close when only some claims reach the need', () => {
    show(
      rows([
        ['Cost and reliability', 1, 4, 2],
        ['Arabic and bilingual NLP', 0, 1, 2],
        ['Product judgement', 3, 3, 3],
      ]),
    );
    expect(screen.getByText(/would close/).textContent).toContain('1 of the 2 gaps would close if their claims hold.');
  });

  it('the radar breaks a long competency name over two lines on its axis and keeps it whole in its row', () => {
    show(SARA);
    const radar = screen.getByRole('group', { name: /^Radar of/ });
    const label = [...radar.querySelectorAll('text')].find((text) => text.textContent.startsWith('Python'));
    // AIV-P1-165 §11: every word is on the axis, never cut off at the chart's edge.
    expect([...(label?.querySelectorAll('tspan') ?? [])].map((line) => line.textContent)).toEqual([
      'Python service',
      'engineering',
    ]);
    expect(rowOf('Python service engineering')).toBeTruthy();
  });

  // AIV-P1-172 "Axis labels give the full name": each label is a tab stop with a title and accessible name in full.
  it('Scenario: Axis labels give the full name, focusable, and the radar names every competency in full', () => {
    const long = rows([
      ['LLM system deployment and reliability', 1, 3, 4],
      ['Cloud infrastructure management', 2, 2, 3],
      ['Retrieval and search', 0, 0, 2],
    ]);
    show(long);
    const radar = screen.getByRole('group', { name: /^Radar of 3 competencies/ });
    const label = within(radar).getByRole('img', { name: 'LLM system deployment and reliability' });
    expect(label.getAttribute('tabindex')).toBe('0');
    expect(label.querySelector('title')?.textContent).toBe('LLM system deployment and reliability');
    expect([...label.querySelectorAll('tspan')].map((line) => line.textContent)).toEqual([
      'LLM system',
      'deployment and',
      'reliability',
    ]);
    expect(radar.textContent).not.toContain('…');
    for (const { name } of long) expect(radar.getAttribute('aria-label')).toContain(name);
  });

  // AIV-P1-172 "The claimed outline is a whole shape".
  it('Scenario: The claimed outline is one closed shape through max(proven, claimed), with a dot where a claim is above', () => {
    const sara = rows(
      [1, 2, 0, 3, 1, 2].map((proven, i) => [`Competency ${i + 1}`, proven, [3, 2, 0, 3, 4, 2][i] ?? 0, 3]),
    );
    show(sara);
    const radar = screen.getByRole('group', { name: /^Radar of/ });
    const claimed = radar.querySelector('polygon[stroke-dasharray]');
    expect(claimed?.getAttribute('points')).toBe(radarShape([3, 2, 0, 3, 4, 2]));
    // Claims above proven on the first and fifth axes only.
    expect([...radar.querySelectorAll('circle')].map((c) => `${c.getAttribute('cx')},${c.getAttribute('cy')}`)).toEqual(
      [radarShape([3, 0, 0, 0, 0, 0]).split(' ')[0], radarShape([0, 0, 0, 0, 4, 0]).split(' ')[4]],
    );
  });
});
