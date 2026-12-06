// @vitest-environment jsdom
// AM6.2: the phone's run screen, on the page's own markup, over a fake Duck socket:
// a decision answered, a reply posted, Stop, and the push's way in.

import { beforeAll, describe, expect, it, vi } from "vitest";

import type { RemoteSnapshot } from "../remote/protocol";
import html from "./index.html?raw";
import { decision, post, run, task } from "./autoFixtures.test-util";

interface FakeSocket {
  readyState: number;
  sent: unknown[];
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
}
const sockets: FakeSocket[] = [];

vi.mock("./net", () => ({
  ready: () => Promise.resolve("ok"),
  checkAccess: () => Promise.resolve("ok"),
  backoff: () => 1000,
  openSocket: () => {
    const s: FakeSocket = {
      readyState: 0,
      sent: [],
      send(data) {
        this.sent.push(JSON.parse(data));
      },
      close() {
        this.readyState = 3;
        this.onclose?.();
      },
      onopen: null,
      onclose: null,
      onerror: null,
      onmessage: null,
    };
    sockets.push(s);
    return s;
  },
  authHeader: () => ({}),
}));

const { initAutonomous, takeLaunchRun } = await import("./autonomous");

const snapshot = (decisions: number): RemoteSnapshot =>
  ({
    updatedAt: 1,
    usageLimits: null,
    instances: [],
    projects: [{ id: "p1", name: "Workbench", group: null, remote: false, lastCommitAt: null, commitsToday: null }],
    duck: { state: "idle", autopilots: [] },
    created: [],
    runs: [{ id: "r1", projectId: "p1", state: "running", title: "Fix the save bug", decisions, working: 1, queued: 2, landed: 0, lastPost: 2 }],
  }) as RemoteSnapshot;

const $ = (id: string) => document.getElementById(id)!;
const frame = (s: FakeSocket, f: object) => s.onmessage?.({ data: JSON.stringify({ ...f, v: 1 }) });
const last = (s: FakeSocket) => s.sent[s.sent.length - 1];
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeAll(() => {
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1];
  Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
  localStorage.clear();
});

