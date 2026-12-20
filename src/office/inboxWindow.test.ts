// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RemoteAction, RemoteChoice, RemoteInstance, RemoteSnapshot } from "../remote/protocol";
import type { InboxRow } from "../state/inbox";
import { createInboxWindow, type InboxWindow } from "./inboxWindow";
import type { Link } from "./net";

const last = <T>(list: readonly T[]): T | undefined => list[list.length - 1];

const row = (instanceId: string, over: Partial<InboxRow> = {}): InboxRow => ({
  kind: "done",
  instanceId,
  runId: null,
  projectId: "p1",
  projectName: "workbench",
  title: instanceId,
  since: 100,
  ask: null,
  reply: "Done.",
  media: [],
  edited: false,
  decisions: 0,
  laterUntil: null,
  ...over,
});

const choice = (id: string, kind: "question" | "permission"): RemoteChoice => ({
  id,
  kind,
  toolName: kind === "question" ? "AskUserQuestion" : "Bash",
  input: kind === "question" ? {} : { command: "npm test", description: "run the tests" },
  questions: kind === "question" ? [{ question: "Which store?", header: "Store", multiSelect: false, options: [] }] : [],
  options: [
    { key: 1, label: kind === "question" ? "per account" : "yes", detail: "", typed: false },
    { key: 2, label: kind === "question" ? "per character" : "yes, and don't ask again", detail: "", typed: false },
  ],
  terminalOnly: null,
  sent: null,
});

const snap = (inbox: InboxRow[], choices: Record<string, RemoteChoice> = {}): RemoteSnapshot =>
  ({
    updatedAt: 0,
    usageLimits: null,
    instances: inbox.map((r) => ({ id: r.instanceId, choice: choices[r.instanceId ?? ""] ?? null }) as unknown as RemoteInstance),
    projects: [],
    duck: { state: "idle", autopilots: [] },
    created: [],
    inbox,
  }) as RemoteSnapshot;

describe("the inbox in the office (I5)", () => {
  const sent: RemoteAction[] = [];
  const picks: string[] = [];
  let win: InboxWindow;
  let root: HTMLElement;

  /** A key, as the office's own listener hands it on. */
  function press(key: string, target: EventTarget = document.activeElement ?? document.body): KeyboardEvent {
    const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    Object.defineProperty(e, "target", { value: target });
    win.key(e);
    return e;
  }
  const picked = () => root.querySelector(".icard.picked .ititle")?.textContent ?? null;

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    document.body.innerHTML = '<section id="inbox" hidden></section>';
    root = document.getElementById("inbox")!;
    sent.length = 0;
    picks.length = 0;
    const link = { send: (a: RemoteAction) => (sent.push(a), true) } as unknown as Link;
    win = createInboxWindow(root, link, {
      pick: (id) => picks.push(id),
      open: (id) => picks.push(`open:${id}`),
      run: () => picks.push("run"),
      closed: () => {},
    });
  });

  it("deals with a question, a permission and three turns in two projects by keyboard", () => {
    const choices = { q: choice("c1", "question"), perm: choice("c2", "permission") };
    let rows = [
      row("q", { kind: "needs_you", ask: { kind: "question", text: "Which store?" } }),
      row("perm", { kind: "needs_you", since: 150, ask: { kind: "permission", text: "npm test" } }),
      row("t1", { since: 120 }),
      row("t2", { since: 130, projectId: "p2", projectName: "demiurge" }),
      row("t3", { since: 140, projectId: "p2", projectName: "demiurge" }),
    ];
    win.update(snap(rows, choices));
    win.show();
    expect(root.hidden).toBe(false);
    expect(root.querySelector(".sub")!.textContent).toBe("2 need you · 3 done");
    // The first (the longest waiting that needs you) is picked, and so is its worker.
    expect(picked()).toBe("q");
    expect(picks).toEqual(["q"]);

    // A prompt's answer is its digit (Enter opens the session instead).
    press("2");
    expect(sent).toEqual([{ type: "choose", instanceId: "q", choiceId: "c1", option: 2 }]);
    // The desktop drops it; the next is picked, with its worker.
    rows = rows.filter((r) => r.instanceId !== "q");
    win.update(snap(rows, choices));
    expect(picked()).toBe("perm");
    expect(picks).toEqual(["q", "perm"]);
    press("1");
    expect(last(sent)).toEqual({ type: "choose", instanceId: "perm", choiceId: "c2", option: 1 });
    rows = rows.filter((r) => r.instanceId !== "perm");
    win.update(snap(rows, choices));

    // R, typing, Enter: a reply; the field gives the keys back.
    expect(picked()).toBe("t1");
    press("r");
    const field = root.querySelector<HTMLTextAreaElement>(".icard.picked .ifield")!;
    expect(document.activeElement).toBe(field);
    expect(press("x", field).defaultPrevented).toBe(false); // typed, not a dismiss
    field.value = "and the docs";
    press("Enter", field);
    expect(last(sent)).toEqual({ type: "prompt", instanceId: "t1", text: "and the docs" });
    expect(document.activeElement).not.toBe(field);
    rows = rows.filter((r) => r.instanceId !== "t1");
    win.update(snap(rows));

    // N: next ▸; L: later; X: dismiss.
    expect(picked()).toBe("t2");
    press("n");
    expect(last(sent)).toEqual({ type: "next", instanceId: "t2", text: "" });
    rows = rows.filter((r) => r.instanceId !== "t2");
    win.update(snap(rows));
    press("l");
    expect(last(sent)).toEqual({ type: "inbox", op: "later", instanceId: "t3" });
    press("x");
    expect(last(sent)).toEqual({ type: "inbox", op: "dismiss", instanceId: "t3" });
    win.update(snap([]));
    expect(root.querySelector<HTMLElement>(".empty")!.hidden).toBe(false);
    expect(root.querySelector(".sub")!.textContent).toBe("");

    press("Escape");
    expect(root.hidden).toBe(true);
  });

  it("moves with the arrows, opens with Enter and leaves the sidebar's keys alone", () => {
    win.update(snap([row("a", { since: 100 }), row("b", { since: 200 })]));
    win.show();
    expect(picked()).toBe("a");
    press("ArrowDown");
    expect(picked()).toBe("b");
    press("ArrowDown");
    expect(picked()).toBe("b");
    expect(picks).toEqual(["a", "b"]);

    // A key typed in the sidebar's composer isn't the list's.
    const composer = document.createElement("textarea");
    document.body.append(composer);
    expect(press("x", composer).defaultPrevented).toBe(false);
    expect(sent).toEqual([]);

    press("Enter");
    expect(last(picks)).toBe("open:b");
    expect(root.hidden).toBe(true);
  });

  it("picks an item clicked off its controls, and a run's Enter opens the control room", () => {
    win.update(snap([row("a"), row("r", { kind: "run", instanceId: null, runId: "r1", decisions: 2, since: 50 })].map((r) => ({ ...r }))));
    win.show();
    const cards = [...root.querySelectorAll<HTMLElement>(".icard")];
    expect(cards[0].textContent).toContain("2 decisions waiting");
    cards[1].querySelector<HTMLElement>(".ibody")!.click();
    expect(picked()).toBe("a");
    press("ArrowUp");
    press("Enter");
    expect(last(picks)).toBe("run");
    expect(root.hidden).toBe(true);
  });
});
