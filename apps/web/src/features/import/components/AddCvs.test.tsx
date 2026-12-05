// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Route } from 'next';
import type { ComponentProps } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AddCvsView } from '../domain/addCvs.ts';
import { AddCvs } from './AddCvs.tsx';

// AIV-P1-267: Add CVs in Simple mode (board S.2) from plain props, with the board's figures. The figures themselves are
// unit-tested in domain/addCvs.test.ts. Synthetic cast only (docs/00-product/personas.md).
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const upload: AddCvsProps['upload'] = {
  open: false,
  onOpenChange: () => {},
  source: '',
  onSourceChange: () => {},
  accept: '.pdf,.docx',
  onSelectCvs: () => {},
  rows: [],
  over: 0,
  readyCount: 0,
  unsavedCount: 0,
  failedCount: 0,
  check: { files: 0, people: 0, merged: 0, submitted: 0, repeats: new Set() },
  checking: false,
  checkError: null,
  onRemove: () => {},
  onRetry: () => {},
  jobTitle: 'QA Automation Engineer',
  confirmed: false,
  onConfirmedChange: () => {},
  canSubmit: false,
  pending: false,
  result: null,
  failure: null,
  onSubmit: () => {},
  rankingHref: null,
  sheetHref: '/app/jobs/j1/import/sheet',
};
type AddCvsProps = ComponentProps<typeof AddCvs>;

const base: AddCvsView = {
  stage: 'empty',
  awaitingRubric: false,
  skills: 11,
  received: 0,
  assessed: 0,
  percentDone: 0,
  needLook: 0,
  justScored: [],
  done: null,
  batch: null,
};
const reading: AddCvsView = {
  ...base,
  stage: 'reading',
  received: 21,
  assessed: 13,
  percentDone: 62,
  justScored: [
    ['Tarek Mansour', 57],
    ['Sneha Kulkarni', 56],
    ['Hala Saleh', 55],
    ['Omar Al Suwaidi', 50],
    ['Kristine Dela Cruz', 50],
  ].map(([name, match]) => ({ id: `a-${name}`, name: String(name), match: Number(match) })),
};
const done: AddCvsView = {
  ...reading,
  stage: 'done',
  assessed: 21,
  percentDone: 100,
  done: {
    took: { unit: 'minute', value: 3 },
    buckets: { interview: 3, verifyFirst: 2, maybe: 6, moreEvidence: 10 },
    best: { name: 'Priya Nair', match: 82 },
  },
};
const hrefs = {
  results: '/app/jobs/j1/candidates' as Route,
  sheet: '/app/jobs/j1/import/sheet' as Route,
  inbox: '/app/inbox?view=needsLook' as Route,
  rubric: '/app/jobs/j1/rubric' as Route,
};

const show = (view: AddCvsView, props: Partial<AddCvsProps> = {}) =>
  render(
    <IntlProvider {...intl}>
      <AddCvs
        view={view}
        jobTitle="QA Automation Engineer"
        client="Falcon Pay"
        hrefs={hrefs}
        onFiles={() => {}}
        upload={upload}
        {...props}
      />
    </IntlProvider>,
  );

