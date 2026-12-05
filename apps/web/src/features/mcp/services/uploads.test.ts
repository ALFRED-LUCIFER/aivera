import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addCvsFromChatInput } from '../domain/chatCvs.ts';
import { addCvsFromChat, getCvUploadLink } from './uploads.ts';

// AIV-P1-231 and AIV-P1-232: get_cv_upload_link and add_cvs_from_chat through the real `mcpTool` and `mcpWriteTool`
// guards, with the workspaces, jobs, intake and files modules as stand-ins. The link's own rules run in modules/intake
// and on PostgreSQL; the fetch guard's redirect, size, address and timeout limits in
// tests/integration/src/cv-link-fetch.test.ts; `linkCleanCvs` in features/add-applicants. Synthetic cast (personas.md).
const AYESHA = '0190d4a2-0000-7000-8000-00000000e231';
const MERIDIAN = '0190d4a2-0000-7000-8000-00000000c231';
const JOB = '0190d4a2-0000-7000-9000-000000002311';
const TOKEN = 'synthetic_upload_token_0000000000000000000000';
const ctx = { userId: AYESHA, workspaceId: MERIDIAN, role: 'admin' as string };
const caller = { userId: AYESHA, grantId: 'grant-1', workspaceChosen: false, client: 'ChatGPT' as const };

const h = vi.hoisted(() => ({
  authorize: vi.fn(),
  issueUploadLink: vi.fn(),
  confirmations: new Map<string, { tool: string; input: string; used: boolean }>(),
  fetchCv: vi.fn(),
  getStatus: vi.fn(),
  findCleanUpload: vi.fn(),
  linkCleanCvs: vi.fn(),
  after: vi.fn(),
  record: vi.fn(),
}));
vi.mock('@/server/workspace', () => ({
  getWorkspaces: () => ({
    activeWorkspace: async () => '0190d4a2-0000-7000-8000-00000000c231',
    listMyWorkspaces: async () => [{ id: '0190d4a2-0000-7000-8000-00000000c231', name: 'Meridian', status: 'active' }],
    withWorkspace: (_s: unknown, _id: string, fn: (c: object) => unknown) => fn(ctx),
    authorize: h.authorize,
    getSettings: async () => ({ connectorEnabled: true }),
    getWorkspace: async () => ({ synthetic: true }),
    prepareConfirmation: async (_c: unknown, tool: string, input: object) => {
      const id = `0190d4a2-0000-7000-a000-00000000000${h.confirmations.size}`;
      h.confirmations.set(id, { tool, input: JSON.stringify(input), used: false });
      return id;
    },
    useConfirmation: async (_c: unknown, id: string, tool: string, input: object) => {
      const found = h.confirmations.get(id);
      if (!found || found.used || found.tool !== tool || found.input !== JSON.stringify(input)) return false;
      found.used = true;
      return true;
    },
  }),
}));
vi.mock('@/server/jobs', () => ({
  getJobs: () => ({
    getJob: async (_ctx: unknown, id: string) =>
      id === '0190d4a2-0000-7000-9000-000000002311' ? { id, title: 'Platform Engineer', clientId: null } : null,
  }),
}));
vi.mock('@/server/intake', () => ({ getIntake: () => ({ issueUploadLink: h.issueUploadLink }) }));
vi.mock('@/server/files', () => ({
  getCvLinkFetcher: () => h.fetchCv,
  getFiles: () => ({ files: { getStatus: h.getStatus, findCleanUpload: h.findCleanUpload } }),
}));
vi.mock('@/features/add-applicants/domain/linkCleanCvs', () => ({ linkCleanCvs: h.linkCleanCvs }));
vi.mock('next/server', () => ({ after: h.after }));
vi.mock('@/server/operator', () => ({ getAudit: () => ({ record: h.record }) }));
vi.mock('@/server/oauth', () => ({ oauthServer: () => ({ issuer: 'https://app.credalent.example' }) }));
vi.mock('@/server/env', () => ({ env: () => ({}) }));

const text = (result: { content: unknown[] }) => (result.content[0] as { text: string }).text;

beforeEach(() => {
  vi.clearAllMocks();
  h.confirmations.clear();
  ctx.role = 'admin';
  h.authorize.mockImplementation(async (c: { role: string }, action: string) => {
    if (action === 'file.upload' && c.role !== 'admin' && c.role !== 'recruiter') throw new ForbiddenError();
  });
  h.issueUploadLink.mockResolvedValue({ token: TOKEN, expiresAt: new Date('2026-12-04T09:30:00Z') });
  h.fetchCv.mockImplementation(async (_w: string, _u: string, url: string) => `stored-${url.slice(-1)}`);
  h.getStatus.mockResolvedValue('clean');
  h.findCleanUpload.mockResolvedValue({ purpose: 'cv', sha256: 'a'.repeat(64) });
  h.linkCleanCvs.mockResolvedValue({ ok: true, applications: [] });
});
afterEach(() => vi.useRealTimers());

