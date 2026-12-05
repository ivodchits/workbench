// Improvement sessions (autonomous plan AM5.3): what a run that goes past its brief
// does with time nobody has a task for. Careful hardening, never churn:
//
// - **At most one a day per project.** A review is recorded on its run (`reviews`,
//   by local day), and every run of the project is checked before one starts.
// - **Review first, read-only.** The worker only reads and reports findings, each
//   with its evidence. Its branch never lands (`land_task` refuses it), so even a
//   stray edit can't reach the target.
// - **The importance bar.** The orchestrator judges each finding
//   (`judge_improvement`): real bugs, fragility and risk can pass; taste and churn
//   never do, and nothing passes without evidence. What passes becomes a queued
//   task, each with a post saying what and why. Nothing passing changes nothing, and
//   the feed says so.
//
// The review's instructions and the bar are `config/improvement.md` in Duck's
// workspace (you can read and edit it like Duck's prompts); `IMPROVEMENT_GUIDE` is
// its built-in default.

import type { Run, Task } from "../ipc/autonomous";
import { runSettings, type Review, type RunSettings } from "./settings";

export type { Review };

export const IMPROVEMENT_GUIDE = `# Improvement sessions

An autonomous run with no clear next task may spend its idle time on one improvement session a day per project: a read-only review first, then only what clears the bar below is built.

## The review

You're reviewing this project for problems worth fixing. This is a read-only review: change nothing. Don't edit, create or delete files, don't commit, and don't run anything that writes to the project (formatters, code generators, migrations, installs). You may read anything, search, and run the project's builds and tests when they leave its files as they are.

Look for what could hurt the project's users or its developers:
- real bugs: wrong results, crashes, data loss, races, unhandled errors on paths that happen;
- fragility: code that breaks on ordinary inputs or ordinary changes, missing checks at a boundary, tests that pass by accident;
- risk: security holes, secrets in the repo, unsafe defaults, dependencies or migrations that can fail badly.

Don't report taste: naming, formatting, style, "could be cleaner", rewrites to another pattern, or speculative features. The project's docs and plans say what it is meant to do: read them before judging something wrong.

Prove each finding. Give where it is (file and line), the evidence (the code path, a failing case, a test you ran, a log), and what happens because of it. Something you couldn't confirm is a question, not a finding: say so.

End with your findings, most important first, each as:

### <a short title>
- Kind: bug, fragility, risk, taste or churn
- Where: file:line
- Evidence: what shows it
- Impact: what happens because of it, and to whom
- Fix: the smallest change that would fix it

If you found nothing worth fixing, say so plainly. That is a good outcome.

## The bar

A finding passes only when all of these hold:
- It is a real bug, fragility or risk, never taste or churn.
- Its evidence shows it: a code path you can follow, a failing case, a test or a log. A hunch doesn't pass.
- It matters: it can happen in real use, and its impact is worth a change to the project.
- Its fix is small and contained, and doesn't go against the project's docs, plans or the user's words.

When in doubt, it doesn't pass. Nothing passing is a valid outcome: nothing changes.
`;

/** The guide's two parts: what the review worker is told, and the bar. */
export function guideParts(text: string): { review: string; bar: string } {
  const part = (title: string) => {
    const m = new RegExp(`^##\\s+${title}\\s*$`, "im").exec(text);
    if (!m) return "";
    const rest = text.slice(m.index + m[0].length);
    const next = /^##\s/m.exec(rest);
    return (next ? rest.slice(0, next.index) : rest).trim();
  };
  return { review: part("The review"), bar: part("The bar") };
}

/** Why `text` can't be the guide; empty when it can. */
export function guideProblems(text: string): string[] {
  const { review, bar } = guideParts(text);
  const out: string[] = [];
  if (!review) out.push('it needs a "## The review" section: what the review worker is told');
  if (!bar) out.push('it needs a "## The bar" section: what a finding must meet to be built');
  return out;
}

export const FINDING_KINDS = ["bug", "fragility", "risk", "taste", "churn"] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];
/** The kinds that can pass the bar; taste and churn never do. */
export const PASSING_KINDS: ReadonlySet<FindingKind> = new Set(["bug", "fragility", "risk"]);

