import { describe, expect, it } from "vitest";

import type { AnswerPort } from "./permissions";
import type { ChoiceRef } from "../assistant/port";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { ALLOW_ONCE, ALLOW_TASK, DENY, routePermission as route, staysInside, startPermissionAnswers, startRemotePrompts, workerOf } from "./permissions";

/** Put to the run (none of these is settled without you). */
const routePermission = async (...a: Parameters<typeof route>) => (await route(...a))!;
import { createRunStore } from "./store";

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

function prompt(id: string, labels = ["Yes", "No, and tell Claude what to do differently (esc)"]): ChoiceRef {
  return {
    id,
    kind: "permission",
    toolName: "Bash",
    input: { command: "git push --force" },
    at: 1,
    questions: [],
    options: labels.map((label, i) => ({ key: i + 1, label, detail: "", typed: /tell claude/i.test(label) })),
    terminalOnly: null,
    sent: null,
    optionsFrom: "terminal",
    held: false,
  };
}

async function setup() {
  const backend = fakeRunBackend();
  const store = createRunStore(backend, () => backend.clock.now);
  const choices = new Map<string, ChoiceRef | null>();
  const listeners = new Set<() => void>();
  const answered: [string, string, unknown][] = [];
  const port: AnswerPort = {
    choiceOf: (id) => choices.get(id) ?? null,
    answerChoice(id, choiceId, answer) {
      answered.push([id, choiceId, answer]);
      choices.set(id, null);
      return String(answer);
    },
    onChoices(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  const setChoice = (id: string, c: ChoiceRef | null) => {
    choices.set(id, c);
    for (const l of listeners) l();
  };
  const run = await store.start("p1", "ship it", true);
  const task = await store.putTask({ runId: run.id, title: "push the fix", source: "brief", state: "running", session: "w1", slot: "s-1" });
  return { store, port, setChoice, answered, run, task };
}

describe("a run worker's permission prompt", () => {
  it("is found by its session, only while its task is active", async () => {
    const { store, run, task } = await setup();
    expect(await workerOf(store, "w1")).toEqual({ runId: run.id, taskId: task.id, task: "push the fix" });
    expect(await workerOf(store, "someone else")).toBeNull();
    await store.putTask({ ...task, state: "landed" });
    expect(await workerOf(store, "w1")).toBeNull();
  });

  it("becomes a decision with no default, the task blocked and the orchestrator told", async () => {
    const { store, run, task } = await setup();
    const w = (await workerOf(store, "w1"))!;
    const d = await routePermission(store, w, { id: "w1", title: "push the fix" }, prompt("c1"), {
      outcome: "allow",
      layer: "rule",
      reason: "allow Bash(git push:*)",
      shadow: true,
    });
    expect(d).toMatchObject({ kind: "permission", taskId: task.id, defaultOption: null, state: "open" });
    expect(d.options.map((o) => o.label)).toEqual([ALLOW_ONCE, ALLOW_TASK, DENY]);
    expect(d.context).toMatch(/would allow it: allow Bash\(git push:\*\)/);
    expect((await store.tasks(run.id))[0].state).toBe("blocked");
    expect((await store.inbox(run.id)).map((e) => e.kind)).toContain("permission");
  });

  it("is opened only by your answer: allow once presses Yes, and the task runs on", async () => {
    const { store, port, setChoice, answered, run } = await setup();
    const stop = startPermissionAnswers(store, port);
    setChoice("w1", prompt("c1"));
    const d = await routePermission(store, (await workerOf(store, "w1"))!, { id: "w1", title: "t" }, prompt("c1"), null);
    await store.answer(d.id, ALLOW_ONCE);
    await settle();
    expect(answered).toEqual([["w1", "c1", 1]]);
    expect((await store.tasks(run.id))[0].state).toBe("running");
    stop();
  });

  it("refuses on anything but allow once", async () => {
    const { store, port, setChoice, answered } = await setup();
    const stop = startPermissionAnswers(store, port);
    setChoice("w1", prompt("c1"));
    const d = await routePermission(store, (await workerOf(store, "w1"))!, { id: "w1", title: "t" }, prompt("c1"), null);
    await store.answer(d.id, "no, open a pull request instead");
    await settle();
    expect(answered).toEqual([["w1", "c1", "deny"]]);
    stop();
  });

  it("is withdrawn when the prompt closes some other way", async () => {
    const { store, port, setChoice, answered, run } = await setup();
    const stop = startPermissionAnswers(store, port);
    setChoice("w1", prompt("c1"));
    const d = await routePermission(store, (await workerOf(store, "w1"))!, { id: "w1", title: "t" }, prompt("c1"), null);
    setChoice("w1", null); // answered in the terminal
    await settle();
    expect((await store.decisions(run.id, false)).find((x) => x.id === d.id)?.state).toBe("withdrawn");
    expect((await store.tasks(run.id))[0].state).toBe("running");
    expect(answered).toEqual([]);
    stop();
  });

  it("is withdrawn after a restart, its prompt gone with its session", async () => {
    const { store, port, run } = await setup();
    const d = await routePermission(store, (await workerOf(store, "w1"))!, { id: "w1", title: "t" }, prompt("c1"), null);
    const stop = startPermissionAnswers(store, port);
    await settle();
    expect((await store.decisions(run.id, false)).find((x) => x.id === d.id)?.state).toBe("withdrawn");
    stop();
  });

  it("is answered without you when the watcher allows it and it stays in the worker's folder (AM7.4)", async () => {
    const { store, run } = await setup();
    const answers: unknown[] = [];
    const settleIt = { answer: (...a: unknown[]) => void answers.push(a), scratch: ["C:\\Temp\\claude"] };
    const check = (command: string) => ({ ...prompt("c1"), input: { command } });
    const allow = { outcome: "allow" as const, layer: "judge" as const, reason: "a check script", shadow: false };
    const session = { id: "w1", title: "Sort", workingDir: "A:\\repos\\.wt\\slot-1" };
    // Its folder and the scratch folder: Yes, posted as decided, no decision.
    expect(await route(store, (await workerOf(store, "w1"))!, session, check("node C:/Temp/claude/s/x/drive.mjs A:/repos/.wt/slot-1/dist"), allow, settleIt)).toBeNull();
    expect(answers).toEqual([["w1", "c1", 1]]);
    expect((await store.posts(run.id, null, 10)).some((p) => p.kind === "decided" && /stays in the worker's folder/.test(p.body))).toBe(true);
    expect(await store.decisions(run.id, false)).toEqual([]);
    // Outside it, a push, a climb out, or the watcher not allowing: put to you.
    for (const [cmd, a] of [
      ["cat A:/repos/other/secret.txt", allow],
      ["git push origin HEAD", allow],
      ["node ../../x.js", allow],
      ["node C:/Temp/claude/x.mjs", { ...allow, outcome: "ask" as const }],
      ["node C:/Temp/claude/x.mjs", { ...allow, shadow: true }],
    ] as const)
      expect(await route(store, (await workerOf(store, "w1"))!, session, check(cmd), a, settleIt)).not.toBeNull();
    expect(answers).toHaveLength(1);
  });

  it("keeps a call allowed for the rest of its task (AM7.4)", async () => {
    const { store, port, setChoice, answered, run } = await setup();
    const stop = startPermissionAnswers(store, port);
    setChoice("w1", prompt("c1"));
    const d = await routePermission(store, (await workerOf(store, "w1"))!, { id: "w1", title: "t" }, prompt("c1"), null);
    await store.answer(d.id, ALLOW_TASK);
    await settle();
    expect(answered).toEqual([["w1", "c1", 1]]);
    const task = (await store.tasks(run.id))[0];
    expect(store.settings(run.id).allowed[task.id]).toEqual(["Bash: git push --force"]);
    // The same call again from that task's worker: Yes, without asking.
    const again: unknown[] = [];
    const settleIt = { answer: (...a: unknown[]) => void again.push(a), scratch: [] };
    expect(await route(store, (await workerOf(store, "w1"))!, { id: "w1", title: "t" }, prompt("c2"), null, settleIt)).toBeNull();
    expect(again).toEqual([["w1", "c2", 1]]);
    stop();
  });

  it("knows a contained call by its paths", () => {
    const roots = ["A:\\repos\\wt\\slot-1", "/c/Users/me/AppData/Local/Temp"];
    expect(staysInside({ command: "npx vitest run src/x.test.ts" }, roots)).toBe(true);
    expect(staysInside({ command: "rm -rf A:\\repos\\wt\\slot-1\\dist" }, roots)).toBe(true);
    expect(staysInside({ file_path: "C:\\Users\\me\\AppData\\Local\\Temp\\a.png" }, roots)).toBe(true);
    expect(staysInside({ command: "rm -rf A:/repos/wt/slot-10" }, roots)).toBe(false);
    expect(staysInside({ command: "cat ~/.ssh/id_rsa" }, roots)).toBe(false);
    expect(staysInside({ command: "ls" }, [])).toBe(false);
  });

  it("says so when the prompt's options aren't the known Yes / No", async () => {
    const { store, port, setChoice, answered, run } = await setup();
    const stop = startPermissionAnswers(store, port);
    const odd = prompt("c1", ["Proceed", "Cancel"]);
    setChoice("w1", odd);
    const d = await routePermission(store, (await workerOf(store, "w1"))!, { id: "w1", title: "t" }, odd, null);
    await store.answer(d.id, ALLOW_ONCE);
    await settle();
    expect(answered).toEqual([]);
    const posts = await store.posts(run.id, null, 20);
    expect(posts.some((p) => /answer it in the worker's terminal/.test(p.body))).toBe(true);
    stop();
  });
});

describe("a worker's permission prompt on another machine (AM6.5)", () => {
  it("reaches the run's decision panel, once, and your answer goes back to it", async () => {
    const { store, port, setChoice, answered, run } = await setup();
    const there = await store.putTask({ runId: run.id, title: "the shader", source: "brief", state: "running", session: "lw1", slot: "s-1", machine: "L" });
    const stop = startRemotePrompts(store, { ...port, listSessions: () => [{ id: "lw1", title: "shader worker" } as never] });
    const answers = startPermissionAnswers(store, port);
    await settle();
    // Home's own go through the trust watcher there: only the laptop's here.
    setChoice("w1", prompt("c-home"));
    setChoice("lw1", prompt("c1"));
    await settle();
    setChoice("lw1", { ...prompt("c1") });
    await settle();
    const open = await store.decisions(run.id, true);
    expect(open.map((d) => [d.kind, d.taskId, d.question, d.defaultOption])).toEqual([
      ["permission", there.id, "shader worker asks permission: Bash: git push --force", null],
    ]);
    expect((await store.tasks(run.id)).find((t) => t.id === there.id)?.state).toBe("blocked");
    await store.answer(open[0].id, ALLOW_ONCE);
    await settle();
    expect(answered).toEqual([["lw1", "c1", 1]]);
    expect((await store.tasks(run.id)).find((t) => t.id === there.id)?.state).toBe("running");
    stop();
    answers();
  });

  it("goes by where the session is when told: a home worker's on the laptop too (AM6.7)", async () => {
    const { store, port, setChoice, run } = await setup();
    // The run's home is the laptop: w1 (no machine) works there; d1 was put here.
    const mine = await store.putTask({ runId: run.id, title: "the menu", source: "brief", state: "running", session: "d1", slot: "s-1", machine: "D" });
    const stop = startRemotePrompts(store, { ...port, listSessions: () => [] }, (id) => id === "d1");
    await settle();
    setChoice("d1", prompt("c-here"));
    setChoice("w1", prompt("c-home"));
    await settle();
    const open = await store.decisions(run.id, true);
    expect(open.map((d) => d.taskId)).toEqual([(await store.tasks(run.id)).find((t) => t.session === "w1")!.id]);
    expect(open.map((d) => d.taskId)).not.toContain(mine.id);
    stop();
  });

  it("isn't put twice after a restart", async () => {
    const { store, port, setChoice, run } = await setup();
    const there = await store.putTask({ runId: run.id, title: "the shader", source: "brief", state: "running", session: "lw1", slot: "s-1", machine: "L" });
    setChoice("lw1", prompt("c1"));
    await routePermission(store, { runId: run.id, taskId: there.id, task: "the shader" }, { id: "lw1", title: "w" }, prompt("c1"), null);
    const stop = startRemotePrompts(store, { ...port, listSessions: () => [] });
    await settle();
    setChoice("lw1", prompt("c1"));
    await settle();
    expect(await store.decisions(run.id, true)).toHaveLength(1);
    stop();
  });
});