describe('Scenario: The tool returns a one-time link', () => {
  it('returns the upload page link and "It works once, for you, for 30 minutes."', async () => {
    const result = await getCvUploadLink.call(caller, { jobId: JOB });
    const link = `https://app.credalent.example/app/upload/${TOKEN}`;
    expect(text(result)).toBe(
      `Open this link to add CVs to Platform Engineer. It works once, for you, for 30 minutes.\n${link}`,
    );
    expect(result.structuredContent).toEqual({ link, expiresAt: '2026-12-04T09:30:00.000Z', summary: text(result) });
    // Issued for the stored job, authorised on it.
    expect(h.issueUploadLink).toHaveBeenCalledWith(expect.anything(), JOB);
    expect(h.authorize).toHaveBeenCalledWith(expect.anything(), 'file.upload', { jobId: JOB, clientId: null });
  });

  it('the URL carries no name, email or job title', async () => {
    const { link } = (await getCvUploadLink.call(caller, { jobId: JOB })).structuredContent as { link: string };
    expect(new URL(link).pathname).toBe(`/app/upload/${TOKEN}`);
    expect(link).not.toMatch(/Platform|Engineer|@|Ayesha/i);
  });
});

describe('Scenario: A hiring owner cannot get a link', () => {
  // SAFETY: mutation check: authorised 'job.view' instead of 'file.upload' -> this test failed (link issued)
  it('returns the access refusal and issues nothing', async () => {
    ctx.role = 'hiring_owner';
    const result = await getCvUploadLink.call(caller, { jobId: JOB });
    expect(text(result)).toBe('You do not have access to this. Ask your workspace admin.');
    expect(h.issueUploadLink).not.toHaveBeenCalled();
  });
});

// --- add_cvs_from_chat (AIV-P1-232) ---

const PDF = 'application/pdf';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const NAME = 'Sara Al Qahtani CV.pdf';
/** A file as ChatGPT passes it; `n` makes its id and download URL unique. */
const file = (n: number, mime_type = PDF, over: object = {}) => ({
  download_url: `https://files.chat.credalent.example/download/${n}`,
  file_id: `file-${n}`,
  mime_type,
  file_name: NAME,
  ...over,
});
const three = [file(1), file(2), file(3, DOCX)];
const STATEMENT = 'I am responsible for having the right to process these CVs for Platform Engineer.';
const NOTHING_CHANGES = 'Nothing changes until you confirm.';

const chat = (args: object) => addCvsFromChat.call(caller, args);
const previewId = async (files: object[] = three) =>
  ((await chat({ jobId: JOB, files })).structuredContent as { confirmationId: string }).confirmationId;
/** The work the confirm call handed to `after`. */
const afterTask = () => {
  const task: unknown = h.after.mock.calls[0]?.[0];
  if (typeof task !== 'function') throw new Error('no after task');
  return task as () => Promise<void>;
};

describe('Scenario: The first call previews', () => {
  // SAFETY: mutation check: the preview fetched each file (`fetchCv` in `preview`) -> this test failed
  it('returns the count by type, the responsibility statement, "Nothing changes until you confirm." and a confirmationId, and fetches nothing', async () => {
    const result = await chat({ jobId: JOB, files: three });
    expect(text(result)).toBe(
      ['Add 3 CVs (2 PDF, 1 Word) to Platform Engineer?', STATEMENT, NOTHING_CHANGES].join('\n'),
    );
    expect(result.structuredContent).toMatchObject({ confirmationId: expect.any(String) });
    expect(h.fetchCv).not.toHaveBeenCalled();
    expect(h.after).not.toHaveBeenCalled();
    expect(h.authorize).toHaveBeenCalledWith(expect.anything(), 'file.upload', { jobId: JOB, clientId: null });
  });
});

