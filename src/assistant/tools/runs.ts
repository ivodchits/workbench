// Autonomous runs, for Duck (autonomous plan AM6.3). Duck is your assistant, not
// a run's orchestrator: it reads how a run is going (`run_status`) and passes your
// words into it (`tell_run`), where they land in the run's feed and inbox as if
// you'd typed them there. It starts one on your word (`start_autonomous`, AM7.2):
// "run demiurge autonomously" needs no tasks, as the run then continues the
// project's unfinished work (AM7.3). A run's news reaches you through Duck's announcer
// (`autonomous/duckNews.ts`), so it is said aloud by Duck's usual rules.
//
// What reaches a run as your words must be your words: `tell_run` takes them quoted
// from your latest message (or an open decision's option, to answer it). The
// orchestrator acts on what you say, so nothing Duck read elsewhere (a web page,
// a mail) can reach it dressed as you.

import { z } from "zod";

import type { Decision, Post, Run, Task } from "../../ipc/autonomous";
import { dueWords, KIND_WORD } from "../../autonomous/decisionWords";
import { YOURS } from "../../autonomous/scheduler";
import { settingsPatch, type Away, type Brain, type RunSettings } from "../../autonomous/settings";
import type { RunStore } from "../../autonomous/store";
import type { ProjectRef } from "../port";
import { defineTool, type ToolContext } from "./registry";

/** What the tools read and act through: the app's run store. */
export type DuckRuns = Pick<RunStore, "runs" | "run" | "live" | "tasks" | "decisions" | "posts" | "say" | "answer"> & Partial<Pick<RunStore, "settings" | "start">>;

/** A machine's name by its fleet id, or null when it isn't one of the user's now. */
type MachineName = (id: string) => string | null;

const STATE_WORD: Record<Run["state"], string> = { running: "running", paused: "stopped", finishing: "finishing", off: "off" };
/** The newest posts run_status shows. */
export const STATUS_POSTS = 8;
const TASKS_SHOWN = 30;

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const when = (ms: number) => new Date(ms).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
const firstLine = (s: string) => s.split("\n").find((l) => l.trim())?.trim() ?? "";

function projectsOf(ctx: Pick<ToolContext, "port">): ProjectRef[] {
  try {
    return ctx.port.listProjects();
  } catch {
    return [];
  }
}

/** A project named by the user: by its name, case aside, else the one whose name
 *  holds the words. */
function findProject(projects: readonly ProjectRef[], name: string): ProjectRef {
  const want = name.trim().toLowerCase();
  const exact = projects.filter((p) => p.name.toLowerCase() === want);
  const near = exact.length ? exact : projects.filter((p) => p.name.toLowerCase().includes(want));
  if (near.length === 1) return near[0];
  if (!near.length) throw new Error(`no project "${name}"`);
  throw new Error(`"${name}" could be ${near.map((p) => p.name).join(", ")}: which one?`);
}

/** A task in a line: where it runs when that isn't the run's home (AM6.6), and the
 *  machine it waits for (AM6.5). */
const taskLine = (t: Task, machine: (id: string) => string, away: Away | undefined) => ({
  title: t.title,
  state: t.state,
  ...(!YOURS.has(t.source) && { chosenByRun: true }),
  ...(t.machine && { machine: machine(t.machine) }),
  ...(away && away.why !== "project" && { waitsFor: machine(away.machine) }),
});

const decisionLine = (d: Decision, run: Run, tasks: readonly Task[], now: number) => {
  const task = d.taskId ? tasks.find((t) => t.id === d.taskId) : undefined;
  const by = dueWords(d, run.state, now);
  return {
    id: d.id,
    kind: KIND_WORD[d.kind],
    question: cut(d.question, 400),
    ...(d.context && { context: cut(d.context, 400) }),
    ...(task && { task: task.title }),
    ...(d.options.length && { options: d.options.map((o) => o.label) }),
    ...(d.defaultOption && { default: d.defaultOption }),
    waitingMin: Math.max(0, Math.round((now - d.created) / 60_000)),
    ...(by && { byItself: by }),
  };
};

const postLine = (p: Post, tasks: readonly Task[]) => {
  const task = p.taskId ? tasks.find((t) => t.id === p.taskId) : undefined;
  return { at: when(p.at), kind: p.kind, by: p.author, text: cut(p.body, 300), ...(task && { task: task.title }) };
};

