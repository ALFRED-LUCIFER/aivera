// `pnpm --filter @credalent/evidence cv:counts <folder>` (AIV-P1-252): each CV file in a folder through the worker job
// `evidence.cv.parse`'s path (cvParse.ts), printing only counts per step, so a step that cuts or adds skills is named
// without any CV text leaving the machine. Prints no CV word, file name, path, name, email or phone; writes no file;
// reaches no database, Blob, outbox, queue or telemetry exporter. APP_ENV=local only.
import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  BudgetExceeded,
  ContentFiltered,
  createAiClient,
  detectUnusualContent,
  InvalidCitation,
  modelOf,
  PARSE_CV_VERSION,
  parseCvRequest,
  parseCvCountingProvider,
  providerFromEnv,
  SchemaMismatch,
  SourceTooLong,
  UncitedOutput,
  type AiProvider,
  type ParseCvCounts,
} from '@credalent/ai';
import { liveTaskTokenCap } from '@credalent/ai/evals';
import {
  DocumentIntelligenceUnavailable,
  DocumentUnreadable,
  type DocumentIntelligencePort,
} from '../src/application/cvParse.ts';
import {
  CV_LIMIT,
  CV_ROLE_LIMIT,
  cvClaims,
  inSource,
  isSkillMention,
  looksLike,
  nameFromCv,
  restoreSkills,
  type CvExtraction,
} from '../src/domain/cv.ts';
import { createDocumentIntelligence } from '../src/infrastructure/documentIntelligence.ts';

export const STEPS = ['model answer', 'after citation check', 'after restoreSkills', 'stored'] as const;
const MEASURES: [keyof ParseCvCounts, string][] = [
  ['skills', 'skills'],
  ['roles', 'roles'],
  ['dated', 'roles with dates'],
  ['statements', 'statements'],
];
export type Row = { outcome: string; tokens: number; attempts: number; steps: (ParseCvCounts | null)[] };
export type CountPorts = { analyze: DocumentIntelligencePort['analyze']; provider: AiProvider };
type CvFile = { data: Buffer; contentType: string };

/** Same cap as `pnpm ai:eval --live` (ADR-006 point 2), per CV; never the workspace budget. */
const cap = liveTaskTokenCap['evidence.parseCv'];
if (cap === undefined) throw new Error('No live token cap for evidence.parseCv in @credalent/ai/evals');
const TOKEN_CAP: number = cap;
const WORKSPACE = '0190d4a2-0000-7000-8000-00000c0c0c75'; // a fixed opaque id on the client's spans; nothing is stored
const CONTENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/** Why the call failed, as a fixed word: never the error's message. */
function refusal(error: unknown): string {
  if (error instanceof SchemaMismatch) return 'refused (schema)';
  if (error instanceof UncitedOutput || error instanceof InvalidCitation) return 'refused (citation)';
  if (error instanceof ContentFiltered) return 'refused (content filter)';
  if (error instanceof SourceTooLong) return 'too long';
  if (error instanceof BudgetExceeded) return 'over token cap';
  return 'unavailable (model)';
}

/** One CV through the worker's steps (cvParse.ts `parseCv`), up to the step it ends at. */
export async function countCv(file: CvFile, { analyze, provider }: CountPorts): Promise<Row> {
  const row: Row = { outcome: 'ok', tokens: 0, attempts: 0, steps: STEPS.map(() => null) };
  if (!looksLike(file.contentType, file.data)) return { ...row, outcome: 'unreadable' };
  let layout;
  try {
    layout = await analyze(file.data, file.contentType);
  } catch (error) {
    if (error instanceof DocumentUnreadable) return { ...row, outcome: 'unreadable' };
    // The HTTP status only: never the service's message, which can quote the document.
    const status = error instanceof DocumentIntelligenceUnavailable ? error.status : undefined;
    return { ...row, outcome: `unavailable (Document Intelligence${status ? ` ${status}` : ''})` };
  }
  const text = layout.content;
  if (!text.trim()) return { ...row, outcome: 'unreadable' };
  const instructions = detectUnusualContent(text);
  // No candidate record here, so the CV's name is the only one to redact: every CV is treated as an unnamed applicant's
  // (AIV-P1-090), where the worker ends only those; a named applicant's CV without a name line would go on there.
  const name = nameFromCv(text);
  if (!name) return { ...row, outcome: 'name not found' };

  let spent = 0;
  const ai = createAiClient({
    // The first answer: a retry after a rejection is counted in `attempts`, and its tokens in `tokens`.
    provider: parseCvCountingProvider(provider, (counts) => {
      if (++row.attempts === 1) row.steps[0] = counts;
    }),
    budget: { spentToday: async () => ({ spent, limit: TOKEN_CAP }), add: async (_w, _d, t) => void (spent += t) },
  });
  let extraction: CvExtraction;
  try {
    extraction = await ai.generateStructured({
      ...parseCvRequest([{ id: 'cv', kind: 'cv', text }]),
      workspaceId: WORKSPACE,
      identifiers: { names: [name], emails: [], phones: [] },
    });
  } catch (error) {
    return { ...row, tokens: spent, outcome: refusal(error) };
  }
  const checked = {
    skills: extraction.skills.length,
    roles: extraction.workHistory.length,
    dated: extraction.workHistory.filter((w) => w.dates).length,
    statements: extraction.statements.length,
  };
  // The skills cvClaims keeps and anchors restoreSkills on: each found in the CV where its citation is.
  const located = extraction.skills.flatMap((s) =>
    s.citations.slice(0, 1).flatMap((c) => inSource(text, s.skill, c.start, c.end) ?? []),
  );
  const restored = restoreSkills(
    text,
    located.map((s) => s.value),
  ).length;
  const { claims } = cvClaims(extraction, layout, instructions);
  const roles = claims.filter((c) => c.limit === CV_ROLE_LIMIT);
  row.steps[1] = checked;
  row.steps[2] = { ...checked, skills: located.length + restored };
  row.steps[3] = {
    skills: claims.filter(isSkillMention).length,
    roles: roles.length,
    // shortcut: a stored role's date is read as a year in its excerpt (the date is joined to the role's excerpt); read
    // the item's own date field once roles store their date apart (AIV-P1-251).
    dated: roles.filter((r) => /\b(?:19|20)\d{2}\b/.test(r.excerpt)).length,
    statements: claims.filter((c) => c.limit === CV_LIMIT).length,
  };
  return { ...row, tokens: spent };
}