describe('Scenario: The confirm call fetches, scans and links', () => {
  it('fetches each file server-side, says "3 CVs are being added to Platform Engineer." and links the clean ones as one batch', async () => {
    const confirmationId = await previewId();
    const result = await chat({ jobId: JOB, files: three, confirmationId });
    expect(text(result)).toBe('3 CVs are being added to Platform Engineer.');
    expect(h.fetchCv.mock.calls).toEqual(three.map((f) => [MERIDIAN, AYESHA, f.download_url]));
    await afterTask()();
    expect(h.linkCleanCvs).toHaveBeenCalledTimes(1);
    expect(h.linkCleanCvs).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: AYESHA }),
      expect.objectContaining({
        jobId: JOB,
        rightToProcessConfirmed: true,
        source: 'recruiter',
        fileIds: ['stored-1', 'stored-2', 'stored-3'],
      }),
      expect.objectContaining({ synthetic: true }),
    );
  });

  it('a host that gives the confirm call fresh download URLs for the same files still confirms', async () => {
    const confirmationId = await previewId();
    const fresh = three.map((f, i) => ({ ...f, download_url: `https://files.chat.credalent.example/fresh/${i + 1}` }));
    expect(text(await chat({ jobId: JOB, files: fresh, confirmationId }))).toBe(
      '3 CVs are being added to Platform Engineer.',
    );
    expect(h.fetchCv.mock.calls.map((c) => c[2])).toEqual(fresh.map((f) => f.download_url));
  });

  it('other files under the same confirmationId change nothing', async () => {
    const confirmationId = await previewId();
    const result = await chat({ jobId: JOB, files: [file(1), file(9)], confirmationId });
    expect(text(result)).toBe('This preview has expired or changed. Ask me to prepare it again.');
    expect(h.fetchCv).not.toHaveBeenCalled();
  });

  it('waits while the scan is running, and leaves out a file the scan rejected', async () => {
    const warn = vi.spyOn(log, 'warn');
    vi.useFakeTimers();
    await chat({ jobId: JOB, files: three, confirmationId: await previewId() });
    h.getStatus.mockImplementation(async (_c: unknown, id: string) => (id === 'stored-2' ? 'infected' : 'pending'));
    h.findCleanUpload.mockImplementation(async (_c: unknown, id: string) =>
      id === 'stored-2' ? null : { purpose: 'cv', sha256: 'a'.repeat(64) },
    );
    const done = afterTask()();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(h.linkCleanCvs).not.toHaveBeenCalled();
    h.getStatus.mockImplementation(async (_c: unknown, id: string) => (id === 'stored-2' ? 'infected' : 'clean'));
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
    expect(h.linkCleanCvs).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ fileIds: ['stored-1', 'stored-3'] }),
      expect.anything(),
    );
    // The stored file left unlinked is logged as a count.
    expect(warn).toHaveBeenCalledWith({ area: 'mcp', 'credalent.mcp.left_out': 1 }, 'chat cvs not linked');
  });
});

describe('Scenario Outline: A file outside the limits is refused before anything is fetched', () => {
  it.each([
    ['mime_type "image/png"', file(4, 'image/png')],
    ['a file the host reports as 15 MB', file(4, PDF, { size: 15 * 1024 * 1024 })],
  ])('%s: the preview marks it "PDF or Word, up to 10 MB." and it is left out', async (_case, outside) => {
    const files = [...three, outside];
    const result = await chat({ jobId: JOB, files });
    expect(text(result)).toBe(
      [
        'Add 3 CVs (2 PDF, 1 Word) to Platform Engineer?',
        STATEMENT,
        '1 file is left out: PDF or Word, up to 10 MB.',
        NOTHING_CHANGES,
      ].join('\n'),
    );
    expect(result.structuredContent).toMatchObject({
      files: expect.arrayContaining([{ fileId: 'file-4', kind: null, accepted: false }]),
    });
    const confirmationId = (result.structuredContent as { confirmationId: string }).confirmationId;
    await chat({ jobId: JOB, files, confirmationId });
    expect(h.fetchCv.mock.calls.map((c) => c[2])).not.toContain(outside.download_url);
  });

  it('no file within the limits: refused with nothing to confirm', async () => {
    const result = await chat({ jobId: JOB, files: [file(4, 'image/png')] });
    expect(result).toMatchObject({ isError: true });
    expect(text(result)).toBe('None of these files can be added: PDF or Word, up to 10 MB.');
  });

  it('more than 20 files a call is refused by the input schema', () => {
    const files = Array.from({ length: 21 }, (_, i) => file(i));
    expect(addCvsFromChatInput.safeParse({ jobId: JOB, files }).success).toBe(false);
    expect(addCvsFromChatInput.safeParse({ jobId: JOB, files: files.slice(0, 20) }).success).toBe(true);
  });
});

describe('ADR-021 point 5: the confirmed write is audited', () => {
  // SAFETY: mutation check: removed the `connector.tool_called` record from apply -> this test failed
  it('the confirm call is audited with the client, the tool and the count, the preview not at all', async () => {
    const confirmationId = await previewId();
    expect(h.record).not.toHaveBeenCalled();
    await chat({ jobId: JOB, files: three, confirmationId });
    expect(h.record).toHaveBeenCalledTimes(1);
    expect(h.record).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: MERIDIAN, actor: { type: 'user', id: AYESHA } }),
      {
        action: 'connector.tool_called',
        subject: { type: 'job', id: JOB },
        after: { count: 3, tool: 'add_cvs_from_chat', client: 'ChatGPT' },
      },
    );
  });

  it('a confirm whose every file failed is still audited, with count 0', async () => {
    h.fetchCv.mockResolvedValue(null);
    await chat({ jobId: JOB, files: three, confirmationId: await previewId() });
    expect(h.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ after: expect.objectContaining({ count: 0 }) }),
    );
    expect(h.after).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: registered `after` before the audit record -> this test failed (the link was scheduled)
  it('an audit entry that fails links nothing: the call fails and no link is scheduled', async () => {
    const confirmationId = await previewId();
    h.record.mockRejectedValueOnce(new Error('audit write failed'));
    const result = await chat({ jobId: JOB, files: three, confirmationId });
    expect(result).toMatchObject({ isError: true });
    expect(h.after).not.toHaveBeenCalled();
  });
});