/** A run as run_status tells it. */
export async function runReport(runs: DuckRuns, run: Run, projectName: string | null, now = Date.now(), machineName: MachineName = () => null) {
  const [tasks, decisions, posts] = await Promise.all([runs.tasks(run.id), runs.decisions(run.id, true), runs.posts(run.id, null, STATUS_POSTS)]);
  const count = (...states: Task["state"][]) => tasks.filter((t) => states.includes(t.state)).length;
  const ordered = [...tasks].sort((a, b) => a.ord - b.ord);
  const settings = runs.settings?.(run.id);
  const machine = (id: string) => machineName(id) ?? "another machine";
  const elsewhere = tasks.some((t) => t.machine);
  return {
    project: projectName ?? run.projectId,
    // Where the run lives, once a task is on another machine.
    ...(elsewhere && settings?.home && { home: settings.home.name }),
    state: STATE_WORD[run.state],
    brief: cut(firstLine(run.brief), 200),
    started: when(run.started),
    ...(run.ended !== null && { ended: when(run.ended) }),
    ...(run.endReason && { endReason: run.endReason }),
    spentUsd: Math.round(run.spentUsd * 100) / 100,
    counts: {
      working: count("running", "landing"),
      blockedOnYou: count("blocked"),
      queued: count("queued"),
      landed: count("landed"),
      failed: count("failed"),
      dropped: count("dropped"),
    },
    tasks: ordered.slice(0, TASKS_SHOWN).map((t) => taskLine(t, machine, settings?.away[t.id])),
    ...(ordered.length > TASKS_SHOWN && { moreTasks: ordered.length - TASKS_SHOWN }),
    decisionsWaitingForYou: decisions
      .filter((d) => d.state === "open")
      .sort((a, b) => a.created - b.created)
      .map((d) => decisionLine(d, run, tasks, now)),
    latestPosts: [...posts].sort((a, b) => a.id - b.id).map((p) => postLine(p, tasks)),
  };
}

export const runStatus = defineTool({
  name: "run_status",
  description:
    "How the user's autonomous runs are going. An autonomous run is a project's work done by an orchestrator and its worker sessions while the user is away; it has a brief, a board of tasks, decisions waiting for the user, and a feed of posts. Gives each run's state, tasks (a task's machine when it runs on another of the user's machines than the run's home, and the machine it waits for when that one is off), the decisions waiting (with their ids and options, for tell_run) and the newest posts. Without a project: every run that's on, else the latest one. Summarize it in a few sentences; say first what needs them.",
  schema: z.object({ project: z.string().optional().describe("The run's project, by name. Omit for every run that's on.") }),
  tier: "read",
  async run({ project }, ctx) {
    const runs = ctx.runs;
    if (!runs) return "Autonomous runs aren't available here.";
    const projects = projectsOf(ctx);
    const name = (id: string) => projects.find((p) => p.id === id)?.name ?? null;
    let chosen: Run[];
    if (project) {
      const p = findProject(projects, project);
      const theirs = runs.runs(p.id);
      if (!theirs.length) return `${p.name} has never had an autonomous run.`;
      const live = theirs.filter((r) => r.state !== "off");
      chosen = live.length ? live : [theirs[0]];
    } else {
      const all = runs.runs();
      if (!all.length) return "There have been no autonomous runs.";
      const live = all.filter((r) => r.state !== "off");
      chosen = live.length ? live : [all[0]];
    }
    const machines = ctx.fleet?.machines() ?? [];
    const machineName = (id: string) => machines.find((m) => m.id === id)?.name ?? null;
    const reports = await Promise.all(chosen.map((r) => runReport(runs, r, name(r.projectId), Date.now(), machineName)));
    return { runs: reports, ...(chosen.every((r) => r.state === "off") && { note: "No run is on now; this is the latest one." }) };
  },
});

/** Words compared as said: case, punctuation and spacing aside. */
const words = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/** Whether `quote` is in what the user said. */
export function saidBy(request: string | null, quote: string): boolean {
  const q = words(quote);
  return q.trim().length > 0 && request !== null && words(request).includes(q);
}