/** The local day of `ms`, as `YYYY-MM-DD`. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The project's review on `day`, from any of its runs; null when there's none. */
export function reviewOn(runs: readonly Run[], projectId: string, day: string): { run: Run; review: Review } | null {
  for (const run of runs) {
    if (run.projectId !== projectId) continue;
    const review = runSettings(run.settings).reviews.find((r) => r.day === day);
    if (review) return { run, review };
  }
  return null;
}

/** The run's review on task `taskId`, if that task is one. */
export const reviewOf = (settings: RunSettings, taskId: string): Review | undefined => settings.reviews.find((r) => r.task === taskId);

export const REVIEW_TITLE = "Improvement review";

/** The review worker's first prompt: the guide's review part, the focus, and how a
 *  run's reviewer works (nothing committed, findings in its last reply). */
export function reviewPrompt(task: Pick<Task, "title" | "body">, guide: string): string {
  const { review } = guideParts(guide);
  return [
    task.title,
    ...(task.body.trim() ? [task.body.trim()] : []),
    review,
    "You're a reviewer in an autonomous run on this project, in a worktree of your own. Your work is the findings, not changes: commit nothing. When you're done, your last reply is the findings in the form above; the run's orchestrator reads it.",
  ].join("\n\n");
}

/** One finding, as the orchestrator judges it. */
export interface Finding {
  title: string;
  kind: FindingKind;
  where: string;
  evidence: string;
  impact: string;
  fix?: string;
  /** The orchestrator's verdict: build it. */
  build: boolean;
  /** Why it passes or doesn't. */
  why: string;
}

/** Evidence shorter than this doesn't show anything. */
const EVIDENCE_MIN = 20;

/** The bar's part code can check: why `f` can't be built, or null when it may. */
export function barRefusal(f: Finding): string | null {
  if (!f.build) return null;
  if (!PASSING_KINDS.has(f.kind)) return `"${f.title}" is ${f.kind}: taste and churn never pass the bar`;
  if (f.evidence.trim().length < EVIDENCE_MIN) return `"${f.title}" has no evidence to speak of: a finding passes only with what shows it`;
  if (!f.where.trim()) return `"${f.title}" doesn't say where it is`;
  if (!f.fix?.trim()) return `"${f.title}" has no fix: say the smallest change that fixes it`;
  return null;
}

/** A passing finding as a task's body: what to change, why, and how little. */
export function buildBody(f: Finding): string {
  return [
    `An improvement from the run's review: a ${f.kind} that passed the bar.`,
    `Where: ${f.where.trim()}`,
    `Evidence: ${f.evidence.trim()}`,
    `Impact: ${f.impact.trim()}`,
    `Fix: ${f.fix?.trim() ?? ""}`,
    `Why it passed: ${f.why.trim()}`,
    "Make the smallest change that fixes it, with a test that fails without it where one can. Nothing else: no refactors, renames or style changes around it.",
  ].join("\n");
}

/** The record of a judged review: every finding with its verdict. */
export function findingsText(day: string, review: Pick<Task, "title" | "id">, findings: readonly Finding[]): string {
  const head = `# ${review.title} (${review.id}), ${day}\n`;
  if (!findings.length) return `${head}\nThe review found nothing worth fixing.\n`;
  const one = (f: Finding, n: number) =>
    [
      `## ${n + 1}. ${f.title}: ${f.build ? "passed, built" : "didn't pass"}`,
      `- Kind: ${f.kind}`,
      `- Where: ${f.where.trim() || "(not given)"}`,
      `- Evidence: ${f.evidence.trim() || "(none)"}`,
      `- Impact: ${f.impact.trim() || "(not given)"}`,
      ...(f.fix?.trim() ? [`- Fix: ${f.fix.trim()}`] : []),
      `- Verdict: ${f.why.trim()}`,
    ].join("\n");
  return `${head}\n${findings.map(one).join("\n\n")}\n`;
}

/** The feed's line when nothing passed: nothing changes, and why. */
export function nothingPassedText(findings: readonly Finding[]): string {
  if (!findings.length) return "The improvement review found nothing worth fixing. Nothing changes.";
  const kinds = [...new Set(findings.map((f) => f.kind))];
  const tasteOnly = kinds.every((k) => !PASSING_KINDS.has(k));
  const n = findings.length;
  return `The improvement review found ${n} thing${n === 1 ? "" : "s"}${tasteOnly ? ` of ${kinds.join(" and ")} only` : ""}, and none cleared the bar (a real bug, fragility or risk, with evidence). Nothing changes.`;
}
