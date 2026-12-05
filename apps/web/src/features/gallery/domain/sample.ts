// Gallery-only catalogue: obvious synthetic text for the dev component gallery (AIV-P0-025). It never ships to a
// customer screen, so it stays out of packages/i18n; product strings the components already have come from there.
// People are the synthetic cast in docs/00-product/personas.md.

import type { CvRow } from '@/features/add-applicants';

/** One clean CV with its check (AIV-P1-102); `person` keys the same person across rows. */
const checked = (n: string, person: string, check: Partial<NonNullable<CvRow['check']>> = {}): CvRow => ({
  key: n,
  name: `cv-sample-${n}.pdf`,
  upload: { phase: 'done', fileId: `0190d4a2-0000-7000-8000-00000000000${n}` },
  check: {
    fileId: `0190d4a2-0000-7000-8000-00000000000${n}`,
    key: person,
    known: true,
    name: null,
    onJob: false,
    alsoIn: [],
    submitted: null,
    ...check,
  },
});

export type SampleRow = { id: string; name: string; job: string; backed: number; upTo: number };

export const rows: SampleRow[] = [
  { id: 'c1', name: 'Sara Al Qahtani', job: 'Senior AI Engineer', backed: 68, upTo: 84 },
  { id: 'c2', name: 'Arjun Menon', job: 'Senior AI Engineer', backed: 64, upTo: 76 },
  { id: 'c3', name: 'Huda Al Mansoori', job: 'Senior AI Engineer', backed: 61, upTo: 82 },
];

/** The grouped state: a backed row, then a ranking's claims-only band (AIV-P1-244). */
export const groupedRows: SampleRow[] = [
  { id: 'c1', name: 'Sara Al Qahtani', job: 'Senior AI Engineer', backed: 68, upTo: 84 },
  { id: 'c4', name: 'Kristine Dela Cruz', job: 'Senior AI Engineer', backed: 0, upTo: 47 },
  { id: 'c5', name: 'Imran Qureshi', job: 'Senior AI Engineer', backed: 0, upTo: 49 },
];

export const evidenceText =
  'Wrote the evaluation harness for the merchant assistant: 412 of 460 commits, nightly runs on 9,000 merchants.';
const cite = (quote: string, sourceId: string) => {
  const start = evidenceText.indexOf(quote);
  return { start, end: start + quote.length, sourceId };
};
export const citations = [cite('412 of 460 commits', 'src-1'), cite('nightly runs on 9,000 merchants', 'src-2')];

