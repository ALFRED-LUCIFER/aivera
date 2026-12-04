// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AnsweredItem } from '../domain/desk.ts';
import { DeskAnswered } from './DeskAnswered.tsx';

// AIV-P1-042: My desk's answered evidence requests. Synthetic cast only (docs/00-product/personas.md).

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});
const show = (items: AnsweredItem[]) =>
  render(
    <IntlProvider {...intl}>
      <DeskAnswered items={items} />
    </IntlProvider>,
  );
const sara: AnsweredItem = {
  requestId: 'r1',
  candidate: 'Sara Al Qahtani',
  job: 'Senior AI Engineer',
  href: '/app/candidates/c1?job=j1',
  refused: 0,
};

describe('Evidence answered', () => {
  it('Scenario: The recruiter is told: "Sara Al Qahtani answered your evidence request", opening her profile', () => {
    show([sara]);
    expect(screen.getByRole('heading', { name: 'Evidence answered' })).toBeTruthy();
    expect(screen.getByText('Sara Al Qahtani answered your evidence request')).toBeTruthy();
    expect(screen.getByText('Senior AI Engineer')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Sara Al Qahtani’s evidence' }).getAttribute('href')).toBe(
      '/app/candidates/c1?job=j1',
    );
    expect(screen.queryByText(/malware/)).toBeNull();
  });

  it('Scenario: Infected upload: "1 file was rejected by the malware scan", in words', () => {
    show([sara, { ...sara, requestId: 'r2', candidate: null, refused: 1 }]);
    expect(screen.getByText('1 file was rejected by the malware scan')).toBeTruthy();
    expect(screen.getByText('An applicant answered your evidence request')).toBeTruthy();
  });

  it('counts more than one refused file', () => {
    show([{ ...sara, refused: 2 }]);
    expect(screen.getByText('2 files were rejected by the malware scan')).toBeTruthy();
  });

  it('nothing answered renders nothing', () => {
    const { container } = show([]);
    expect(container.textContent).toBe('');
  });
});