/** The run tell_run reaches: the named project's that's on, else the only one on. */
function targetRun(runs: DuckRuns, ctx: Pick<ToolContext, "port">, project: string | undefined): { run: Run; runName: string } {
  const projects = projectsOf(ctx);
  const runName = (id: string) => {
    const name = projects.find((p) => p.id === id)?.name;
    return name ? `the ${name} run` : "the run";
  };
  if (project) {
    const p = findProject(projects, project);
    const run = runs.live(p.id);
    if (!run) throw new Error(`${p.name} has no run on now.`);
    return { run, runName: runName(p.id) };
  }
  const live = runs.runs().filter((r) => r.state !== "off");
  if (!live.length) throw new Error("No autonomous run is on now.");
  if (live.length > 1)
    throw new Error(`Several runs are on (${live.map((r) => projects.find((p) => p.id === r.projectId)?.name ?? r.id).join(", ")}): name the project.`);
  return { run: live[0], runName: runName(live[0].projectId) };
}

export const tellRun = defineTool({
  name: "tell_run",
  description:
    "Pass the user's message into one of their autonomous runs: it lands in the run's feed and inbox as their words, and the run's orchestrator acts on it (a change of plan, a correction for a task, a task for another machine, a question it answers in the feed). With decision, it answers that open decision instead (run_status lists them): message is then one of its options, or the user's own answer. The message must be the user's own words, quoted from their latest message, not your summary of them.",
  schema: z.object({
    message: z.string().min(1).describe("The user's words for the run, quoted from their latest message (or the option they picked)."),
    project: z.string().optional().describe("The run's project, by name; needed when more than one run is on."),
    decision: z.string().optional().describe("An open decision's id, from run_status, to answer it."),
  }),
  tier: "reversible",
  async run({ message, project, decision }, ctx) {
    const runs = ctx.runs;
    if (!runs) throw new Error("Autonomous runs aren't available here.");
    const { run, runName } = targetRun(runs, ctx, project);
    if (decision) {
      const d = (await runs.decisions(run.id, true)).find((x) => x.id === decision && x.state === "open");
      if (!d) throw new Error(`Decision ${decision} isn't waiting in ${runName} (answered already, or its default applied): run_status shows what is.`);
      const option = d.options.find((o) => o.label.trim().toLowerCase() === message.trim().toLowerCase());
      if (!option && !saidBy(ctx.request, message))
        throw new Error("An answer is one of the decision's options, or the user's own words quoted from their latest message; this is neither.");
      await runs.answer(d.id, option ? option.label : message.trim());
      return `Answered "${cut(d.question, 120)}" with "${option ? option.label : cut(message.trim(), 120)}" in ${runName}.`;
    }
    if (!saidBy(ctx.request, message))
      throw new Error("tell_run takes the user's own words, quoted from their latest message; these aren't in it.");
    const p = await runs.say(run.id, message.trim());
    return `Sent to ${runName} (post ${p.id}): it's in the feed, and the orchestrator reads it next.${run.state === "paused" ? " The run is stopped: nothing reaches its workers until Continue." : ""}`;
  },
});

/** A run's brief when you name no tasks (AM7.2): it continues what's unfinished. */
export const UNFINISHED_BRIEF =
  "Continue the project's unfinished work: the plans' unticked steps and the branches that never landed, oldest first, leaving alone whatever a session is on. Start new work only when nothing unfinished is left.";

/** Start a run as Duck's `start_autonomous` and the office's picker do (AM7.2,
 *  AM7.8): refused when the project has a run on; the project's last run's settings
 *  (its own bookkeeping left out), else the defaults, under `over`; an empty brief is
 *  the project's unfinished work. */
export async function startCarried(
  runs: Pick<RunStore, "live" | "runs" | "settings" | "start">,
  projectId: string,
  brief: string,
  stopWhenDone: boolean,
  over: Partial<RunSettings> = {},
  media?: unknown[],
): Promise<Run> {
  if (runs.live(projectId)) throw new Error("That project has a run on already.");
  const last = runs.runs(projectId)[0];
  const settings: Partial<RunSettings> = { ...(last ? settingsPatch(runs.settings(last.id)) : {}), ...over };
  return runs.start(projectId, brief.trim() || UNFINISHED_BRIEF, stopWhenDone, settings, media);
}

const BRAIN_WORD: Record<Brain, string> = { auto: "the API under the daily cap, then the subscription", api: "the API", subscription: "the subscription" };

/** The project to start a run on: by name, on the machine named (else this one's
 *  copy first, as the fleet lists it). */