describe('Scenario: A download that breaks the guard is refused', () => {
  it('a file whose storing throws counts as not fetched, is logged by type, and the others continue', async () => {
    const warn = vi.spyOn(log, 'warn');
    h.fetchCv.mockImplementation(async (_w: string, _u: string, url: string) => {
      if (url.endsWith('/2')) throw new Error('blob write failed');
      return `stored-${url.slice(-1)}`;
    });
    const result = await chat({ jobId: JOB, files: three, confirmationId: await previewId() });
    expect(text(result)).toBe(
      ['2 CVs are being added to Platform Engineer.', '1 file could not be fetched.'].join('\n'),
    );
    expect(warn).toHaveBeenCalledWith({ area: 'mcp', 'error.type': 'Error' }, 'chat cv not stored');
  });

  it('that file is refused, the others continue, and the result counts "1 file could not be fetched."', async () => {
    // The guard answers null for a refused, oversized or over-redirected download (cv-link-fetch.test.ts).
    h.fetchCv.mockImplementation(async (_w: string, _u: string, url: string) =>
      url.endsWith('/2') ? null : `stored-${url.slice(-1)}`,
    );
    const result = await chat({ jobId: JOB, files: three, confirmationId: await previewId() });
    expect(text(result)).toBe(
      ['2 CVs are being added to Platform Engineer.', '1 file could not be fetched.'].join('\n'),
    );
    expect(result.structuredContent).toMatchObject({ adding: 2, notFetched: 1 });
    await afterTask()();
    expect(h.linkCleanCvs).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ fileIds: ['stored-1', 'stored-3'] }),
      expect.anything(),
    );
  });
});

describe('Scenario: Only ChatGPT is offered the tool', () => {
  it('is described with fileParams, and Claude is pointed to get_cv_upload_link', async () => {
    // The descriptor's `openai/fileParams` as tools/list serves it: apps/web/src/server/mcp.test.ts.
    const t = await getTranslations(defaultLocale, defaultTimeZone);
    expect(t('mcp.tools.add_cvs_from_chat')).toMatch(/^ChatGPT only: .* In Claude, use get_cv_upload_link instead\.$/);
  });
});

describe('Scenario: File names stay out of logs', () => {
  it('a refused file, a failed fetch and a failed link leave no file name or download URL in a log line or the result', async () => {
    const lines = [vi.spyOn(log, 'error'), vi.spyOn(log, 'warn'), vi.spyOn(log, 'info')];
    const confirmationId = await previewId([...three, file(4, 'image/png')]);
    h.fetchCv.mockImplementation(async (_w: string, _u: string, url: string) => {
      if (url.endsWith('/2')) throw new Error(`could not fetch ${NAME} from ${url}`);
      return `stored-${url.slice(-1)}`;
    });
    const failed = await chat({ jobId: JOB, files: [...three, file(4, 'image/png')], confirmationId });
    // SAFETY: mutation check: linkWhenScanned logged `error.message` -> this test failed (the name in a warn line)
    await previewId();
    h.fetchCv.mockImplementation(async (_w: string, _u: string, url: string) => `stored-${url.slice(-1)}`);
    h.linkCleanCvs.mockRejectedValue(new Error(`could not link ${NAME}`));
    await chat({ jobId: JOB, files: three, confirmationId: [...h.confirmations.keys()].at(-1) });
    await afterTask()();
    const logged = JSON.stringify(lines.flatMap((spy) => spy.mock.calls));
    expect(lines.some((spy) => spy.mock.calls.length > 0)).toBe(true);
    expect(logged).not.toMatch(/Sara|Qahtani|\.pdf|files\.chat\.credalent\.example/);
    expect(JSON.stringify(failed)).not.toMatch(/Sara|Qahtani|files\.chat\.credalent\.example/);
    // Never stored either: the confirmation holds the host's file ids and their kinds only.
    // SAFETY: mutation check: dropped `confirms: chatCvsConfirms` -> this test and "fresh download URLs" failed
    expect([...h.confirmations.values()].map((c) => c.input).join()).not.toMatch(/Sara|download|files\.chat/);
  });
});
