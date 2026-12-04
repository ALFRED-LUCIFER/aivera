// The demo workspace's ranked cohorts, decided packs and interview history behind the value dashboard's figures
// (AIV-P2-026, AIV-P2-027). Synthetic: the people are the cast's own (cast.ts), the history rows hold opaque ids only.

/**
 * Each approved job is ranked on 10 applicants, so evidence coverage reads "4 jobs" and thin evidence "N of 10".
 * `backed` is, per competency, how many of the cohort's candidates (in this order) have inspectable Medium work linked
 * to it; the others cite nothing. The Senior AI Engineer's cohort adds to the four candidates of EVIDENCE, who back 3, 4,
 * 4, 3, 0 and 1 of its six competencies. Totals: Arabic and bilingual NLP 2 of 10 and Cost and reliability 3 of 10,
 * Stakeholder communication 3 of 10 (the thin ones), every other competency 6 to 8; 121 of 190 cells, 64%. A person may
 * apply to several jobs.
 */
export type CastCohort = { job: string; candidates: string[]; backed: Record<string, number> };
export const COHORTS: CastCohort[] = [
  {
    job: 'Senior AI Engineer',
    candidates: [
      'Daniel Novak',
      'Priya Nair',
      'Omar Al Suwaidi',
      'Maria Santos',
      'Fatima Al Hammadi',
      'Sneha Kulkarni',
    ],
    backed: {
      'LLM systems in production': 5,
      'Retrieval and evaluation': 4,
      'Python service engineering': 4,
      'Cost and reliability': 3,
      'Arabic and bilingual NLP': 1,
      'Product judgement': 4,
    },
  },
  {
    job: 'Senior Product Manager, Payments',
    candidates: [
      'Karim Nasser',
      'Rana Khoury',
      'Anjali Iyer',
      'Anna Schmidt',
      'Mark Reyes',
      'Youssef Aziz',
      'Paolo Garcia',
      'Hala Saleh',
      'Imran Qureshi',
      'Kristine Dela Cruz',
    ],
    backed: {
      'Discovery to decision': 8,
      'Outcomes with metrics': 8,
      Prioritisation: 7,
      'Working with engineering and design': 7,
      'Stakeholder communication': 3,
    },
  },
  {
    job: 'QA Automation Engineer',
    candidates: [
      'Hessa Al Mazrouei',
      'Youssef Aziz',
      'Paolo Garcia',
      'Hala Saleh',
      'Imran Qureshi',
      'Kristine Dela Cruz',
      'Lukas Brandt',
      'Noura Al Ketbi',
      'Anna Schmidt',
      'Mark Reyes',
    ],
    backed: {
      'Test automation design': 7,
      'Defect finding and reporting': 7,
      'CI and release quality': 6,
      'Test strategy and risk': 6,
    },
  },
  {
    job: 'Staff Backend Engineer',
    candidates: [
      'Tarek Mansour',
      'Lukas Brandt',
      'Noura Al Ketbi',
      'Imran Qureshi',
      'Hessa Al Mazrouei',
      'Paolo Garcia',
      'Youssef Aziz',
      'Hala Saleh',
      'Kristine Dela Cruz',
      'Mark Reyes',
    ],
    backed: {
      'System design in production': 7,
      'Code quality and testing': 7,
      'Reliability and operations': 6,
      'Delivery with a team': 6,
    },
  },
];

/**
 * Four decision packs already decided, so time to decision reads "6 days from 4 decisions" (4, 6, 6 and 8 days from
 * ready to decided, median 6), and nine members, 7 advanced and 2 declined, none on hold, so shortlist acceptance reads
 * "7 of 9". Recorded by the recruiter (AIV-P1-217). The "Round 2 shortlist" of PACK stays undecided: "1 decision pack is
 * waiting". Members have no demo interview: the worker's stage job moves a decided member's application, and the seed's
 * interview-stage repair would move an interviewed one back.
 */
export type CastDecidedPack = {
  job: string;
  name: string;
  readyAt: string;
  decidedAt: string;
  members: { name: string; decision: 'advance' | 'do_not_advance' }[];
};
export const DECIDED_PACKS: CastDecidedPack[] = [
  {
    job: 'Senior AI Engineer',
    name: 'Round 1 shortlist: Senior AI Engineer',
    readyAt: '2026-11-16T10:00:00Z',
    decidedAt: '2026-11-22T10:00:00Z',
    members: [
      { name: 'Maria Santos', decision: 'advance' },
      { name: 'Fatima Al Hammadi', decision: 'advance' },
      { name: 'Sneha Kulkarni', decision: 'do_not_advance' },
    ],
  },
  {
    job: 'Senior Product Manager, Payments',
    name: 'Round 1 shortlist: Senior Product Manager, Payments',
    readyAt: '2026-11-16T11:00:00Z',
    decidedAt: '2026-11-20T11:00:00Z',
    members: [
      { name: 'Anna Schmidt', decision: 'advance' },
      { name: 'Mark Reyes', decision: 'advance' },
    ],
  },
  {
    job: 'QA Automation Engineer',
    name: 'Round 1 shortlist: QA Automation Engineer',
    readyAt: '2026-11-18T09:00:00Z',
    decidedAt: '2026-11-24T09:00:00Z',
    members: [
      { name: 'Hessa Al Mazrouei', decision: 'advance' },
      { name: 'Youssef Aziz', decision: 'advance' },
    ],
  },
  {
    job: 'Staff Backend Engineer',
    name: 'Round 1 shortlist: Staff Backend Engineer',
    readyAt: '2026-11-17T09:00:00Z',
    decidedAt: '2026-11-25T09:00:00Z',
    members: [
      { name: 'Tarek Mansour', decision: 'advance' },
      { name: 'Lukas Brandt', decision: 'do_not_advance' },
    ],
  },
];

/**
 * Interview history from before the seed: 14 applications interviewed on five jobs, no hire yet, 34 of the interviews
 * held by the job's hiring owner. The five ongoing interviews add five applications and one owner interview, so
 * "candidates interviewed per completed hire" projects 19 over 5 jobs (3.8) and "hiring manager hours" 35 over 5 (7 h).
 * Read-model rows only (opaque ids, no person, no interview in the interviews module), as `InterviewCompleted.v1`
 * would have written them.
 * shortcut: the fifth job has a draft rubric and no interview of its own; give it real interviews when the cast does.
 */
export const INTERVIEW_HISTORY = {
  jobs: [
    'Senior AI Engineer',
    'Senior Product Manager, Payments',
    'QA Automation Engineer',
    'Staff Backend Engineer',
    'Senior Backend Engineer, Payments',
  ],
  applications: 14,
  /** The first 6 applications had 3 interviews by the hiring owner, the other 8 had 2: 34. */
  ownerThree: 6,
  heldAt: '2026-11-19T10:00:00Z',
} as const;

/** A deterministic uuid for a history row, so a reseed finds it again (`kind` 1 application, 2 interview). */
export const historyId = (kind: 1 | 2, n: number) => `0190d4a2-0000-7000-8${kind}00-${String(n).padStart(12, '0')}`;