describe("the phone's run screen", () => {
  it("opens from the runs bar, answers a decision and posts a reply", async () => {
    const take = initAutonomous({ refused: () => {} });
    take(snapshot(1));
    // The dashboard's runs bar: the project's run and how it stands.
    const line = $("runs-list").querySelector("button")!;
    expect($("runs").classList.contains("hidden")).toBe(false);
    expect(line.textContent).toBe("Workbench run · ● running · 1 needs you · 1 working · 2 waiting · new");
    expect(line.classList.contains("attn")).toBe(true);

    line.click();
    await flush();
    expect($("auto-overlay").classList.contains("hidden")).toBe(false);
    const ws = sockets[sockets.length - 1];
    ws.readyState = 1;
    ws.onopen?.();
    expect(ws.sent).toEqual([
      { type: "auto.open", runId: "r1" },
      { type: "auto.machines", runId: "r1" },
    ]);

    const decided = post({ id: 2, kind: "decided", body: "Kept the old format.\nIt's what the docs say.", taskId: "t1" });
    frame(ws, {
      type: "auto.snapshot",
      run: run(),
      tasks: [task()],
      decisions: [decision({ context: "The importer reads both." })],
      posts: [post({ id: 1, kind: "brief", author: "you", body: "Fix the save bug" }), decided],
    });

    // Decide first, with the card as the desktop has it.
    expect($("auto-show-decide").textContent).toBe("decide · 1");
    expect($("auto-show-feed").textContent).toBe("feed · 1 new");
    const card = $("auto-decide-list").querySelector(".auto-card")!;
    expect(card.querySelector(".auto-question")!.textContent).toBe("Keep the old format?");
    expect(card.querySelector(".auto-context")!.textContent).toBe("The importer reads both.");
    expect(card.querySelector(".auto-task")!.textContent).toBe("Fix save");
    expect(card.querySelector(".auto-when")!.textContent).toMatch(/^Fix save waits /);
    const options = [...card.querySelectorAll<HTMLButtonElement>(".auto-options button")];
    expect(options.map((b) => b.textContent)).toEqual(["yes · default", "no"]);

    // Answered: sent once, the card held until the run closes it.
    options[1].click();
    options[1].click();
    expect(last(ws)).toEqual({ type: "auto.answer", decisionId: "d1", answer: "no" });
    expect(ws.sent.filter((m: unknown) => (m as { type: string }).type === "auto.answer")).toHaveLength(1);
    expect(options[0].disabled).toBe(true);
    frame(ws, { type: "auto.decision", decision: decision({ state: "answered", answer: "no", answeredBy: "you", updated: 2 }) });
    expect($("auto-decide-list").children).toHaveLength(0);
    expect($("auto-decide-empty").classList.contains("hidden")).toBe(false);
    expect($("auto-show-decide").textContent).toBe("decide");

    // The feed: overrule the run's own decision.
    $("auto-show-feed").click();
    expect($("auto-feed").classList.contains("hidden")).toBe(false);
    expect($("auto-dock").classList.contains("hidden")).toBe(false);
    const posts = [...$("auto-feed-list").querySelectorAll(".auto-post")];
    expect(posts).toHaveLength(2);
    expect(posts[1].querySelector(".auto-tag")!.textContent).toBe("decided — reply to overrule");
    const overrule = posts[1].querySelector<HTMLButtonElement>(".auto-reply")!;
    expect(overrule.textContent).toBe("overrule");
    overrule.click();
    expect($("auto-replybar").classList.contains("hidden")).toBe(false);
    expect($("auto-replyto").textContent).toBe("overruling: Kept the old format.");
    ($("auto-text") as HTMLTextAreaElement).value = "Use the new format; drop the old reader.";
    $("auto-send").click();
    expect(last(ws)).toEqual({ type: "auto.say", runId: "r1", text: "Use the new format; drop the old reader.", replyTo: 2 });
    expect(($("auto-text") as HTMLTextAreaElement).value).toBe("");
    expect($("auto-replybar").classList.contains("hidden")).toBe(true);

    // It comes back as the run's post.
    frame(ws, { type: "auto.post", post: post({ id: 3, kind: "overrule", author: "you", body: "Use the new format; drop the old reader.", replyTo: 2 }) });
    const mine = $("auto-feed-list").querySelectorAll(".auto-post")[2];
    expect(mine.classList.contains("overrule")).toBe(true);
    expect(mine.querySelector(".auto-quote")!.textContent).toBe("Kept the old format.");

    // Stop, and the header follows the run.
    $("auto-act").click();
    expect(last(ws)).toEqual({ type: "auto.act", runId: "r1", action: "stop" });
    frame(ws, { type: "auto.run", run: run({ state: "paused" }) });
    expect($("auto-state").textContent).toBe("‖ stopped");
    expect($("auto-act").textContent).toBe("continue");

    // A refusal of what was just sent is said.
    frame(ws, { type: "error", message: "That decision was already answered." });
    expect($("auto-status").textContent).toBe("That decision was already answered.");

    // One machine: no chip anywhere.
    expect($("auto-overlay").querySelectorAll(".auto-machine")).toHaveLength(0);

    // Closed: the socket goes.
    $("auto-close").click();
    expect($("auto-overlay").classList.contains("hidden")).toBe(true);
    expect(ws.readyState).toBe(3);
  });

  it("shows each task's machine, and moves a task that hasn't started from its menu (AM6.6)", async () => {
    const take = initAutonomous({ refused: () => {} });
    take(snapshot(0));
    $("runs-list").querySelector("button")!.click();
    await flush();
    const ws = sockets[sockets.length - 1];
    ws.readyState = 1;
    ws.onopen?.();
    frame(ws, {
      type: "auto.snapshot",
      run: run(),
      tasks: [task({ id: "t1", title: "Level", state: "queued", started: null }), task({ id: "t2", title: "Shader", ord: 2, machine: "L" })],
      decisions: [],
      posts: [post({ id: 11, taskId: "t1", body: "Queued the level." }), post({ id: 12, taskId: "t2", body: "Shader started." })],
    });
    // Before the machines come, only the task elsewhere says so (not by name yet).
    expect($("auto-now").querySelector(".auto-machine")!.textContent).toBe("@another machine");
    frame(ws, {
      type: "auto.machines",
      runId: "r1",
      machines: { choices: [{ id: "", name: "desktop", home: true }, { id: "L", name: "laptop", home: false }], names: { L: "laptop" } },
    });
    const now = $("auto-now").querySelector<HTMLButtonElement>(".auto-machine")!;
    expect(now.textContent).toBe("@laptop");
    expect(now.classList.contains("away")).toBe(true);
    expect(now.disabled).toBe(true);
    $("auto-show-feed").click();
    const chips = [...$("auto-feed-list").querySelectorAll<HTMLButtonElement>(".auto-machine")];
    expect(chips.map((c) => [c.textContent, c.disabled])).toEqual([
      ["@desktop", false],
      ["@laptop", true],
    ]);

    // The queued task's menu: home first, then the laptop.
    chips[0].click();
    expect($("auto-menu").classList.contains("hidden")).toBe(false);
    const choices = [...$("auto-menu").querySelectorAll<HTMLButtonElement>("button")];
    expect(choices.map((b) => b.firstChild!.textContent)).toEqual(["✓ desktop", "laptop"]);
    choices[1].click();
    expect($("auto-menu").classList.contains("hidden")).toBe(true);
    expect(ws.sent).toContainEqual({ type: "auto.move", runId: "r1", taskId: "t1", machine: "L" });

    // The run moved it: every chip of the task follows.
    frame(ws, { type: "auto.task", task: task({ id: "t1", title: "Level", state: "queued", started: null, machine: "L" }) });
    const moved = $("auto-feed-list").querySelector<HTMLButtonElement>(".auto-machine")!;
    expect(moved.textContent).toBe("@laptop");
    expect(moved.classList.contains("away")).toBe(true);
    $("auto-close").click();
  });

  it("is opened by a tapped push on its project", () => {
    history.replaceState(null, "", "/#auto=p1");
    expect(takeLaunchRun()).toBe("p1");
    expect(location.hash).toBe("");
    expect(takeLaunchRun()).toBeNull();
  });
});
