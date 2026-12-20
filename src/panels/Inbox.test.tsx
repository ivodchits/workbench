// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InboxItem } from "../state/inbox";

const h = vi.hoisted(() => ({
  items: [] as InboxItem[],
  dismissItem: vi.fn(),
  laterItem: vi.fn(),
  handleRemoteAction: vi.fn(),
  openControlRoom: vi.fn(),
  sendRemote: vi.fn(),
  openRemoteConsole: vi.fn(),
  startNext: vi.fn(() => ({ ok: true })),
  openConsole: vi.fn(),
  focusActivePanel: vi.fn(),
  choiceProps: [] as { instanceId: string; inList?: boolean }[],
}));

vi.mock("../state/useInbox", () => ({ useInbox: () => h.items, dismissItem: h.dismissItem, laterItem: h.laterItem }));
vi.mock("../state/remoteActions", () => ({ handleRemoteAction: h.handleRemoteAction, openControlRoom: h.openControlRoom }));
vi.mock("./remoteSession", () => ({
  sendRemote: h.sendRemote,
  openRemoteConsole: h.openRemoteConsole,
  remoteConsolePanelId: (m: string, i: string) => `rconsole:${m}:${i}`,
  useRemoteInstance: () => ({ inst: null, online: true }),
}));
vi.mock("./nextStep", () => ({ nextBlocked: () => null, startNext: h.startNext }));
vi.mock("../ipc/prefs", () => ({ getPref: (_k: string, f: unknown) => Promise.resolve(f), setPref: () => Promise.resolve() }));
vi.mock("../state/consoles", () => ({ openConsole: h.openConsole }));
vi.mock("../state/dock", () => ({ activatePanel: vi.fn(), focusActivePanel: h.focusActivePanel }));
vi.mock("../state/activeProject", () => ({ setActiveProject: vi.fn() }));
vi.mock("../state/diffs", () => ({ openDiff: vi.fn() }));
vi.mock("../state/viewMode", () => ({ setViewMode: vi.fn() }));
vi.mock("../state/registry", () => ({
  getRegistry: () => ({ instances: [{ id: "s1", projectId: "p1", title: "Plan the arena" }], projects: [] }),
}));
vi.mock("../state/media", () => ({ desktopMedia: { resolve: () => Promise.resolve([]) }, desktopActions: () => ({}) }));
vi.mock("../state/fleetMedia", () => ({ fleetMedia: () => ({ resolve: () => Promise.resolve([]) }), fleetActions: () => ({}) }));
vi.mock("../state/pendingChoice", () => ({
  usePendingChoice: (id: string) => (id === "s1" ? { id: "c1", kind: "permission" } : null),
}));
// The prompt's own card is the console's; here, a stand-in that takes the keyboard
// the way it does.
vi.mock("./ChoiceCard", () => ({
  default: (p: { instanceId: string; inList?: boolean }) => {
    h.choiceProps.push(p);
    return <div className="wb-chc" tabIndex={0} data-choice={p.instanceId} />;
  },
}));
vi.mock("./RemoteChoiceCard", () => ({ default: () => <div className="wb-chc" tabIndex={0} /> }));

import Inbox from "./Inbox";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function item(over: Partial<InboxItem> & Pick<InboxItem, "key" | "kind" | "instanceId">): InboxItem {
  return {
    runId: null,
    projectId: "p1",
    projectName: "demiurge",
    title: `session ${over.instanceId}`,
    since: Math.floor(Date.now() / 1000) - 120,
    ask: null,
    reply: null,
    media: [],
    edited: false,
    decisions: 0,
    laterUntil: null,
    machine: null,
    machineName: null,
    ...over,
  };
}

const question = item({ key: "here/s1", kind: "needs_you", instanceId: "s1", ask: { kind: "permission", text: "Bash npm test" } });
const done1 = item({ key: "here/s2", kind: "done", instanceId: "s2", reply: "The cave bodies have three head shapes now." });
const done2 = item({ key: "L/s3", kind: "done", instanceId: "s3", machine: "L", machineName: "laptop", reply: "Tests pass." });

