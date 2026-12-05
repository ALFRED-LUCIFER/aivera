// @vitest-environment jsdom
import type { JobHeader as Header, RubricVersion } from '@credalent/jobs';
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { jobHeaderView, type JobPage } from '../domain/jobHeader.ts';
import { JobHeader } from './JobHeader.tsx';

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const version = (n: number, status: RubricVersion['status']) => ({ version: n, status }) as RubricVersion;
const header = (title: string, approved: RubricVersion | null, latest: RubricVersion) =>
  ({
    job: { id: 'j1', title, team: 'Engineering', location: 'DIFC, Dubai', stage: 'open' },
    approved,
    latest,
    publicSlug: null,
  }) as unknown as Header;
const qa = header('QA Automation Engineer', version(1, 'approved'), version(1, 'approved'));

const show = (
  client: string | null,
  { h = qa, imported = 11, assessed = 10, submitted = 0, current = 'candidates' as JobPage } = {},
) =>
  render(
    <IntlProvider {...intl}>
      <JobHeader
        view={jobHeaderView(h, 'Head of Engineering', assessed, null, imported, false, client, submitted)}
        current={current}
      />
    </IntlProvider>,
  );
const steps = () => within(screen.getByRole('navigation', { name: 'Stages of this job' })).getAllByRole('link');
/** What is drawn: the link's text without its visually hidden state. */
const drawn = (link: HTMLElement) =>
  [...link.childNodes]
    .filter((n) => !(n instanceof HTMLElement && n.className === 'sr-only'))
    .map((n) => n.textContent);

describe('JobHeader (AIV-P1-100, AIV-P1-255)', () => {
  it('QA Automation Engineer: seven steps in order, one line each, Ranking current with its number 4', () => {
    show(null);
    const links = steps();
    // textContent is the accessible name here: the number and the tick are aria-hidden.
    expect(links.map((l) => l.textContent)).toEqual([
      'Scoring guide Done',
      'Candidates · 11 Done',
      'Evidence · 10 assessed Done',
      '4Ranking Done',
      'Calibrate Not started',
      'Interviews Not started',
      'Decision Not started',
    ]);
    expect(links.map(drawn)).toEqual([
      ['', 'Scoring guide'],
      ['', 'Candidates · 11'],
      ['', 'Evidence · 10 assessed'],
      ['4', 'Ranking'],
      ['', 'Calibrate'],
      ['', 'Interviews'],
      ['', 'Decision'],
    ]);
    // A done step that is not the current one draws a tick; the others a number or an empty ring.
    expect(links.map((l) => l.querySelectorAll('svg').length)).toEqual([1, 1, 1, 0, 0, 0, 0]);
    expect(links.every((l) => l.querySelector('[aria-hidden="true"]'))).toBe(true);
    expect(links.map((l) => l.getAttribute('href'))).toEqual(
      ['rubric', 'import', 'evidence', 'candidates', 'calibrate', 'interviews', 'pack'].map((p) => `/app/jobs/j1/${p}`),
    );
    expect(links.filter((l) => l.getAttribute('aria-current') === 'page')).toEqual([links[3]]);
    // The scoring guide's state is the header's chip, not a line in the step bar.
    expect(screen.getByRole('navigation', { name: 'Stages of this job' }).textContent).not.toMatch(/version/i);
    expect(screen.getByText('Approved')).toBeTruthy();
  });

  it('a submitted scorecard is counted on Interviews', () => {
    show(null, { submitted: 1 });
    expect(steps()[5]?.textContent).toBe('Interviews · 1 submitted Done');
  });

  it('a draft scoring guide: no "Draft, version 1" line, and later steps say why they wait, in words', () => {
    const draft = header('Senior Product Designer', null, version(1, 'draft'));
    show(null, { h: draft, imported: 0, assessed: 0, current: 'rubric' });
    expect(steps().map((l) => l.textContent)).toEqual([
      '1Scoring guide Not started',
      'Candidates Not started',
      'Evidence Starts after scoring guide approval',
      'Ranking Starts after scoring guide approval',
      'Calibrate Starts after scoring guide approval',
      'Interviews Not started',
      'Decision Not started',
    ]);
    expect(screen.getByRole('navigation', { name: 'Stages of this job' }).textContent).not.toMatch(/version/i);
    expect(screen.getByText('Draft, needs approval')).toBeTruthy();
  });

  it('an in-house job ends its subtitle on the assessed count, an agency job on its client', () => {
    show(null);
    expect(
      screen.getByText('Engineering · DIFC, Dubai · Hiring owner: Head of Engineering · 10 candidates assessed'),
    ).toBeTruthy();
    cleanup();
    show('Falcon Pay');
    expect(
      screen.getByText('Engineering · DIFC, Dubai · Hiring owner: Head of Engineering · Client: Falcon Pay'),
    ).toBeTruthy();
  });
});

// AIV-P1-278 "Add CVs stays in the header", on every step of the job but Add CVs itself.
const withAddCvs = (current: JobPage) =>
  render(
    <IntlProvider {...intl}>
      <JobHeader
        view={jobHeaderView(qa, 'Head of Engineering', 10, null, 11, false, null, 0)}
        current={current}
        addCvs={<button type="button">Add CVs</button>}
      />
    </IntlProvider>,
  );

describe('JobHeader: Add CVs on every step', () => {
  // SAFETY: mutation check: ADD_CVS_PAGES back to ['rubric', 'candidates'] -> this test failed (evidence had none).
  it.each(['rubric', 'evidence', 'candidates', 'calibrate', 'interviews', 'pack'] as const)(
    'shows it on %s',
    (page) => {
      withAddCvs(page);
      expect(screen.getByRole('button', { name: 'Add CVs' })).toBeTruthy();
    },
  );

  it('leaves it out on the Add CVs page itself', () => {
    withAddCvs('import');
    expect(screen.queryByRole('button', { name: 'Add CVs' })).toBeNull();
  });
});
