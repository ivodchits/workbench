import { describe, expect, it } from "vitest";

import type { AnswerPort } from "./permissions";
import type { ChoiceRef } from "../assistant/port";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { ALLOW_ONCE, DENY, routePermission, startPermissionAnswers, workerOf } from "./permissions";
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
    expect(d.options.map((o) => o.label)).toEqual([ALLOW_ONCE, DENY]);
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
