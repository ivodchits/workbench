import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
vi.mock("../panels/remoteSession", () => ({
  sendRemote: (machine: string, action: unknown) => calls.push(`${machine} ${JSON.stringify(action)}`),
}));
vi.mock("./inbox", async (original) => ({
  ...(await original<typeof import("./inbox")>()),
  dismissInbox: (id: string) => calls.push(`dismiss ${id}`),
  laterInbox: (id: string) => calls.push(`later ${id}`),
}));
vi.mock("../autonomous/client", () => ({ useAutoState: vi.fn() }));
vi.mock("./fleet", () => ({ useFleet: vi.fn() }));
vi.mock("./fleetView", () => ({ useFleetViews: vi.fn() }));
vi.mock("./notifications", () => ({ isRunWorker: () => false }));
vi.mock("./registry", () => ({ useRegistry: vi.fn() }));

import type { InboxItem } from "./inbox";
import { dismissItem, laterItem } from "./useInbox";

const item = (patch: Partial<InboxItem>): InboxItem => ({
  key: "k",
  machine: null,
  machineName: null,
  kind: "done",
  instanceId: "i1",
  runId: null,
  projectId: "p",
  projectName: "wb",
  title: "1",
  since: 0,
  ask: null,
  reply: null,
  media: [],
  edited: false,
  decisions: 0,
  laterUntil: null,
  ...patch,
});

describe("dismissing and putting off an item", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("acts here for this machine's session, and sends it to the session's machine otherwise", () => {
    dismissItem(item({}));
    laterItem(item({}));
    dismissItem(item({ machine: "L", machineName: "laptop", instanceId: "x" }));
    laterItem(item({ machine: "L", machineName: "laptop", instanceId: "x" }));
    expect(calls).toEqual([
      "dismiss i1",
      "later i1",
      'L {"type":"inbox","op":"dismiss","instanceId":"x"}',
      'L {"type":"inbox","op":"later","instanceId":"x"}',
    ]);
  });

  it("leaves a run's row alone: its decisions are answered in its control room", () => {
    dismissItem(item({ kind: "run", instanceId: null, runId: "r" }));
    laterItem(item({ kind: "run", instanceId: null, runId: "r" }));
    expect(calls).toEqual([]);
  });
});