describe('Add CVs in Simple mode (AIV-P1-267)', () => {
  it('Scenario Outline: no CV yet: only the drop zone and "What happens to each CV"', () => {
    show(base);
    expect(screen.getByText('QA Automation Engineer · Falcon Pay. Drop them in, we do the rest.')).toBeTruthy();
    expect(screen.getByText('Drop all the CVs here')).toBeTruthy();
    expect(screen.getByText('PDF or Word, as many as you have.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Choose files' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'What happens to each CV' })).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '1Read against the 11 skills of this job',
      '2Links to work opened and checked',
      '3Duplicates merged or flagged for you',
      '4One match number and one suggestion',
    ]);
    expect(screen.queryByText(/Just scored|Reading|Done\./)).toBeNull();
  });

  it('Scenario: Board tiles that are not built are not shown', () => {
    for (const view of [base, reading, done]) {
      show(view);
      expect(screen.queryByText(/From your ATS|Forward by email|Use the 21 sample CVs|Keep it open/)).toBeNull();
      cleanup();
    }
  });

  it('Scenario: Drop CVs: dropped files and chosen files both go to the Add CVs dialog', async () => {
    const onFiles = vi.fn();
    show(base, { onFiles });
    const cv = new File(['%PDF'], 'cv-sample-1.pdf', { type: 'application/pdf' });
    fireEvent.drop(screen.getByText('Drop all the CVs here').parentElement as HTMLElement, {
      dataTransfer: { files: [cv] },
    });
    expect(onFiles).toHaveBeenCalledWith([cv]);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input?.accept).toBe('.pdf,.docx');
    const picker = vi.spyOn(input as HTMLInputElement, 'click');
    screen.getByRole('button', { name: 'Choose files' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(picker).toHaveBeenCalled();
  });

  it('Scenario: watch progress: "Reading 21 CVs…", "13 done", announced politely, and the latest five', () => {
    show(reading);
    expect(screen.getByRole('img', { name: '62% done' })).toBeTruthy();
    const status = screen.getByText('Reading 21 CVs…').closest('output');
    expect(status?.textContent).toBe('Reading 21 CVs…13 done');
    const scored = screen.getByRole('region', { name: 'Just scored' });
    expect([...scored.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Tarek Mansour57%',
      'Sneha Kulkarni56%',
      'Hala Saleh55%',
      'Omar Al Suwaidi50%',
      'Kristine Dela Cruz50%',
    ]);
    expect(screen.queryByText('Drop all the CVs here')).toBeNull();
  });

  it('Scenario: CVs that need a person go to the inbox', () => {
    show({ ...reading, needLook: 2 });
    expect(screen.getByRole('link', { name: '2 need a look' }).getAttribute('href')).toBe('/app/inbox?view=needsLook');
  });

  it('Scenario: The done summary counts the suggestions and decides nothing', () => {
    show(done);
    expect(screen.getByText('Done. 21 CVs in 3 minutes.').parentElement?.textContent).toContain('Observed');
    expect(screen.getByRole('img', { name: 'Suggestions across 21 candidates' })).toBeTruthy();
    for (const word of ['Interview 3', 'Verify first 2', 'Maybe 6', 'Needs more evidence 10'])
      expect(screen.getByText(word)).toBeTruthy();
    expect(screen.getByText('Ready to interview').parentElement?.textContent).toContain('3');
    expect(screen.getByText('82%')).toBeTruthy();
    expect(screen.getByText('Priya Nair')).toBeTruthy();
    // Every figure says it is observed (AGENTS.md 1.7).
    expect(screen.getAllByText('Observed')).toHaveLength(4);
    expect(screen.getByRole('link', { name: 'See the results' }).getAttribute('href')).toBe('/app/jobs/j1/candidates');
    expect(screen.getByRole('button', { name: 'Add more CVs' })).toBeTruthy();
    // Nothing on the page contacts, moves or rejects anyone: one link and one button only, besides the inbox link.
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Add more CVs']);
  });

  it('Scenario Outline: the scoring guide is not approved: CVs are taken in and scoring waits for it', () => {
    show({ ...base, stage: 'waiting', awaitingRubric: true, skills: null, received: 4 });
    expect(
      screen.getByText('CVs are taken in now. Scoring starts once the scoring guide is approved.').parentElement
        ?.textContent,
    ).toContain('4 CVs are in.');
    expect(screen.getByRole('link', { name: 'Open the scoring guide' }).getAttribute('href')).toBe(
      '/app/jobs/j1/rubric',
    );
    expect(screen.getByText('Read against the skills of this job')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Choose files' })).toBeTruthy();
  });

  // Reviewer finding on #998: after a save the page moves to its progress and "Choose files" is gone.
  it('closing the dialog with no "Choose files" on the page puts focus on the heading, not the page body', async () => {
    const { rerender } = show(reading, { upload: { ...upload, open: true } });
    rerender(
      <IntlProvider {...intl}>
        <AddCvs
          view={reading}
          jobTitle="QA Automation Engineer"
          client="Falcon Pay"
          hrefs={hrefs}
          onFiles={() => {}}
          upload={upload}
        />
      </IntlProvider>,
    );
    // Radix returns focus on a timer after the dialog unmounts.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: 'Add CVs' })),
    );
  });

  it('with no client, the intro names the job alone', () => {
    show(base, { client: null });
    expect(screen.getByText('QA Automation Engineer. Drop them in, we do the rest.')).toBeTruthy();
  });

  it('the progress bar stops moving under reduced motion', () => {
    show(reading);
    const bar = document.querySelector('[style*="width: 62%"]');
    expect(bar?.className).toContain('motion-reduce:transition-none');
  });

  describe('AIV-P1-284: the newest save is summed up by the duplicate rule of the results page', () => {
    it('Scenario: The summary names possible matches in the workspace, with the way to the results page', () => {
      show({ ...done, batch: { people: 20, merged: 0, matched: 3 } });
      const line = screen.getByText(/^20 people · 0 merged in this batch/);
      expect(line.textContent).toBe(
        '20 people · 0 merged in this batch · 3 may be people already in this workspace: check on the results page',
      );
      expect(screen.getByRole('link', { name: 'check on the results page' }).getAttribute('href')).toBe(hrefs.results);
    });

    it('with no possible match the line has no "may be" clause; merged CVs are counted', () => {
      show({ ...reading, batch: { people: 1, merged: 2, matched: 0 } });
      expect(screen.getByText('1 person · 2 merged in this batch')).toBeTruthy();
      expect(screen.queryByText(/may be people/)).toBeNull();
    });

    it('one match reads "1 may be a person already in this workspace"', () => {
      show({ ...done, batch: { people: 4, merged: 0, matched: 1 } });
      expect(screen.getByText(/^4 people/).textContent).toBe(
        '4 people · 0 merged in this batch · 1 may be a person already in this workspace: check on the results page',
      );
    });

    it('no save yet, or no CV on the job: no line', () => {
      show(reading);
      expect(screen.queryByText(/merged in this batch/)).toBeNull();
      cleanup();
      show({ ...base, batch: { people: 1, merged: 0, matched: 0 } });
      expect(screen.queryByText(/merged in this batch/)).toBeNull();
    });
  });
});
