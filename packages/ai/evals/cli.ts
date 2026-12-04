// pnpm ai:eval [--task <name>] [--live [--repeat <n>]] [--dir <golden dir>] [--out <results.json>] (AIV-P0-029).
// --repeat runs each task's cases n times live and reports each mapping case's spread (AIV-P1-160); it gates nothing.
// Scores the recorded answers by default: deterministic, free and offline. --live asks the dev AI deployment instead
// (ADR-011: synthetic data only), each task within its own liveTaskTokenCap (AIV-P1-211). Exits 1 when a threshold
// fails or a case meets a spent budget, 2 on a usage error.
import { appendFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { deployments } from '../src/config.ts';
import { providerFromEnv } from '../src/providers.ts';
import { aiServiceFromEnv } from '../src/service.ts';
import { liveTaskTokenCap, taskThresholds } from './config.ts';
import { loadGolden, loadJudgeCases } from './golden.ts';
import { judgePrompt, matchPrompt, runEval, spreadLine, suggestionPrompt, summaryTable, tokenTotals } from './run.ts';

const usage = (message: string): never => {
  console.error(
    `${message}\nUsage: pnpm ai:eval [--task <name>] [--live [--repeat <n>]] [--dir <golden dir>] [--out <file.json>]`,
  );
  process.exit(2);
};

const { values } = parseArgs({
  options: {
    task: { type: 'string' },
    live: { type: 'boolean', default: false },
    dir: { type: 'string', default: import.meta.dirname },
    out: { type: 'string' },
    repeat: { type: 'string' },
  },
});
// Recorded answers never change between runs, so a repeat without the model would report no spread at all.
if (values.repeat !== undefined && !values.live) usage('--repeat needs --live');
const repeat = Number(values.repeat ?? 1);
// Each pass gets its own task caps, so a repeat spends up to `repeat` times liveTaskTokenCap: kept small.
if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10) usage('--repeat needs a whole number of runs, 1 to 10');

// AIV-P2-084: the judge's own golden cases run as the pseudo-task evals.judge.
const JUDGE = 'evals.judge';
const { golden, judgeCases } = (() => {
  try {
    const loaded = loadGolden(values.dir);
    return { golden: loaded, judgeCases: loadJudgeCases(values.dir, loaded) };
  } catch (error) {
    return usage(error instanceof Error ? error.message : 'invalid golden set');
  }
})();
for (const task of golden.keys()) if (!taskThresholds[task]) usage(`No thresholds for task ${task} in evals/config.ts`);
// Before any scoring, so a typo is a usage error (exit 2), never a failed threshold, and a live run spends nothing.
for (const [task, cases] of golden)
  for (const c of cases)
    if (c.group !== undefined && !taskThresholds[task]?.groups?.[c.group])
      usage(`${task}/${c.id}: no group ${c.group} in evals/config.ts`);
if (values.task && !golden.has(values.task) && !(values.task === JUDGE && judgeCases.length))
  usage(`No golden cases for task ${values.task}`);
const tasks = [...golden].filter(([task]) => !values.task || task === values.task);

// Dev and local only: the golden set is synthetic, but a run must never spend a pilot workspace's model.
if (values.live && process.env['APP_ENV'] !== 'dev' && process.env['APP_ENV'] !== 'local')
  usage('--live needs APP_ENV=dev or local');
const live = values.live
  ? { provider: providerFromEnv(process.env), service: aiServiceFromEnv(process.env), caps: liveTaskTokenCap }
  : undefined;

const reports = await runEval(
  tasks,
  !values.task || values.task === JUDGE ? judgeCases : [],
  live,
  console.log,
  repeat,
);

const spreads = reports.flatMap((report) => report.spreads ?? []).map(spreadLine);
const summary = `${reports.length ? summaryTable(reports) : 'No task ran.'}${spreads.length ? `\n\n${spreads.join('\n')}` : ''}`;
console.log(`\n${summary}`);
// A case a spent budget stopped has failed its task (evaluateTask), so a starved run exits 1 too.
const passed = reports.every((report) => report.passed);
const stepSummary = process.env['GITHUB_STEP_SUMMARY'];
if (stepSummary) appendFileSync(stepSummary, `### AI eval (${values.live ? 'live' : 'recorded'})\n\n${summary}\n`);
if (values.out) {
  const at = new Date().toISOString();
  const mode = values.live ? 'live' : 'recorded';
  // The judge's prompt id and the deployments' models, so a trend can tell a prompt change from a model change.
  const versions = { judge: judgePrompt.id, match: matchPrompt.id, suggestion: suggestionPrompt.id, deployments };
  const tokens = tokenTotals(reports);
  const results = { at, mode, commit: process.env['GITHUB_SHA'], versions, passed, tokens, reports };
  writeFileSync(values.out, `${JSON.stringify(results, null, 2)}\n`);
}
process.exit(passed ? 0 : 1);