let host: HTMLDivElement;
let root: Root;
const draw = () => act(() => root.render(<Inbox />));
const list = () => host.querySelector<HTMLElement>(".wb-inbox-list")!;
const card = (key: string) => host.querySelector<HTMLElement>(`[data-inbox-key="${key}"]`)!;
const press = (key: string, target: Element = document.activeElement ?? list()) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { value: 1600, configurable: true });
  Element.prototype.scrollIntoView = () => {};
  h.items = [question, done1, done2];
  h.choiceProps = [];
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  draw();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the inbox panel (I2)", () => {
  it("shows the counts and a card per item, the prompt on the console's card, kept off Esc", () => {
    expect(host.querySelector(".wb-inbox-counts")?.textContent).toBe("1 need you · 2 done");
    expect(card("here/s1")).toBeTruthy();
    expect(card("here/s2").textContent).toContain("The cave bodies");
    expect(card("L/s3").textContent).toContain("laptop");
    expect(h.choiceProps[h.choiceProps.length - 1]).toMatchObject({ instanceId: "s1", inList: true });
  });

  it("moves with the arrows from the first item, the keyboard on the selected card (a prompt's own card)", () => {
    expect(card("here/s1").classList.contains("wb-inbox-sel")).toBe(true);
    act(() => list().focus());
    press("ArrowDown");
    expect(card("here/s2").classList.contains("wb-inbox-sel")).toBe(true);
    expect(document.activeElement).toBe(card("here/s2"));
    press("ArrowDown");
    press("ArrowDown");
    expect(document.activeElement).toBe(card("L/s3"));
    press("ArrowUp");
    press("ArrowUp");
    expect(card("here/s1").classList.contains("wb-inbox-sel")).toBe(true);
    expect(document.activeElement).toBe(card("here/s1").querySelector(".wb-chc"));
  });

  it("opens the session with Enter, never answering the prompt", () => {
    act(() => card("here/s1").querySelector<HTMLElement>(".wb-chc")!.focus());
    press("Enter");
    expect(h.openConsole).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }));
    expect(h.handleRemoteAction).not.toHaveBeenCalled();
  });

  it("dismisses with X and puts off with L; the next item is selected when one leaves", () => {
    act(() => card("here/s2").focus());
    press("l");
    expect(h.laterItem).toHaveBeenCalledWith(done1);
    press("x");
    expect(h.dismissItem).toHaveBeenCalledWith(done1);
    h.items = [question, done2];
    draw();
    expect(card("L/s3").classList.contains("wb-inbox-sel")).toBe(true);
    expect(document.activeElement).toBe(card("L/s3"));
  });

  it("replies with R: the field takes the keyboard and Enter sends to the session's machine", () => {
    act(() => card("here/s2").focus());
    press("r");
    const field = card("here/s2").querySelector<HTMLTextAreaElement>("[data-inbox-reply]")!;
    expect(document.activeElement).toBe(field);
    // Letters typed there are text, not the list's keys.
    press("x", field);
    expect(h.dismissItem).not.toHaveBeenCalled();
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      set.call(field, "pick the round one");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    press("Enter", field);
    expect(h.handleRemoteAction).toHaveBeenCalledWith({ type: "prompt", instanceId: "s2", text: "pick the round one" });
    // Esc in the field goes back to the card.
    press("Escape", field);
    expect(document.activeElement).toBe(card("here/s2"));
  });

  it("starts the next step with N, the field its note; another machine's goes there", () => {
    act(() => card("here/s2").focus());
    press("n");
    expect(h.startNext).toHaveBeenCalledWith("s2", "compact", "", expect.any(Function));
    act(() => card("L/s3").focus());
    press("n");
    expect(h.sendRemote).toHaveBeenCalledWith("L", { type: "next", instanceId: "s3", text: "" });
  });

  it("hands the keyboard back to the dock with Esc", () => {
    act(() => card("here/s2").focus());
    press("Escape");
    expect(h.focusActivePanel).toHaveBeenCalled();
  });

  it("folds to a strip with the counts, and opens again from it", () => {
    act(() => host.querySelector<HTMLButtonElement>(".wb-inbox-fold")!.click());
    const strip = host.querySelector<HTMLButtonElement>(".wb-inbox-strip")!;
    expect(strip.textContent).toContain("● 1");
    expect(strip.textContent).toContain("○ 2");
    act(() => strip.click());
    expect(host.querySelector(".wb-inbox-list")).toBeTruthy();
  });

  it("shows an autonomous run as one row that opens its control room", () => {
    h.items = [item({ key: "here/run:r1", kind: "run", instanceId: null, runId: "r1", decisions: 3, title: "Arena run" })];
    draw();
    expect(card("here/run:r1").textContent).toContain("3 decisions");
    act(() => card("here/run:r1").focus());
    press("Enter");
    expect(h.openControlRoom).toHaveBeenCalledWith("p1");
  });
});

