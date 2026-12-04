import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeProvider } from '@credalent/ai';
import { log } from '@credalent/observability';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { DocumentUnreadable } from '../src/application/cvParse.ts';
import type { CvLayout } from '../src/domain/cv.ts';
import { cvStepCounts, type CountPorts } from './cvStepCounts.ts';

// AIV-P1-252: the counts-only CV command over the synthetic AIV-P1-155 golden CVs, with fake Document Intelligence and
// a fake model answering each case's recorded parse. No real CV, ever (AGENTS.md 1.1).

const dir = join(import.meta.dirname, '..', '..', '..', 'packages', 'ai', 'evals', 'evidence.parseCv');
type Golden = { sources: { text: string }[]; recorded: { output: unknown } };
const golden = (id: string) => parse(readFileSync(join(dir, `${id}.yaml`), 'utf8')) as Golden;
const pdf = { data: Buffer.from('%PDF-1.7 synthetic'), contentType: 'application/pdf' };
const layoutOf = (text: string): CvLayout => ({
  content: text,
  pages: [{ pageNumber: 1, unit: 'inch', spans: [{ offset: 0, length: text.length }], lines: [] }],
  styles: [],
});

/** Runs the command on `count` files, Document Intelligence reading `text` and the model answering `completion`. */
async function run(
  text: string,
  completion: string,
  options: { env?: Record<string, string | undefined>; count?: number; analyze?: CountPorts['analyze'] } = {},
) {
  const lines: string[] = [];
  const readFolder = vi.fn(async () => Array.from({ length: options.count ?? 1 }, () => pdf));
  const analyze = vi.fn(options.analyze ?? (async () => layoutOf(text)));
  const ports = vi.fn(() => ({ analyze, provider: fakeProvider({ completion }) }));
  const code = await cvStepCounts({
    env: options.env ?? { APP_ENV: 'local' },
    folder: '/synthetic/kristine-dela-cruz.pdf-folder',
    readFolder,
    ports,
    write: (line) => lines.push(line),
  });
  return { code, lines, readFolder, ports, analyze };
}
const replay = (id: string, options?: Parameters<typeof run>[2]) => {
  const g = golden(id);
  return run(g.sources[0]?.text ?? '', JSON.stringify(g.recorded.output), options);
};
const measure = (lines: string[], label: string) => lines.find((l) => l.trimStart().startsWith(label))?.trim();

afterEach(() => vi.restoreAllMocks());

