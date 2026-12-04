import { wrapLanguageModel } from 'ai';
import type { AiProvider } from './providers.ts';

// The counts-only hook of the per-step CV command (AIV-P1-252, `cv:counts` in @credalent/evidence): how many skills,
// roles, roles with dates and statements the model answered, before the citation check drops any. Only numbers leave
// here; the answer's text never reaches the caller.

/** A count is null when the answer has no such list (it is not JSON, or the field is not an array). */
export type ParseCvCounts = {
  skills: number | null;
  roles: number | null;
  dated: number | null;
  statements: number | null;
};

const length = (value: unknown) => (Array.isArray(value) ? value.length : null);

/** The counts of one `evidence.parseCv` answer as the model wrote it; null when it is not a JSON object. */
export function parseCvAnswerCounts(text: string): ParseCvCounts | null {
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    return null;
  }
  if (!answer || typeof answer !== 'object') return null;
  const { workHistory, skills, statements } = answer as Record<string, unknown>;
  return {
    skills: length(skills),
    roles: length(workHistory),
    dated: Array.isArray(workHistory)
      ? workHistory.filter((role: unknown) => (role as { dates?: unknown } | null)?.dates).length
      : null,
    statements: length(statements),
  };
}

/** `base` with each model answer's `parseCvAnswerCounts` handed to `seen` before the client checks the answer. */
export function parseCvCountingProvider(base: AiProvider, seen: (counts: ParseCvCounts | null) => void): AiProvider {
  return {
    ...base,
    languageModel: (deployment) => {
      const model = base.languageModel(deployment);
      if (typeof model === 'string') throw new Error('parseCvCountingProvider needs a model, not a model id');
      return wrapLanguageModel({
        model,
        middleware: {
          wrapGenerate: async ({ doGenerate }) => {
            const result = await doGenerate();
            seen(
              parseCvAnswerCounts(result.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')),
            );
            return result;
          },
        },
      });
    },
  };
}
