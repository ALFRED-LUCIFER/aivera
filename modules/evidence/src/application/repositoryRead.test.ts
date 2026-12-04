import type { Tx } from '@credalent/db';
import { describe, expect, it } from 'vitest';
import {
  queueArrivalReads,
  queueOutdatedRefreshes,
  type Arrival,
  type ArrivalPorts,
  type RepositoryRead,
  type RepositoryReadStore,
} from './repositoryRead.ts';
import { queueCvParse, type CvParseStore } from './cvParse.ts';
import type { LinkRead, LinkReadStore } from './linkRead.ts';
import type { EvidenceSource } from '../domain/evidence.ts';
import { SKILL_SIGNALS_VERSION } from '../domain/skill-signals/classify.ts';

// AIV-P1-076: which links an arrival queues, and who the commits are matched to. Synthetic cast only.
const W = '0190d4a2-0000-7000-8000-000000000001';
const MARIA = '0190d4a2-0000-7000-8000-0000000000a5';
const BATCH = '0190d4a2-0000-7000-8000-0000000000b1';

async function queue(
  arrival: Omit<Arrival, 'fileIds' | 'batchId' | 'consented'> & {
    fileIds?: string[];
    batchId?: string | null;
    consented?: boolean;
  },
  purposes: Record<string, string> = {},
) {
  const reads: RepositoryRead[] = [];
  const parses: EvidenceSource[] = [];
  const links: LinkRead[] = [];
  const published: string[] = [];
  const logs: unknown[][] = [];
  let n = 0;
  const ports: ArrivalPorts = {
    readArrival: async () => ({ fileIds: [], batchId: BATCH, consented: false, ...arrival }),
    readPerson: async () => ({ identifierEmails: [' Maria.Santos@example.com '], synthetic: true }),
    readFilePurpose: async (_tx, _w, fileId) => purposes[fileId] ?? null,
    // Only insertOrGet is reached when queueing.
    readStoreFor: () =>
      ({
        insertOrGet: async (_source: unknown, read: RepositoryRead) =>
          reads.find((r) => r.url === read.url)?.sourceId ?? (reads.push(read), null),
      }) as unknown as RepositoryReadStore,
    cvStoreFor: () =>
      ({
        insertOrGet: async (source: EvidenceSource) =>
          parses.find((p) => p.candidateId === source.candidateId && p.blobFileId === source.blobFileId)?.id ??
          (parses.push(source), null),
      }) as unknown as CvParseStore,
    linkStoreFor: () =>
      ({
        insertOrGet: async (_source: unknown, read: LinkRead) =>
          links.find((l) => l.url === read.url)?.sourceId ?? (links.push(read), null),
      }) as unknown as LinkReadStore,
    publishLinkReadRequested: async (_tx, source) => void published.push(source.id),
    publishReadRequested: async () => undefined,
    publishParseRequested: async (_tx, source) => void published.push(source.id),
    logQueued: (...args) => void logs.push(args),
    logRefused: (...args) => void logs.push(['refused', ...args]),
    newId: () => `0190d4a2-0000-7000-8000-${String(++n).padStart(12, '0')}`,
    now: () => new Date('2026-11-20T09:00:00Z'),
  };
  await queueArrivalReads(ports, {} as Tx, W, 'arrival');
  return { reads, parses, links, published, logs };
}

const run = async (arrival: Omit<Arrival, 'fileIds' | 'batchId' | 'consented'>) => (await queue(arrival)).reads;

describe('queueing the reads an arrival brings', () => {
  // AIV-P1-104. SAFETY: mutation check: removed the batchId guard in queueArrivalReads -> this test failed (a repository read, a link read and a CV parse were queued)
  it('Scenario: The worker refuses an arrival with no confirmed batch: nothing is queued, the log holds the source id only', async () => {
    const { reads, parses, links, published, logs } = await queue(
      {
        personId: MARIA,
        githubLogin: null,
        links: ['https://github.com/maria-credalent-example/ledger-sync', 'https://portfolio.maria.credalent.example'],
        fileIds: ['cv'],
        batchId: null,
      },
      { cv: 'cv' },
    );
    expect([reads, parses, links, published]).toEqual([[], [], [], []]);
    expect(logs).toEqual([['refused', { sourceId: 'arrival' }]]);
  });

  // AIV-P3-008. SAFETY: mutation check: removed `&& !arrival.consented` from the guard in queueArrivalReads -> this test failed (nothing queued for a consented arrival)
  it("Scenario: an arrival with the applicant's own consent is read with no batch", async () => {
    const { reads, parses, links, logs } = await queue(
      {
        personId: MARIA,
        githubLogin: null,
        links: ['https://github.com/maria-credalent-example/ledger-sync', 'https://portfolio.maria.credalent.example'],
        fileIds: ['cv'],
        batchId: null,
        consented: true,
      },
      { cv: 'cv' },
    );
    expect([reads.length, parses.length, links.length, logs.filter((l) => l[0] === 'refused')]).toEqual([1, 1, 1, []]);
  });

  it('queues one read per repository, whatever the spelling, and a link read for every other link', async () => {
    const { reads, links } = await queue({
      personId: MARIA,
      githubLogin: null,
      links: [
        'https://github.com/maria-credalent-example/ledger-sync',
        'https://github.com/Maria-Credalent-Example/ledger-sync.git',
        'https://portfolio.maria.credalent.example',
        'https://github.com/maria-credalent-example',
        `https://portfolio.maria.credalent.example/${'a'.repeat(2048)}`,
      ],
    });
    expect(reads.map((r) => r.url)).toEqual(['https://github.com/maria-credalent-example/ledger-sync']);
    // AIV-P1-077: each other link is read once, as supplied, under the plain-link label.
    expect(links.map((l) => [l.url, l.status])).toEqual([
      ['https://portfolio.maria.credalent.example', 'pending'],
      ['https://github.com/maria-credalent-example', 'pending'],
    ]);
  });

  it('with no login supplied, matches by the emails on her record only: never her name, email or the owner', async () => {
    const [read] = await run({
      personId: MARIA,
      githubLogin: null,
      links: ['https://github.com/maria-credalent-example/ledger-sync'],
    });
    expect(read).toMatchObject({ candidateId: MARIA, githubLogin: null, emails: ['maria.santos@example.com'] });
  });

  it('uses the login she supplied, and drops one that is not a GitHub login rather than guess', async () => {
    const link = ['https://github.com/sara-credalent-example/merchant-assistant'];
    expect((await run({ personId: MARIA, githubLogin: '@Sara-Credalent-Example', links: link }))[0]?.githubLogin).toBe(
      'sara-credalent-example',
    );
    expect((await run({ personId: MARIA, githubLogin: 'not a login', links: link }))[0]?.githubLogin).toBeNull();
  });
});

