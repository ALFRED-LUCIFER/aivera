import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentIntelligenceUnavailable, DocumentUnreadable } from '../application/cvParse.ts';
import { createDocumentIntelligence, DocumentIntelligenceRefused } from './documentIntelligence.ts';

// AIV-P1-172: how the adapter reads the service's answers. fetch is stubbed; a synthetic host and token only.
const DI = 'https://docintel.credalent.example';
const TOKEN = 'synthetic-entra-token';
const PDF = 'application/pdf';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const SECRET_TEXT = 'Huda Al Mansoori huda.almansoori@example.com';

const di = createDocumentIntelligence({ endpoint: DI, token: async () => TOKEN, wait: async () => undefined });
const answer = (status: number, body?: object) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body ? JSON.stringify(body) : null, { status })),
  );

afterEach(() => vi.unstubAllGlobals());

describe('createDocumentIntelligence', () => {
  it.each([401, 403])(
    'a %i is DocumentIntelligenceUnavailable with its status, so the worker retries it',
    async (status) => {
      answer(status, { error: { code: 'PermissionDenied', message: SECRET_TEXT } });
      const error = await di.analyze(Buffer.from('%PDF-1.7'), PDF).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DocumentIntelligenceUnavailable);
      expect(error).toMatchObject({ status, message: `Document Intelligence unavailable: http ${status}` });
    },
  );

  it('a 400 the document caused is DocumentUnreadable', async () => {
    answer(400, { error: { code: 'InvalidRequest', innererror: { code: 'InvalidContent' } } });
    await expect(di.analyze(Buffer.from('%PDF-1.7'), PDF)).rejects.toBeInstanceOf(DocumentUnreadable);
  });

  // SAFETY: mutation check: put the response body into DocumentIntelligenceRefused's message -> this test failed
  it("any other 4xx is DocumentIntelligenceRefused with the status only, never the service's message or the token", async () => {
    answer(400, { error: { code: 'InvalidArgument', message: SECRET_TEXT } });
    const error = await di.analyze(Buffer.from('%PDF-1.7'), PDF).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DocumentIntelligenceRefused);
    expect(error).toMatchObject({ status: 400, message: 'Document Intelligence request failed with 400' });
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toMatch(/Huda|example\.com|synthetic-entra/);
  });

  // SAFETY: mutation check: sent features=styleFont for every content type -> this test failed (the DOCX's URL had it)
  it('asks for font styles on a PDF only: the service refuses add-on features for a DOCX', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    await di.analyze(Buffer.from('%PDF-1.7'), PDF).catch(() => undefined);
    await di.analyze(Buffer.from('PK\x03\x04'), DOCX).catch(() => undefined);
    const [pdf, docx] = fetch.mock.calls.map((call) => new URL(String((call as unknown[])[0])));
    expect(pdf?.searchParams.get('features')).toBe('styleFont');
    expect(docx?.searchParams.has('features')).toBe(false);
    expect(docx?.searchParams.get('api-version')).toBe('2024-11-30');
  });
});