const cell = (counts: ParseCvCounts | null, key: keyof ParseCvCounts) => String(counts?.[key] ?? '-');

/** The rows as text: "CV n" labels and counts only. "model answer" is the first attempt's. */
function format(rows: Row[]): string[] {
  return [
    `${PARSE_CV_VERSION} · model ${modelOf('evidence.parseCv')} · ${STEPS.join(' | ')}`,
    ...rows.flatMap((row, i) => [
      `CV ${i + 1} · ${row.outcome} · ${row.tokens} tokens${row.attempts > 1 ? ` · ${row.attempts} attempts` : ''}`,
      ...MEASURES.map(([key, label]) => `  ${label.padEnd(17)} ${row.steps.map((s) => cell(s, key)).join(' | ')}`),
    ]),
  ];
}

/** Exit code: 2 outside APP_ENV=local (before any file is read or any service is asked), 1 on a usage error. */
export async function cvStepCounts(input: {
  env: Record<string, string | undefined>;
  folder: string | undefined;
  readFolder: (folder: string) => Promise<CvFile[]>;
  ports: () => CountPorts;
  write: (line: string) => void;
}): Promise<number> {
  const { env, write } = input;
  if (env['APP_ENV'] !== 'local') {
    write('cv:counts runs only with APP_ENV=local (a developer machine).');
    return 2;
  }
  if (!input.folder) {
    write('Usage: APP_ENV=local pnpm --filter @credalent/evidence cv:counts <folder>');
    return 1;
  }
  const ports = input.ports();
  let files: CvFile[];
  try {
    files = await input.readFolder(input.folder);
  } catch {
    // A file system error names the path or a file, which can be a person's name: never printed.
    write('cv:counts could not read the folder or one of its files.');
    return 1;
  }
  const rows: Row[] = [];
  // One at a time: a CV's tokens are its own, and a run stays within one CV's cap per file.
  for (const file of files) rows.push(await countCv(file, ports));
  for (const line of format(rows)) write(line);
  return 0;
}

/** The folder's PDF and Word files, in name order; other files are skipped. */
async function readFolder(folder: string): Promise<CvFile[]> {
  const names = (await readdir(folder)).toSorted();
  const files: CvFile[] = [];
  for (const name of names) {
    const contentType = CONTENT_TYPES[name.split('.').at(-1)?.toLowerCase() ?? ''];
    if (contentType) files.push({ data: await readFile(join(folder, name)), contentType });
  }
  return files;
}

/** Document Intelligence's Entra token from `az login`: the resource has no keys. */
const azToken = async () =>
  execFileSync(
    'az',
    [
      'account',
      'get-access-token',
      '--resource',
      'https://cognitiveservices.azure.com',
      '--query',
      'accessToken',
      '-otsv',
    ],
    { encoding: 'utf8' },
  ).trim();

/** Document Intelligence and the model from the environment. */
function portsFromEnv(env: Record<string, string | undefined>): CountPorts {
  const endpoint = env['AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT'];
  if (!endpoint) throw new Error('Set AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT');
  return { analyze: createDocumentIntelligence({ endpoint, token: azToken }).analyze, provider: providerFromEnv(env) };
}

if (import.meta.main)
  process.exitCode = await cvStepCounts({
    env: process.env,
    // pnpm runs the script in the package folder; INIT_CWD is where it was called from.
    folder: process.argv[2] && resolve(process.env['INIT_CWD'] ?? process.cwd(), process.argv[2]),
    readFolder,
    ports: () => portsFromEnv(process.env),
    write: (line) => process.stdout.write(`${line}\n`),
  });