function projectToStart(projects: readonly ProjectRef[], name: string, machine: string | undefined): ProjectRef {
  const want = name.trim().toLowerCase();
  let near = projects.filter((p) => p.name.toLowerCase() === want);
  if (!near.length) near = projects.filter((p) => p.name.toLowerCase().includes(want));
  if (machine) {
    const m = machine.trim().toLowerCase();
    const there = near.filter((p) => (p.machine ?? "").toLowerCase() === m || (p.machine ?? "").toLowerCase().includes(m));
    if (!there.length) throw new Error(near.length ? `${machine} has no project "${name}"` : `no project "${name}"`);
    near = there;
  }
  if (!near.length) throw new Error(`no project "${name}"`);
  const names = new Set(near.map((p) => p.name.toLowerCase()));
  if (names.size > 1) throw new Error(`"${name}" could be ${near.map((p) => p.name).join(", ")}: which one?`);
  return near[0];
}

export const startAutonomous = defineTool({
  name: "start_autonomous",
  description:
    "Start an autonomous run on one of the user's projects, when they ask for it (\"run demiurge autonomously\", \"start an autonomous run on the game\"). The run's orchestrator and its workers then work through it while they're away; it shows in the project's control room. tasks: what the user said the run should do, quoted from their latest message; omit it when they named none, and the run continues the project's unfinished work (the plans' open steps, branches that never landed). machine: the machine whose copy of the project the run lives on, only when they named one. brain: api, subscription or auto (the default: the API under the daily cap), only when they said. stop_when_done: when they said to stop once the tasks are done. A project with a run on already gets that run's status back instead of a second run.",
  schema: z.object({
    project: z.string().min(1).describe("The project, by name."),
    tasks: z.string().min(1).max(8000).optional().describe("The user's words for what the run should do, quoted from their latest message. Omit when they named no tasks."),
    machine: z.string().min(1).max(100).optional().describe("The machine whose copy of the project the run lives on, by name; only when they named one."),
    brain: z.enum(["auto", "api", "subscription"]).optional().describe("Where the orchestrator thinks; only when they said."),
    stop_when_done: z.boolean().optional().describe("Stop once its tasks are done (default: go on with unfinished work)."),
  }),
  tier: "reversible",
  async run({ project, tasks, machine, brain, stop_when_done }, ctx) {
    const runs = ctx.runs;
    if (!runs?.start) throw new Error("Autonomous runs can't be started here.");
    const p = projectToStart(projectsOf(ctx), project, machine);
    // A run on already: its status, not a second run.
    const live = runs.live(p.id);
    if (live) {
      const machines = ctx.fleet?.machines() ?? [];
      const report = await runReport(runs, live, p.name, Date.now(), (id) => machines.find((m) => m.id === id)?.name ?? null);
      return { alreadyOn: true, note: `${p.name} has a run on already; this is how it's going. Nothing new was started.`, run: report };
    }
    // Only the user's own words become a brief.
    if (tasks && !saidBy(ctx.request, tasks))
      throw new Error("tasks takes the user's own words, quoted from their latest message; these aren't in it. Omit tasks when they named none.");
    if (machine && !saidBy(ctx.request, machine)) throw new Error(`The user didn't name ${machine}: omit machine unless they did.`);
    if (brain && brain !== "auto" && !saidBy(ctx.request, brain === "api" ? "api" : "subscription"))
      throw new Error(`The user didn't ask for the ${brain === "api" ? "API" : "subscription"}: omit brain unless they did.`);
    const brief = tasks?.trim() || UNFINISHED_BRIEF;
    const settings = runs.settings;
    const run = await startCarried({ live: runs.live, runs: runs.runs, settings: (id) => (settings ? settings(id) : {}) as RunSettings, start: runs.start }, p.id, brief, stop_when_done ?? false, brain ? { brain } : {});
    const s = runs.settings?.(run.id);
    return [
      `Started an autonomous run on ${p.name}${s?.home ? `, living on ${s.home.name}` : p.machine ? ` on ${p.machine}` : ""}.`,
      `Brief: ${cut(firstLine(brief), 200)}`,
      `Its orchestrator thinks on ${BRAIN_WORD[s?.brain ?? brain ?? "auto"]}; it ${stop_when_done ? "stops when its tasks are done" : "goes on with unfinished work after them"}. It's in ${p.name}'s control room.`,
    ].join("\n");
  },
});

export const RUN_TOOLS = [runStatus, tellRun, startAutonomous];
