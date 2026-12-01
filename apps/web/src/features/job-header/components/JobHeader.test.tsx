// @vitest-environment jsdom
import type { JobHeader as Header, RubricVersion } from '@credalent/jobs';
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { jobHeaderView } from '../domain/jobHeader.ts';
import { JobHeader } from './JobHeader.tsx';

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const approved = { version: 2, status: 'approved' } as RubricVersion;
const header = {
  job: { id: 'j1', title: 'Senior AI Engineer', team: 'Engineering', location: 'DIFC, Dubai', stage: 'open' },
  approved,
  latest: approved,
  publicSlug: null,
} as unknown as Header;

const show = (client: string | null) =>
  render(
    <IntlProvider {...intl}>
      <JobHeader
        view={jobHeaderView(header, 'Head of Engineering', 64, null, 212, false, client)}
        current="candidates"
      />
    </IntlProvider>,
  );

describe('JobHeader (AIV-P1-100)', () => {
  it('Senior AI Engineer: seven stages in order, Ranking current with its number 4', () => {
    show(null);
    const links = within(screen.getByRole('navigation', { name: 'Stages of this job' })).getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual([
      'Job and scoring guideApproved, version 2Done',
      'Bring in candidates212 importedDone',
      'Evidence64 assessedDone',
      '4RankingTop 10 readyDone',
      'CalibrateNot started',
      'InterviewsNot started',
      'DecisionNot started',
    ]);
    expect(links.map((l) => l.getAttribute('href'))).toEqual(
      ['rubric', 'import', 'evidence', 'candidates', 'calibrate', 'interviews', 'pack'].map((p) => `/app/jobs/j1/${p}`),
    );
    expect(links.filter((l) => l.getAttribute('aria-current') === 'page')).toEqual([links[3]]);
  });

  it('an in-house job ends its subtitle on the assessed count, an agency job on its client', () => {
    show(null);
    expect(
      screen.getByText('Engineering · DIFC, Dubai · Hiring owner: Head of Engineering · 64 candidates assessed'),
    ).toBeTruthy();
    cleanup();
    show('Falcon Pay');
    expect(
      screen.getByText('Engineering · DIFC, Dubai · Hiring owner: Head of Engineering · Client: Falcon Pay'),
    ).toBeTruthy();
  });
});
