// A fresh context for the next plan step (efficiency plan N2): after `/clear` the
// session remembers nothing, so the prompt that follows has to stand alone: the
// plan's path, the step to work on, the user's note, and a look at git first.
// Shared by the composer's next ▸ (`panels/nextStep.ts`) and the autopilot's
// "fresh" policy. Pure text.

/** A path relative to the session's folder made absolute. */
export function planPathFor(path: string, workingDir: string): string {
  const p = path.trim();
  if (/^([a-zA-Z]:[\\/]|[\\/])/.test(p)) return p;
  const sep = workingDir.includes("\\") ? "\\" : "/";
  return `${workingDir.replace(/[\\/]+$/, "")}${sep}${p.replace(/^\.[\\/]/, "").replace(/[\\/]/g, sep)}`;
}

/** A step id in a plan's progress list: "N2", "AM3.2", "T4b", or a bare number. */
const STEP_ID = String.raw`([A-Z]{1,3}\d+(?:\.\d+)*[a-z]?|\d+)`;
const PROGRESS_LINE = new RegExp(String.raw`^\s*[-*]\s+\[( |x|X)\]\s+(?:Step\s+)?${STEP_ID}\b`, "i");

/** The plan's next step to work on: the first unticked progress line after
 *  `finished` when that step is listed, else the first unticked one; null when
 *  the plan has no such list. */
export function nextOpenStep(planText: string, finished: string | null): string | null {
  const rows: { id: string; done: boolean }[] = [];
  for (const line of planText.split(/\r?\n/)) {
    const m = PROGRESS_LINE.exec(line);
    if (m) rows.push({ id: m[2], done: m[1] !== " " });
  }
  const from = finished ? rows.findIndex((r) => r.id.toLowerCase() === finished.toLowerCase()) : -1;
  return rows.slice(from + 1).find((r) => !r.done)?.id ?? null;
}

export interface FreshStart {
  /** The plan file's path, when one is known. */
  plan: string | null;
  /** The step just finished. */
  finished: string | null;
  /** The step to work on now. */
  next: string | null;
  /** What to say: the usual phrase and the user's note, or autopilot's prompt. */
  said: string;
}

/** The prompt after `/clear`: what the session needs to pick up the plan cold. */
export function freshPrompt({ plan, finished, next, said }: FreshStart): string {
  const where: string[] = [];
  if (plan) where.push(`The plan is ${plan}.`);
  if (finished) where.push(`Step ${finished} is finished.`);
  if (next) where.push(`The step to work on now is ${next}.`);
  else if (plan) where.push(finished ? "Work on the step after it." : "Work on its first open step.");
  const look = plan ? "check git status first, then read the plan" : "check git status first";
  return [said.trim(), where.join(" "), `This is a fresh context: ${look}.`].filter(Boolean).join("\n\n");
}