// AIV-P1-079: which files an arrival parses as a CV.
describe('queueing the CV parses an arrival brings', () => {
  const CV = '0190d4a2-0000-7000-8000-00000000c001';
  const PORTFOLIO = '0190d4a2-0000-7000-8000-00000000c002';
  const DOCUMENT = '0190d4a2-0000-7000-8000-00000000c003';

  it('queues one parse per cv file, for the arrival person, and none for evidence, portal or unknown files', async () => {
    const { parses, published, logs } = await queue(
      { personId: MARIA, githubLogin: null, links: [], fileIds: [CV, PORTFOLIO, DOCUMENT, 'missing', CV] },
      { [CV]: 'cv', [PORTFOLIO]: 'portal', [DOCUMENT]: 'evidence' },
    );
    expect(parses.map((p) => [p.kind, p.candidateId, p.blobFileId, p.synthetic])).toEqual([['cv', MARIA, CV, true]]);
    expect(published).toEqual([parses[0]?.id]);
    // Opaque ids only: never a file name, content type or contact detail.
    expect(logs).toEqual([['cv', { sourceId: parses[0]?.id, candidateId: MARIA, queued: true }]]);
  });

  it('queueCvParse returns the existing source on conflict and publishes nothing', async () => {
    let existing: string | null = null;
    const published: string[] = [];
    let n = 0;
    const ports = {
      cvStoreFor: () =>
        ({
          insertOrGet: async (source: EvidenceSource) => existing ?? ((existing = source.id), null),
        }) as unknown as CvParseStore,
      publishParseRequested: async (_tx: Tx, source: EvidenceSource) => void published.push(source.id),
      newId: () => `0190d4a2-0000-7000-8000-${String(++n).padStart(12, '0')}`,
      now: () => new Date('2026-11-20T09:00:00Z'),
    };
    const input = { candidateId: MARIA, fileId: CV, synthetic: true };
    const first = await queueCvParse(ports, {} as Tx, W, input);
    const second = await queueCvParse(ports, {} as Tx, W, input);
    expect(first.queued).toBe(true);
    expect(second).toEqual({ sourceId: first.sourceId, queued: false });
    expect(published).toEqual([first.sourceId]);
  });
});

describe('the one-off re-read after a classifier change (AIV-P1-182)', () => {
  it('asks for one refresh per outdated candidate and job, keyed by candidate, job and classifier version', async () => {
    const JOB_A = '0190d4a2-0000-7000-8000-0000000000c1';
    const JOB_B = '0190d4a2-0000-7000-8000-0000000000c2';
    const requests: { candidateId: string; jobId: string; dedupeKey?: string | undefined }[] = [];
    const count = await queueOutdatedRefreshes(
      {
        readStoreFor: () => ({ outdatedCandidates: async () => [MARIA] }) as unknown as RepositoryReadStore,
        jobsForCandidate: async () => [JOB_A, JOB_B],
        publishRefreshRequested: async (_tx, { candidateId, jobId, dedupeKey }) =>
          void requests.push({ candidateId, jobId, dedupeKey }),
        now: () => new Date('2026-12-01T09:00:00Z'),
      },
      {} as Tx,
      W,
    );
    expect(count).toBe(2);
    expect(requests).toEqual([
      { candidateId: MARIA, jobId: JOB_A, dedupeKey: `repository-reread:${MARIA}:${JOB_A}:v${SKILL_SIGNALS_VERSION}` },
      { candidateId: MARIA, jobId: JOB_B, dedupeKey: `repository-reread:${MARIA}:${JOB_B}:v${SKILL_SIGNALS_VERSION}` },
    ]);
  });
});