describe("summaries in the panel (I3)", () => {
  const long = `${"It did a lot of things. ".repeat(40)}\n\nNext step: I4.`;
  const turn = { kind: "turn" as const, happened: "Added three head shapes.", wants: "Pick one.", problems: ["One test fails.", "The office wasn't checked."], model: "sonnet" as const };

  it("shows a long reply's summary, marked, with its problems, and the full reply a click away", () => {
    h.items = [item({ key: "here/s2", kind: "done", instanceId: "s2", reply: long, summary: turn })];
    draw();
    const c = card("here/s2");
    expect(c.textContent).toContain("Added three head shapes.");
    expect(c.textContent).toContain("wants: Pick one.");
    expect([...c.querySelectorAll(".wb-inbox-problem")].map((x) => x.textContent)).toEqual(["✕ One test fails.", "✕ The office wasn't checked."]);
    expect(c.textContent).toContain("summary · Sonnet");
    expect(c.textContent).not.toContain("It did a lot");
    const unfold = [...c.querySelectorAll("button")].find((b) => b.textContent === "▸ its full reply")!;
    act(() => unfold.click());
    expect(c.textContent).toContain("It did a lot");
  });

  it("with no summary, a long reply's last paragraph; a short one as it is", () => {
    h.items = [
      item({ key: "here/s2", kind: "done", instanceId: "s2", reply: long, summary: "none" }),
      item({ key: "here/s4", kind: "done", instanceId: "s4", reply: "Tests pass.", summary: null }),
    ];
    draw();
    expect(card("here/s2").querySelector(".wb-inbox-reply")?.textContent).toBe("Next step: I4.");
    expect(card("here/s2").textContent).toContain("its last paragraph");
    expect(card("here/s4").querySelector(".wb-inbox-reply")?.textContent).toBe("Tests pass.");
    expect(card("here/s4").querySelector(".wb-inbox-mark")).toBeNull();
  });

  it("a card turns its project off; the header turns all off", () => {
    h.items = [item({ key: "here/s2", kind: "done", instanceId: "s2", reply: long, summary: turn })];
    draw();
    const off = () => [...card("here/s2").querySelectorAll("button")].find((b) => b.textContent?.startsWith("off for demiurge"))!;
    act(() => off().click());
    expect(card("here/s2").textContent).not.toContain("Added three head shapes.");
    expect(off().textContent).toBe("off for demiurge · turn on");
    act(() => off().click());
    expect(card("here/s2").textContent).toContain("Added three head shapes.");
    const select = host.querySelector<HTMLSelectElement>(".wb-inbox-sum")!;
    act(() => {
      select.value = "off";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(card("here/s2").textContent).not.toContain("Added three head shapes.");
    act(() => {
      select.value = "sonnet";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  });

  it("a question's summary under the original, never a permission's", () => {
    const decision = { kind: "decision" as const, deciding: "Where ratings are kept.", options: [{ label: "per account", means: "one rating shared" }], watch: ["Can't be changed later."], model: "haiku" as const };
    h.items = [item({ key: "here/s1", kind: "needs_you", instanceId: "s1", ask: { kind: "question", text: "Which store?" }, summary: decision })];
    draw();
    const c = card("here/s1");
    const body = c.querySelector(".wb-inbox-body")!;
    expect(body.firstElementChild?.classList.contains("wb-chc")).toBe(true);
    expect(c.textContent).toContain("per account — one rating shared");
    expect(c.textContent).toContain("! Can't be changed later.");
    expect(c.textContent).toContain("summary · Haiku");
    h.items = [item({ key: "here/s1", kind: "needs_you", instanceId: "s1", ask: { kind: "permission", text: "Bash ls" }, summary: decision })];
    draw();
    expect(card("here/s1").textContent).not.toContain("Where ratings are kept.");
  });
});