describe('Feature: Per-step CV counts, counts only', () => {
  it('Scenario: Counts per step on a synthetic CV (Noura: 43 skills at every step)', async () => {
    const { code, lines } = await replay('noura-al-ketbi-personal-block');
    expect(code).toBe(0);
    expect(lines[0]).toMatch(
      /^evidence\.parseCv@\d+ · model \S+ · model answer \| after citation check \| after restoreSkills \| stored$/,
    );
    expect(lines[1]).toMatch(/^CV 1 · ok · [1-9]\d* tokens$/);
    expect(measure(lines, 'skills')).toBe('skills            43 | 43 | 43 | 43');
    expect(measure(lines, 'roles with dates')).toBe('roles with dates  2 | 2 | 2 | 2');
    expect(measure(lines, 'statements')).toMatch(/^statements\s+\d+ \| \d+ \| \d+ \| \d+$/);
  });

  it('Imran: every step counted, the bulleted skills kept', async () => {
    const { lines } = await replay('imran-qureshi-fragments');
    expect(lines[1]).toMatch(/^CV 1 · ok · /);
    expect(measure(lines, 'skills')).toMatch(/^skills\s+(\d+) \| \1 \| \d+ \| \d+$/);
    expect(measure(lines, 'roles ')).toBe('roles             2 | 2 | 2 | 2');
  });

  // SAFETY: mutation check: printed a stored skill's excerpt on its CV row -> this test failed
  // SAFETY: mutation check: printed the folder path in the header -> this test failed
  it('Scenario: The output holds counts only (standard output, standard error, log lines)', async () => {
    const stderr = vi.spyOn(process.stderr, 'write');
    const logged = (['info', 'warn', 'error'] as const).map((level) => vi.spyOn(log, level));
    const empty = await run('', '{}', { count: 0 });
    const { lines } = await replay('kristine-dela-cruz-two-columns');
    expect(lines[1]).toMatch(/^CV 1 · ok · /);
    const out = [
      ...lines,
      ...stderr.mock.calls.map((c) => String(c[0])),
      ...logged.flatMap((spy) => spy.mock.calls.map((c) => JSON.stringify(c))),
    ].join('\n');
    // The command's own labels are the output of a run on an empty folder: any other word is the CV's.
    const own = new Set(empty.lines.join(' ').split(/[^\p{L}]+/u));
    const words = (golden('kristine-dela-cruz-two-columns').sources[0]?.text ?? '').match(/\p{L}{4,}/gu) ?? [];
    for (const word of words.filter((w) => !own.has(w))) expect(out).not.toContain(word);
    expect(out.toLowerCase()).not.toContain('kristine');
    expect(out).not.toContain('/synthetic');
    expect(out).not.toMatch(/example\.com|\+44|7700 900/);
  });

  // SAFETY: mutation check: removed the try around readFolder -> this test failed (the error, with its path, rejected)
  it('A folder or file that cannot be read is reported without its path or name', async () => {
    const lines: string[] = [];
    const code = await cvStepCounts({
      env: { APP_ENV: 'local' },
      folder: '/synthetic/folder',
      readFolder: async () => {
        throw new Error("ENOENT: no such file or directory, open '/synthetic/folder/Kristine Dela Cruz.pdf'");
      },
      ports: () => ({ analyze: vi.fn(), provider: fakeProvider() }),
      write: (line) => lines.push(line),
    });
    expect(code).toBe(1);
    expect(lines).toEqual(['cv:counts could not read the folder or one of its files.']);
  });

  // The other two channels of the outline, "any file the command writes" and "any span": the command imports no
  // file-writing call and starts no telemetry SDK (`initTelemetry`), so the client's spans go nowhere.
  // SAFETY: mutation check: added `writeFile` to the script's node:fs/promises import -> this test failed
  it('writes no file and starts no telemetry exporter', () => {
    const source = readFileSync(join(import.meta.dirname, 'cvStepCounts.ts'), 'utf8');
    expect(source).not.toMatch(/\b(?:writeFile|appendFile|createWriteStream|writeFileSync|appendFileSync)\b/);
    expect(source).not.toMatch(/initTelemetry|@opentelemetry|@credalent\/observability\/init/);
  });

  // SAFETY: mutation check: opened the worker's database (`createDb(env.DATABASE_URL)`) before the run -> this test failed
  it('Scenario: Nothing is stored or sent onward (no DATABASE_URL, no storage)', async () => {
    const { code, lines } = await replay('noura-al-ketbi-personal-block', {
      env: { APP_ENV: 'local', DATABASE_URL: undefined, AZURE_STORAGE_BLOB_URL: undefined },
      count: 2,
    });
    expect(code).toBe(0);
    expect(lines.filter((l) => /^CV \d · ok · /.test(l))).toEqual([
      expect.stringMatching(/^CV 1 /),
      expect.stringMatching(/^CV 2 /),
    ]);
  });

  describe('Scenario Outline: A failed step is reported by step and kind, never by text', () => {
    it('Document Intelligence cannot read: unreadable, no counts', async () => {
      const { lines } = await run('', '{}', {
        analyze: async () => {
          throw new DocumentUnreadable();
        },
      });
      expect(lines[1]).toBe('CV 1 · unreadable · 0 tokens');
      expect(measure(lines, 'skills')).toBe('skills            - | - | - | -');
    });

    it('No name on its first lines: name not found, no model call', async () => {
      const { lines } = await run('SKILLS\nPlaywright, Cypress, k6\nWORK HISTORY\nQA Engineer\n', '{}');
      expect(lines[1]).toBe('CV 1 · name not found · 0 tokens');
    });

    it('An answer that fails the parseCv schema: refused (schema), with the model answer counted', async () => {
      const text = golden('noura-al-ketbi-personal-block').sources[0]?.text ?? '';
      const { lines } = await run(text, JSON.stringify({ skills: [], workHistory: [], statements: 'not a list' }));
      expect(lines[1]).toMatch(/^CV 1 · refused \(schema\) · [1-9]\d* tokens · 2 attempts$/);
      expect(measure(lines, 'skills')).toBe('skills            0 | - | - | -');
      expect(measure(lines, 'statements')).toBe('statements        - | - | - | -');
    });
  });

  // SAFETY: mutation check: removed the APP_ENV check -> this test failed (files read, ports built)
  it.each([['dev'], ['test'], ['prod'], [undefined]])(
    'Scenario: refuses to run with APP_ENV %s, before reading any file or calling any service',
    async (appEnv) => {
      const { code, readFolder, ports, analyze } = await replay('noura-al-ketbi-personal-block', {
        env: { APP_ENV: appEnv },
      });
      expect(code).toBe(2);
      expect(readFolder).not.toHaveBeenCalled();
      expect(ports).not.toHaveBeenCalled();
      expect(analyze).not.toHaveBeenCalled();
    },
  );
});
