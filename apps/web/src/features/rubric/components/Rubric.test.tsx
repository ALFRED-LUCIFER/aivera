// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Rubric, type RubricState } from './Rubric.tsx';

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const show = (state: RubricState) =>
  render(
    <IntlProvider {...intl}>
      <Rubric state={state} />
    </IntlProvider>,
  );

describe('Scenario: Loading and error', () => {
  it('a slow request shows a table skeleton', () => {
    show({ status: 'loading' });
    expect(screen.getByRole('table', { name: 'Agreed competencies' }).getAttribute('aria-busy')).toBe('true');
  });

  it('the scoring guide request fails: "We could not load this scoring guide. Try again." and a retry', async () => {
    const onRetry = vi.fn();
    show({ status: 'error', onRetry });
    expect(screen.getByRole('alert').textContent).toBe('We could not load this scoring guide. Try again.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe('A job with no scoring guide', () => {
  it('says so, with no weights total', () => {
    show({
      status: 'ready',
      rubric: {
        shown: null,
        history: [],
        edit: null,
        review: null,
        approvable: null,
        approvedCompetencies: 0,
        codeAnchors: {},
      },
    });
    expect(screen.getByText('No scoring guide yet.')).toBeTruthy();
    expect(screen.queryByText(/Weights total/)).toBeNull();
  });
});

// AIV-P1-165: "Levels and Mandatory are explained where they appear", "Scoring definitions are behind a toggle".
describe('A rubric read on its page', () => {
  const rubric = {
    shown: {
      version: 1,
      successStatement: '',
      competencies: [
        {
          name: 'Cost and reliability',
          evidenceExpected: 'Numbers on latency and cost',
          weightPercent: 100,
          levelNeeded: 2,
          type: 'mandatory' as const,
          origin: 'from_description' as const,
        },
      ],
    },
    history: [],
    edit: null,
    review: null,
    approvable: null,
    approvedCompetencies: 0,
    codeAnchors: {},
  };

  it('each level has its one-line meaning beside it, and Mandatory is said never to reject', () => {
    show({ status: 'ready', rubric });
    const cell = screen.getByRole('cell', { name: /Level 2 of 5/ });
    expect(cell.textContent).toBe('Level 2 of 5Does routine tasks alone.');
    expect(screen.getByText(/^Mandatory never rejects anyone automatically\./)).toBeTruthy();
  });

  it('the scoring definitions are collapsed under "Show scoring definitions"', async () => {
    show({ status: 'ready', rubric });
    const toggle = screen.getByText('Show scoring definitions');
    const details = toggle.closest('details');
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain('Stated, with nothing to inspect. Counts as zero.');
    await userEvent.click(toggle);
    expect(details?.open).toBe(true);
  });
});

const competency = (name: string) => ({
  name,
  evidenceExpected: 'Evidence',
  weightPercent: 50,
  levelNeeded: 3,
  type: 'mandatory' as const,
  origin: 'added_by_recruiter' as const,
});

// AIV-P1-190: "The rubric shows the anchors", "A competency without anchors shows nothing new".
describe('Code anchors on a rubric competency', () => {
  const rubric = {
    shown: {
      version: 2,
      successStatement: '',
      competencies: [competency('Test automation design'), competency('Stakeholder communication')],
    },
    history: [],
    edit: null,
    review: null,
    approvable: null,
    approvedCompetencies: 2,
    codeAnchors: {
      2: {
        'Test automation design': {
          1: ['Tests only check that a page loads or a call returns', 'fixed sleeps instead of waits on a condition'],
          3: ['Assertions on behaviour'],
          5: ['Edge and failure cases covered'],
        },
      },
    },
  };

  it('only the anchored competency has the disclosure, closed, and each level reads as one line', async () => {
    show({ status: 'ready', rubric });
    const [toggle, ...others] = screen.getAllByText('What each level looks like in code');
    expect(others).toEqual([]);
    expect(toggle?.closest('tr')?.textContent).toContain('Test automation design');
    const details = toggle?.closest('details');
    expect(details?.open).toBe(false);
    await userEvent.click(toggle as HTMLElement);
    expect(details?.open).toBe(true);
    expect(details?.textContent).toContain(
      'Level 1Tests only check that a page loads or a call returns; fixed sleeps instead of waits on a condition.',
    );
    expect(details?.textContent).toContain('Level 5Edge and failure cases covered.');
  });
});
