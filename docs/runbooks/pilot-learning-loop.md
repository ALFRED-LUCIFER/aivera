# Pilot learning loop

AIV-P1-128. How the pilot's signals become better prompts and rules, without a single real candidate value leaving the pilot ([ADR-017](../adr/ADR-017-environments-and-telemetry.md) point 9, AGENTS.md 1.1 and 1.2). The signals are counts, rates and reason codes; every fix is tested on a **new synthetic** eval case; a person approves every change.

## What is never copied out of the pilot

Not into a ticket, a pull request, a commit, an eval case, a chat with an AI assistant, a screenshot or a note:

- names of candidates, recruiters, hiring owners or clients;
- contact details (email, phone, address, profile links);
- CV or document text, and any excerpt of it;
- employers, schools and job titles taken from a CV;
- repository names or URLs, portfolio hosts and commit messages;
- interview notes, transcripts and scorecard comments;
- job descriptions and rubric text written by the pilot's recruiters;
- recruiter free text (feedback comments, evidence request wording, decision reasons);
- screenshots or screen recordings of any pilot screen;
- raw model inputs or outputs (prompts as sent, answers as returned).

What may leave: task names, prompt template versions, deployment names, reason codes, counts and rates, and alert names. Opaque ids (workspace, job, candidate, output) stay inside Credalent's tools (the operator console, the pilot workbook, the pilot database); never paste them into a ticket, a pull request or any outside tool.

## Weekly review

30 minutes, owner and developer, same day each week.

**Inputs**, all aggregate:

1. The pilot "Credalent AI quality · pilot" workbook (AIV-P1-125, [monitoring runbook](monitoring.md)): per task, template version and deployment, calls, ok rate, schema-reject rate, citation-failure rate, fallback rate, latency and cost.
2. `/ops/quality`, "Scoring quality" in the operator console (AIV-P1-127): recruiter feedback per template version (helpful, not helpful, corrected), reason codes, and interview outcomes against prior evidence (confirmed, contradicted, new evidence). It counts the last 30 days only, and shows "Too few to show" for any cell under 5 signals, so a small workspace's counts are not visible on their own. Write each week's figures in the review notes: this week's count minus last week's approximates the week.
3. The week's alerts: every one of the pilot's `alert-credalent-*` alerts that fired, from the alert emails or Monitor, Alerts.
4. Test's nightly results. No nightly run is scheduled yet; until one is, read the latest `ai-eval-live` run on `main` (synthetic golden set against the dev deployment) and the last test deploy's smoke test.

**Output**: one ticket per finding (`ticket-writer` agent), each naming the **task** (`assessment.explainRanking`), the **template version** (`assessment.explainRanking@8`), the **reason codes** and the **rates or counts** that opened it, with the window they cover. A finding below every threshold can still become a ticket when the owner decides so; write down why.

## Thresholds that open a ticket

Proposed; the owner confirms or changes them after the first month.

| Signal                                            | Opens a ticket when                                                               | Read it in                                                          |
| ------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| "Not helpful" share for one template version      | above 30% over at least 30 rated outputs                                          | `/ops/quality`                                                      |
| One reason code                                   | 5 or more times in one week (any task, any version)                               | `/ops/quality`, the 30-day count against last week's note           |
| Schema-reject or citation-failure rate for a task | above its alert line ([monitoring runbook](monitoring.md)) on two days in a row   | AI quality workbook                                                 |
| Interviews contradicting prior evidence           | contradicted above 20% of confirmed and contradicted, over at least 10 scorecards | `/ops/quality` (it does not split strong from other prior evidence) |

A threshold only opens a ticket. **No threshold, rate or count changes a prompt or a rule by itself** (AGENTS.md 1.5): a person writes the change and a person approves it.

## From signal to synthetic eval case

Example: the weekly notes show 6 new corrections with `claim_treated_as_evidence` on `assessment.explainRanking@8` in one week.

1. **Describe the pattern in task, template version, reason codes and counts only.** "6 corrected outputs on `assessment.explainRanking@8` this week carry `claim_treated_as_evidence`; recruiters say a statement presented a claim as shown work." The owner and developer never open workspace data (operators see no candidate data, [ADR-012](../adr/ADR-012-operator-console.md)). If the pattern needs a case read to be understood, ask the recruiter who corrected it, a member of that workspace, to describe only the shape of the failure ("a statement cites a CV claim as if it were a commit"), never its words.
2. **Write a new synthetic case** that reproduces the pattern, from a persona in [`personas.md`](../00-product/personas.md) (for this example, Maria Santos, whose evidence is claims only). Fresh text, written for the case: never edited from a real CV, job description, interview note or model answer. Emails `@example.com`, hosts `.credalent.example`.
3. **Add it to the golden set** as `packages/ai/evals/<task>/<persona>-<pattern>.yaml` (here `packages/ai/evals/assessment.explainRanking/maria-claim-cited-as-commit.yaml`; `maria-claims-only.yaml` already exists), with its sources, its `expected` outcome (field match, safety and judge rubric that fail on the pattern) and a `recorded` answer. Check that the case **fails** on the current prompt before you change it: a case that cannot fail proves nothing (AGENTS.md 2.5).
4. **Change the prompt or rule**, bump the template version, and re-record every stale case: today by asking the dev deployment live ([ADR-006](../adr/ADR-006-ai-on-azure-foundry.md) point 8); once AIV-P1-110 (#536) lands, with its record command.
5. **Run `pnpm ai:eval`** (and `pnpm ai:eval --task <task> --live` against dev for the changed task). Every gate must be green, the new case included.
6. **Open one PR** holding the new case and the prompt or rule change together, linking the ticket. The PR body cites the ticket's counts and reason codes, never a pilot value.
7. **A person approves the change** in review, and the owner decides when it ships to the pilot. After it ships, the next weekly reviews watch the new template version's rates.

## Who decides

The owner approves every prompt and rule change and every threshold. The developer proposes. An AI assistant may draft the case and the change in a PR; it never reads pilot data to do so, and its output is reviewed like any other code.
