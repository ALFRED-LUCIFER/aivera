/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarketingHome, type MarketingHomeLabels } from './MarketingHome.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const labels: MarketingHomeLabels = {
  skipToContent: 'Skip to content',
  wordmark: 'Credalent',
  homeLabel: 'Credalent home',
  navLabel: 'Website',
  howItWorks: 'How it works',
  roles: 'Roles',
  trust: 'Why trust it',
  candidates: 'For candidates',
  signIn: 'Sign in',
  createWorkspaceShort: 'Create workspace',
  headline: 'Hire on evidence',
  lead: 'Lead',
  createWorkspace: 'Create a workspace',
  seeProduct: 'See the product',
  reassurance: 'Reassurance',
};
const card = {
  backed: 72,
  upTo: 85,
  evidence: 'She wrote 148 of 171 test cases.',
  citations: [],
  labels: {
    name: 'Hessa Al Mazrouei',
    role: 'QA Automation Engineer',
    scoreName: 'Backed score 72',
    backed: '72 backed by evidence',
    caption: '72 backed by evidence',
    upTo: 'up to 85',
    unavailable: 'Score cannot be shown',
    competency: 'Test automation design',
    weight: '· weight 35%',
    strength: 'Strong',
    provenance: 'Independently corroborated',
    markLabel: 'cited evidence',
    sources: 'Sources',
    sourceRepo: 'hessa.credalent.example/checkout-e2e',
    sourceCi: 'CI history',
    synthetic: 'Illustrative candidate, synthetic data.',
  },
};

const show = (l: MarketingHomeLabels) => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  render(<MarketingHome labels={l} card={card} footer={null} />);
};

describe('Feature: Pilot mode closes the candidate site (AIV-P2-094)', () => {
  it('Scenario: Nothing links into the closed candidate site: no "For candidates" without its label', () => {
    const { candidates: _closed, ...pilot } = labels;
    show(pilot);
    expect(screen.queryByRole('link', { name: 'For candidates' })).toBeNull();
    expect(document.querySelector('a[href^="/candidates"]')).toBeNull();
  });

  it('shows "For candidates" when the candidate site is open', () => {
    show(labels);
    expect(screen.getByRole('link', { name: 'For candidates' }).getAttribute('href')).toBe('/candidates');
  });
});
