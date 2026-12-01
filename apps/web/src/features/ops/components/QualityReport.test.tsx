// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { qualityView } from '../domain/quality.ts';
import { QualityReport } from './QualityReport.tsx';

// AIV-P1-127: the Scoring quality page in its states. Synthetic workspaces (personas.md).
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const draw = (view: ReturnType<typeof qualityView>) =>
  render(
    <IntlProvider {...intl}>
      <QualityReport view={view} />
    </IntlProvider>,
  );

describe('QualityReport', () => {
  it('Scenario: Nothing to count yet: each tile reads "Not yet available", never 0%', () => {
    draw(qualityView([]));
    expect(screen.getAllByText('Not yet available')).toHaveLength(3);
    expect(screen.queryByText(/%/)).toBeNull();
    expect(screen.getByText('No AI output has been rated yet.')).toBeTruthy();
  });

  it('a version row reads its rates, marked Observed, and the reason codes behind "Corrected"', () => {
    draw(
      qualityView([
        {
          id: 'w1',
          name: 'Gulf Talent Partners',
          counts: {
            feedback: [
              {
                templateVersion: 'assessment.suggestQuestions@1',
                deployment: 'gpt-main',
                verdict: 'helpful',
                reasonCode: null,
                count: 36,
              },
              {
                templateVersion: 'assessment.suggestQuestions@1',
                deployment: 'gpt-main',
                verdict: 'not_helpful',
                reasonCode: 'unclear',
                count: 9,
              },
              {
                templateVersion: 'assessment.suggestQuestions@1',
                deployment: 'gpt-main',
                verdict: 'corrected',
                reasonCode: 'wrong_competency',
                count: 5,
              },
            ],
            outcomes: [],
          },
        },
        { id: 'w2', name: 'Sample Logistics LLC', counts: { feedback: [], outcomes: [] } },
      ]),
    );
    const versions = within(screen.getByRole('table', { name: 'AI feedback by prompt version and deployment' }));
    const row = versions.getByRole('row', { name: /assessment\.suggestQuestions@1/ });
    expect(row.textContent).toContain('72%');
    expect(row.textContent).toContain('18%');
    expect(row.textContent).toContain('10%');
    expect(row.textContent).toContain('Wrong competency: 5');
    expect(within(row).getAllByText('Observed')).toHaveLength(3);
    const workspaces = within(screen.getByRole('table', { name: 'AI quality signals by workspace' }));
    expect(workspaces.getByRole('row', { name: /Sample Logistics LLC/ }).textContent).toContain('Too few to show');
  });
});
