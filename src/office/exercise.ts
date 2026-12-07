// The Exercise panel (tutors plan T2.1): for a tutor whose manifest declares `test` (the
// C++ tutor's `tools/check.py`), the exercise in hand (the dashboard's `exercise`), **Run
// tests** (`test` with `{exercise}`, through the office's tutor endpoint) and the result:
// the build log when it didn't build, else a ✓/✗ line per test with each failure's detail.
// **Open in Workbench** opens the exercise's README in Workbench's editor, the project's
// file tree beside it (an `openFile` action: a path in the project, never out of it).
//
// `test`'s shape: `{ exercise, build: "ok"|"error", log, tests: [{ name, ok, detail }] }`.
// A failing build is a result, not an error: the repo's tool exits 0 with `build: "error"`.

import { el } from "../pwa/dom";
import type { RunCommand } from "./review";

export interface TestCase {
  name: string;
  ok: boolean;
  detail: string;
}

export interface TestResult {
  exercise: string | null;
  build: "ok" | "error";
  log: string;
  tests: TestCase[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `test`'s output, or null when it isn't the shape. */
export function readTestResult(v: unknown): TestResult | null {
  if (!isRecord(v) || (v.build !== "ok" && v.build !== "error")) return null;
  const tests = (Array.isArray(v.tests) ? v.tests : []).flatMap((t): TestCase[] =>
    isRecord(t) && typeof t.ok === "boolean" ? [{ name: typeof t.name === "string" && t.name ? t.name : "a test", ok: t.ok, detail: typeof t.detail === "string" ? t.detail : "" }] : [],
  );
  return { exercise: typeof v.exercise === "string" ? v.exercise : null, build: v.build, log: typeof v.log === "string" ? v.log : "", tests };
}

/** A result in a few words. */
export function testSummary(r: TestResult): string {
  if (r.build === "error") return "It didn't build.";
  if (!r.tests.length) return "It built, but no tests ran.";
  const passed = r.tests.filter((t) => t.ok).length;
  return passed === r.tests.length ? `All ${passed} tests pass.` : `${passed} of ${r.tests.length} tests pass.`;
}

/** An exercise name `test`'s `{exercise}` may take (the core's placeholder rule). */
export const exerciseOk = (name: string): boolean => /^[A-Za-z0-9_.\-/]{1,64}$/.test(name);

/** Where an exercise's README is, from the project's root. */
export const exerciseReadme = (name: string): string => `exercises/${name}/README.md`;

export interface ExerciseDeps {
  tutor: string;
  run: RunCommand;
  /** Opens a file of the tutor's project in Workbench's editor; false when it can't. */
  open(path: string): boolean;
}

export interface ExercisePanel {
  root: HTMLElement;
  /** The exercise in hand, from the dashboard; null with none. */
  set(exercise: string | null): void;
}

export function createExercisePanel(deps: ExerciseDeps): ExercisePanel {
  const root = el("section", "exercise");
  const name = el("p", "name");
  const runB = el("button", "run", "Run tests");
  const openB = el("button", "", "Open in Workbench");
  runB.type = openB.type = "button";
  openB.title = "the exercise's README in Workbench's editor, its files beside it";
  const buttons = el("div", "buttons");
  buttons.append(runB, openB);
  const out = el("div", "result");
  root.append(el("h3", "", "Exercise"), name, buttons, out);

  let exercise: string | null = null;
  let running = false;
  /** The result shown, and the exercise it's for. */
  let shown: string | null = null;

  function paint(): void {
    name.textContent = exercise ?? "No exercise in hand yet: a lesson gives you one.";
    name.classList.toggle("muted", !exercise);
    runB.disabled = !exercise || running;
    openB.disabled = !exercise;
    runB.textContent = running ? "Building and testing…" : "Run tests";
  }

  function result(r: TestResult): void {
    const parts: HTMLElement[] = [el("p", r.build === "ok" && r.tests.length && r.tests.every((t) => t.ok) ? "summary pass" : "summary fail", testSummary(r))];
    if (r.build === "error") {
      parts.push(el("pre", "log", r.log || "(the build printed nothing)"));
    } else {
      const ul = el("ul", "tests");
      for (const t of r.tests) {
        const li = el("li", t.ok ? "pass" : "fail");
        li.append(el("span", "mark", t.ok ? "✓" : "✗"), el("span", "", t.name));
        if (!t.ok && t.detail) li.append(el("pre", "detail", t.detail));
        ul.append(li);
      }
      parts.push(ul);
    }
    out.replaceChildren(...parts);
    // A compiler's error is at the end of its log.
    const log = out.querySelector("pre.log");
    if (log) log.scrollTop = log.scrollHeight;
  }

  runB.onclick = async () => {
    if (!exercise || running) return;
    const ex = exercise;
    running = true;
    paint();
    out.replaceChildren(el("p", "muted", "Building in WSL and running the tests; this can take a minute…"));
    const a = await deps.run(deps.tutor, "test", { exercise: ex });
    running = false;
    paint();
    if (ex !== exercise) return;
    shown = ex;
    if (!a.ok) return void out.replaceChildren(el("p", "summary fail", `The tests couldn't be run: ${a.error}.`));
    const r = readTestResult(a.value);
    if (!r) return void out.replaceChildren(el("p", "summary fail", "`test` didn't print a result Workbench can read."));
    result(r);
  };
  openB.onclick = () => {
    if (exercise && !deps.open(exerciseReadme(exercise))) out.replaceChildren(el("p", "summary fail", "Not connected to Workbench."));
  };

  paint();
  return {
    root,
    set(next) {
      const ex = next && exerciseOk(next) ? next : null;
      if (ex === exercise) return;
      exercise = ex;
      // A result for another exercise isn't this one's.
      if (shown !== ex) out.replaceChildren();
      paint();
    },
  };
}
