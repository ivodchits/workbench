// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RemoteAction, RemoteChoice, RemoteInstance, RemoteSnapshot } from "../remote/protocol";
import type { InboxRow } from "../state/inbox";

const sent: RemoteAction[] = [];
vi.mock("./net", () => ({ action: (a: RemoteAction) => sent.push(a) }));

const { focusItem, initInbox } = await import("./inbox");

const row = (over: Partial<InboxRow> = {}): InboxRow => ({
  kind: "done",
  instanceId: "i1",
  runId: null,
  projectId: "p1",
  projectName: "demiurge",
  title: "Mob visuals",
  since: 100,
  ask: null,
  reply: "Three head shapes now.",
  media: [],
  edited: true,
  decisions: 0,
  laterUntil: null,
  ...over,
});

const question: RemoteChoice = {
  id: "c1",
  kind: "question",
  toolName: "AskUserQuestion",
  input: {},
  questions: [{ question: "Which store keeps the ratings?", header: "Store", multiSelect: false, options: [{ label: "per account", description: "" }, { label: "per character", description: "" }] }],
  options: [
    { key: 1, label: "per account", detail: "", typed: false },
    { key: 2, label: "per character", detail: "", typed: false },
  ],
  terminalOnly: null,
  sent: null,
};

const snap = (inbox: InboxRow[], choices: Record<string, RemoteChoice> = {}): RemoteSnapshot =>
  ({
    updatedAt: 0,
    usageLimits: null,
    instances: inbox.filter((r) => r.instanceId).map((r) => ({ id: r.instanceId, choice: choices[r.instanceId ?? ""] ?? null }) as unknown as RemoteInstance),
    projects: [],
    duck: { state: "idle", autopilots: [] },
    created: [],
    inbox,
  }) as RemoteSnapshot;

const card = (key: string) => [...document.querySelectorAll<HTMLElement>(".icard")].find((c) => c.querySelector(".ititle")?.textContent === key);
const tap = (root: Element, text: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!.click();

describe("the phone's inbox (I4)", () => {
  const opened: string[] = [];
  let draw: (s: RemoteSnapshot) => void;

  beforeEach(() => {
    document.body.innerHTML = '<div id="inbox" class="hidden"><span id="inbox-count"></span><div id="inbox-list"></div></div>';
    sent.length = 0;
    opened.length = 0;
    draw = initInbox({ console: (id, terminal) => opened.push(`${id}${terminal ? ":terminal" : ""}`), run: (p) => opened.push(`run:${p}`) });
    draw(snap([])); // the last test's cards leave
  });

  it("answers a question on its card, and the card leaves when the desktop's list drops it", () => {
    const asks = row({ instanceId: "q1", kind: "needs_you", title: "Plan the arena", ask: { kind: "question", text: "Which store?" } });
    draw(snap([asks, row()], { q1: question }));
    expect(document.getElementById("inbox")!.classList.contains("hidden")).toBe(false);
    expect(document.getElementById("inbox-count")!.textContent).toBe("1 needs you · 1 done");
    // Needs you first.
    expect([...document.querySelectorAll(".ititle")].map((t) => t.textContent)).toEqual(["Plan the arena", "Mob visuals"]);

    tap(card("Plan the arena")!, "per character");
    expect(sent).toEqual([{ type: "choose", instanceId: "q1", choiceId: "c1", option: 2 }]);

    // The prompt closed on the desktop: its item is gone from the next snapshot.
    draw(snap([row()]));
    expect(card("Plan the arena")).toBeUndefined();
    expect(document.getElementById("inbox-count")!.textContent).toBe("1 done");
  });

  it("drops an item handled on the desktop, and hides the list when none is left", () => {
    draw(snap([row()]));
    expect(card("Mob visuals")).toBeDefined();
    draw(snap([]));
    expect(card("Mob visuals")).toBeUndefined();
    expect(document.getElementById("inbox")!.classList.contains("hidden")).toBe(true);
  });

  it("replies, sends next ▸ with the note, puts off and dismisses on the session's machine", () => {
    draw(snap([row()]));
    const c = card("Mob visuals")!;
    const field = c.querySelector("textarea")!;
    tap(c, "send"); // nothing typed: nothing sent
    field.value = "  use the second one ";
    tap(c, "send");
    expect(sent).toEqual([{ type: "prompt", instanceId: "i1", text: "use the second one" }]);
    expect(field.value).toBe("");
    expect(c.classList.contains("sent")).toBe(true);

    draw(snap([row({ since: 200 })])); // its next turn came to rest: a new item
    const again = card("Mob visuals")!;
    expect(again.classList.contains("sent")).toBe(false);
    again.querySelector("textarea")!.value = "then the boss";
    tap(again, "next ▸");
    tap(again, "later");
    tap(again, "dismiss");
    expect(sent.slice(1)).toEqual([
      { type: "next", instanceId: "i1", text: "then the boss" },
      { type: "inbox", op: "later", instanceId: "i1" },
      { type: "inbox", op: "dismiss", instanceId: "i1" },
    ]);
  });

  it("keeps a half-typed reply across snapshots", () => {
    draw(snap([row()]));
    card("Mob visuals")!.querySelector("textarea")!.value = "half a thought";
    draw(snap([row({ reply: "Three head shapes now. And a fourth." })]));
    expect(card("Mob visuals")!.querySelector("textarea")!.value).toBe("half a thought");
  });

  it("shows a summary marked as one, with the full reply a tap away", () => {
    const reply = "First part.\n\n" + "detail ".repeat(120) + "\n\nIt wants a pick.";
    const summary = { kind: "turn" as const, happened: "Three head shapes now.", wants: "Pick one.", problems: ["one test fails"], model: "sonnet" as const };
    draw(snap([row({ reply, summary })]));
    const c = card("Mob visuals")!;
    expect(c.textContent).toContain("wants: Pick one.");
    expect(c.textContent).toContain("✕ one test fails");
    expect(c.textContent).toContain("summary · Sonnet");
    tap(c, "its full reply");
    expect(c.querySelector(".ireply-text")!.textContent).toContain("detail detail");
    tap(c, "less");
    expect(c.textContent).toContain("✕ one test fails");
  });

  it("opens a session, its terminal for a prompt only the terminal shows, and a run's control room", () => {
    const asks = row({ instanceId: "q1", kind: "needs_you", title: "Asks", ask: { kind: "question", text: "Which store?" } });
    const run = row({ instanceId: null, runId: "r1", kind: "run", title: "Arena run", decisions: 3, projectId: "p9" });
    draw(snap([asks, run, row()]));
    expect(card("Asks")!.textContent).toContain("Which store?");
    tap(card("Asks")!.querySelector(".iask")!, "terminal");
    tap(card("Arena run")!, "open control room");
    tap(card("Mob visuals")!, "open");
    expect(opened).toEqual(["q1:terminal", "run:p9", "i1"]);
    expect(card("Arena run")!.textContent).toContain("3 decisions waiting");
  });

  it("marks the item a push names, and says when there is none", () => {
    Element.prototype.scrollIntoView = vi.fn();
    draw(snap([row()]));
    expect(focusItem("i1")).toBe(true);
    expect(card("Mob visuals")!.classList.contains("focus")).toBe(true);
    // A snapshot keeps the mark.
    draw(snap([row()]));
    expect(card("Mob visuals")!.classList.contains("focus")).toBe(true);
    expect(focusItem("gone")).toBe(false);
  });
});
