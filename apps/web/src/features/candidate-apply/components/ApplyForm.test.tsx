// @vitest-environment jsdom
import { IntlProvider } from '@credalent/i18n/react';
import { intlConfig } from '@credalent/i18n';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ApplyModel } from '../domain/apply.ts';
import { ApplyForm, ApplySent } from './ApplyForm.tsx';

afterEach(cleanup); // Vitest globals are off, so Testing Library cannot register its own cleanup.

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const model = (patch: Partial<ApplyModel> = {}): ApplyModel => ({
  phase: 'editing',
  values: { fullName: '', email: '', location: '', workLinks: ['', ''], consent: false },
  errors: {},
  failure: null,
  upload: { phase: 'idle' },
  accept: '.pdf,.docx',
  onChange: vi.fn(),
  onLink: vi.fn(),
  onConsent: vi.fn(),
  onFile: vi.fn(),
  onSend: vi.fn(),
  sentWithoutLinks: false,
  ...patch,
});
const competencies = [
  { name: 'LLM systems in production', evidenceExpected: 'A shipped assistant or RAG system with real users' },
  { name: 'Retrieval and evaluation', evidenceExpected: 'Eval sets and retrieval metrics' },
];
const show = (m: ApplyModel, signedIn = false) =>
  render(
    <IntlProvider {...intl}>
      <ApplyForm
        title="Senior AI Engineer"
        slug="senior-ai-engineer-3f9a1c0b2d4e"
        competencies={competencies}
        signedIn={signedIn}
        model={m}
      />
    </IntlProvider>,
  );

// AIV-P3-008: the form from its artboard. The send, upload and server rules are tested where they live.
describe('ApplyForm', () => {
  it('asks for a link to each of the two competencies, with the evidence expected, and shows no weight', () => {
    show(model());
    const work = within(screen.getByRole('region', { name: '3. Your work' }));
    expect(work.getByLabelText('LLM systems in production')).toBeDefined();
    expect(work.getByText('Eval sets and retrieval metrics')).toBeDefined();
    expect(work.getAllByRole('textbox')).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(/weight|%/i);
  });

  it('shows the Plus rows as teasers: no price, nothing to press', () => {
    show(model());
    for (const text of [
      'Use a CV Credalent tailors for this job.',
      'Attach evidence from your portfolio in one click.',
    ])
      expect(screen.getByText(text).parentElement?.textContent).toContain('Plus');
    expect(document.body.textContent).not.toMatch(/AED|a month/);
    expect(screen.queryByRole('link', { name: /example|tailor/i })).toBeNull();
  });

  it('Scenario: Consent is required: the message is on the box, and Send asks the controller to send', async () => {
    const m = model({ errors: { consent: 'consentRequired' } });
    show(m);
    const box = screen.getByRole('checkbox');
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(box.getAttribute('aria-describedby')).toBe(screen.getByText('Tick the box to agree before you send.').id);
    await userEvent.click(screen.getByRole('button', { name: 'Send application' }));
    expect(m.onSend).toHaveBeenCalledOnce();
  });

  // SAFETY: mutation check: mapped 'notAccepted' to the generic files message -> this test failed (the generic files message showed)
  it('Scenario Outline: CV upload limits and the malware scan each have their words', () => {
    show(model({ upload: { phase: 'error', message: 'notAccepted' } }));
    expect(screen.getByText('This file could not be accepted. Upload a different copy.')).toBeDefined();
    cleanup();
    show(model({ upload: { phase: 'error', message: 'limits.cv' } }));
    expect(screen.getAllByText('PDF or Word, up to 10 MB.')).toHaveLength(2);
  });

  it('holds Send while the CV is uploading or being checked, so the CV is not left out of the send', () => {
    show(model({ upload: { phase: 'checking' } }));
    expect(screen.getByRole('button', { name: 'Send application' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('Checking the file…')).toBeDefined();
  });

  it('a guest is offered a free account; a signed-in candidate is not', () => {
    show(model());
    expect(screen.getByRole('link', { name: 'Create a free account' }).getAttribute('href')).toBe(
      '/candidates/signup?next=%2Fcandidates%2Fjobs%2Fsenior-ai-engineer-3f9a1c0b2d4e%2Fapply',
    );
    cleanup();
    show(model(), true);
    expect(screen.queryByRole('link', { name: 'Create a free account' })).toBeNull();
  });

  it('shows the already-applied refusal as an alert and keeps the form', () => {
    show(model({ failure: 'alreadyApplied' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'You have already applied. Add work to your application from My applications.',
    );
    expect(screen.getByRole('button', { name: 'Send application' })).toBeDefined();
  });
});

const sent = (withoutLinks: boolean) =>
  render(
    <IntlProvider {...intl}>
      <ApplySent
        title="Senior AI Engineer"
        slug="senior-ai-engineer-3f9a1c0b2d4e"
        competencyCount={6}
        withoutLinks={withoutLinks}
      />
    </IntlProvider>,
  );

describe('ApplySent', () => {
  it('says the application was sent and where to follow it, under the page heading', () => {
    sent(false);
    expect(screen.getByRole('heading', { level: 1, name: 'Apply for Senior AI Engineer' })).toBeDefined();
    expect(screen.getByRole('status').textContent).toBe('Application sent for Senior AI Engineer.');
    expect(screen.getByRole('link', { name: 'Go to My applications' }).getAttribute('href')).toBe('/candidates/me');
    expect(screen.queryByText(/no links to your work/)).toBeNull();
  });

  it('Scenario: Evidence is optional: with no work links it says evidence can be added later', () => {
    sent(true);
    expect(
      screen.getByText('You sent no links to your work. You can add evidence later, and the recruiter may ask for it.'),
    ).toBeDefined();
  });
});