export const sample = {
  title: 'Component gallery',
  intro: 'Every @credalent/ui component in each state, on synthetic data. Development builds only.',
  theme: 'Theme',
  light: 'Light',
  dark: 'Dark',
  sections: {
    colours: 'Colour tokens',
    typography: 'Typography',
    buttons: 'Buttons',
    controls: 'Form controls',
    overlays: 'Dialog, tooltip and toast',
    status: 'Status and chips',
    basis: 'Value basis',
    stat: 'Stat tile',
    provenance: 'Provenance',
    strength: 'Strength',
    level: 'Level needed',
    score: 'Score with uncertainty',
    need: 'Need versus proven',
    evidence: 'Evidence highlight',
    competency: 'Competency row',
    table: 'Table, tabs and bulk actions',
    preview: 'Preview and confirm',
    assistant: 'Assistant drawer',
    upload: 'File picker',
    brand: 'Workspace logo tile and accents',
  },
  uploadStates: {
    resting: 'Resting',
    uploading: 'Uploading',
    refused: 'Refused after the scan',
    multiple: 'Several files in one pick',
    check: 'Check before adding (AIV-P1-102)',
  },
  // The check before adding, as the Add CVs dialog shows it once each CV is clean; synthetic cast and file names.
  checkRows: [
    checked('a', 'anna', {
      name: 'Anna Schmidt',
      submitted: { client: 'Falcon Pay', at: new Date('2026-11-03T10:00:00Z') },
    }),
    checked('b', 'sneha', { name: 'Sneha Iyer', alsoIn: ['Staff Backend Engineer'] }),
    checked('c', 'sneha', { name: 'Sneha Iyer', alsoIn: ['Staff Backend Engineer'] }),
    checked('d', 'new-d', { known: false }),
  ],
  brand: {
    workspace: 'Gulf Talent Partners',
    initials: 'GT',
    logo: 'With a stored logo',
    accents: 'No logo: the initials on each accent',
    band: 'A header band on each accent (the shortlist header)',
  },
  colourTable: { light: 'Light theme', dark: 'Dark theme', token: 'Token', value: 'Value', swatch: 'Swatch' },
  type: {
    title: 'Title 28 · Senior AI Engineer',
    section: 'Section 18 · Evidence and ranking',
    card: 'Card 16 · Retrieval and evaluation',
    body: 'Body 14 · Sara Al Qahtani submitted the evaluation harness repository.',
    meta: 'Meta 13 · Updated 18 Nov 2026',
    mono: 'Mono · commits a1b2c3d..e4f5a6b',
  },
  buttons: {
    primary: 'Primary',
    secondary: 'Secondary',
    ghost: 'Ghost',
    unavailable: 'Unavailable',
    compact: 'Compact',
    touch: 'Touch',
    large: 'Large',
    wrap: 'Wraps to fit a longer question',
  },
  controls: {
    name: 'Job title',
    nameValue: 'Senior AI Engineer',
    invalid: 'Hiring owner',
    invalidHint: 'Choose a hiring owner.',
    disabled: 'Workspace',
    disabledValue: 'Demo Hiring Co',
    notes: 'Notes',
    location: 'Location',
    locations: ['DIFC, Dubai', 'Riyadh, hybrid', 'Abu Dhabi'],
    remind: 'Remind me in two days',
    locked: 'Locked option',
    round: 'Round',
    rounds: ['Round 1', 'Round 2', 'Decision'],
    shown: 'How clearly was it shown?',
    levels: ['Not shown', 'Partly shown', 'Clearly shown', 'Strongly shown'],
    card: 'Evidence summary',
    cardBody: 'Two sources back this competency.',
    loadingCard: 'Loading card',
    loading: 'Loading evidence',
  },
  overlays: {
    openDialog: 'Open dialog',
    dialogTitle: 'Rename job',
    dialogBody: 'The new title shows on every page of this job.',
    close: 'Close',
    tooltip: 'Tooltip trigger',
    tooltipText: 'The evidence score counts inspected work only.',
    showToast: 'Show toast',
    toastTitle: 'Scoring guide saved',
    toastBody: 'The hiring owner can now approve it.',
    toastLabel: 'Notification',
    toastRegion: 'Notifications (F8)',
  },
  status: {
    supported: 'Supported',
    needsValidation: 'Needs validation',
    contradiction: 'Contradiction',
    informational: 'Informational',
    chips: {
      neutral: 'Applied to 5 roles',
      ok: 'Shortlisted',
      warn: 'Reminded twice',
      err: 'Bounced email',
      info: 'Round 1 today',
    },
  },
  basis: { observed: 'Observed', baseline: 'Baseline', projection: 'Projection', notAvailable: 'Not yet available' },
  stat: {
    waiting: 'Workspaces waiting for approval',
    oldest: 'Oldest waiting 2 days',
    view: 'View approvals',
    ai: 'AI tokens today',
    catalogue: 'Catalogue version',
    error: 'We could not load the catalogue. Try again.',
    retry: 'Try again',
  },
  provenance: {
    corroborated: 'Confirmed by a second source',
    submitted: 'Sent by the candidate',
    interviewer: "Interviewer's word",
    claim: 'Claim, not yet shown in work',
    contradictory: 'Sources disagree',
    awaitingDefence: 'To check in interview',
  },
  strength: {
    strong: 'Strong',
    medium: 'Medium',
    supporting: 'Supporting',
    claim: 'Claim only',
    countsAsZero: 'Counts as zero',
  },
  levels: [
    [5, '5 of 5'],
    [4, '4 of 5'],
    [3, '3 of 5'],
    [1, '1 of 5'],
  ],
  // The ranking's "At the needed level": a count of the scoring guide's competencies (AIV-P1-034).
  meetsNeed: { level: 4, of: 6, label: '4 of 6' },
  scoreStates: {
    open: 'Open claims',
    closed: 'No open claims',
    compact: 'Compact, in a table cell',
    ring: 'Match ring, Simple mode',
  },
  needNames: [
    'Cost and reliability',
    'Retrieval and evaluation',
    'Arabic NLP',
    'Production ML',
    'Test automation frameworks',
    'API and contract testing',
  ],
  markLabel: 'cited evidence',
  competency: { retrieval: 'Retrieval and evaluation', arabic: 'Arabic NLP' },
  table: {
    caption: 'Applications for Senior AI Engineer',
    name: 'Candidate',
    job: 'Job',
    score: 'Evidence score',
    empty: 'No applications match this filter.',
    loading: 'Loading applications',
    error: 'Applications could not be loaded.',
    retry: 'Try again',
    selectAll: 'Select all 3 shown',
    select: 'Select',
    states: {
      full: 'With rows, sorted and selected',
      grouped: 'Grouped rows',
      empty: 'Empty',
      loading: 'Loading',
      error: 'Error',
    },
    group: 'Claims only · up to 40–49',
    filter: 'Filter applications',
    tabs: { all: 'All', action: 'Needs your action', round: 'Round 1' },
    bulk: 'Bulk actions',
    selected: (count: number) => `${count} selected`,
    previewNote: 'Bulk actions always show a preview first.',
    request: 'Request evidence',
  },
  preview: {
    single: 'Preview: move Sara Al Qahtani to Round 2',
    singleOpen: 'Preview a move (confirm fails)',
    current: 'Now: Evidence and ranking. Proposed: Round 2.',
    consequence: 'Sara gets an interview invitation.',
    confirm: 'Confirm move',
    pending: 'Moving…',
    edit: 'Edit',
    cancel: 'Cancel',
    footer: 'Nothing changes until you confirm.',
    error: 'That did not go through. Nothing was changed.',
    bulk: 'Preview: request evidence from 2 candidates',
    bulkOpen: 'Preview a bulk request',
    bulkBody: 'Not sent yet: Sara Al Qahtani, Arjun Menon.',
    bulkConfirm: 'Send 2 requests',
    // AIV-P1-041: the preview's link beside Confirm (secondaryAction).
    secondary: 'See what they will see',
    bulkPending: 'Sending…',
    followUp: 'Send a reminder after three days',
    success: '2 evidence requests sent. Candidates have 7 days to reply.',
    close: 'Close preview',
  },
  assistant: {
    open: 'Ask Credalent',
    title: 'Credalent assistant',
    context: 'Context: Senior AI Engineer, 64 candidates',
    input: 'Ask about what is on this page',
    ask: 'Ask',
    footer: 'Answers cite the evidence they use. Any change is shown as a preview and waits for your confirmation.',
    close: 'Close assistant',
    suggestions: ['Who has the strongest retrieval evidence?', 'Which claims are still open?'],
  },
} as const;
