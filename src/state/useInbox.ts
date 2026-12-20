// The inbox as a list (efficiency plan I1): this machine's rows, as its snapshot
// publishes them, and every other machine's from its fleet snapshot, in one order.
// Dismissing or putting off another machine's item is an action sent to it. This
// machine's rows are also what its summaries are made for (I3).

import { useEffect, useMemo, useState } from "react";

import { runSummaries } from "../autonomous/phone";
import { useAutoState } from "../autonomous/client";
import { sendRemote } from "../panels/remoteSession";
import { useAutopilotBadges } from "./autopilotBadges";
import { useDuckTasks } from "./duckOwned";
import { useFleet } from "./fleet";
import { useFleetViews } from "./fleetView";
import {
  dismissInbox,
  dispatchInbox,
  laterInbox,
  localRows,
  mergeInbox,
  useInboxState,
  type InboxItem,
  type InboxRow,
  type MachineRows,
} from "./inbox";
import { useInboxPanel } from "./inboxPanel";
import { summarizeRows } from "./inboxSummary";
import { isRunWorker } from "./notifications";
import { useRegistry } from "./registry";

/** How often the list is ordered again, so a "later" whose hour is up moves back. */
const REORDER_MS = 60_000;

const nowS = () => Math.floor(Date.now() / 1000);

/** This machine's rows: what its snapshot carries and its own list shows. */
export function useLocalInboxRows(): InboxRow[] {
  const registry = useRegistry();
  const state = useInboxState();
  const duck = useDuckTasks();
  const autopilots = useAutopilotBadges();
  const auto = useAutoState();

  // A deleted session's item goes with it (once the registry has loaded).
  useEffect(() => {
    if (registry.loaded && !registry.error) dispatchInbox({ type: "keep", ids: new Set(registry.instances.map((i) => i.id)) });
  }, [registry]);

  return useMemo(() => {
    const names = new Map(registry.projects.map((p) => [p.id, p.name]));
    return localRows(state, {
      instances: registry.instances,
      projectName: (id) => names.get(id) ?? "",
      excluded: (id) => duck.has(id) || isRunWorker(id) || autopilots.get(id)?.state === "running",
      runs: runSummaries(auto.runs, auto.snapshots),
      now: nowS(),
    });
  }, [registry, state, duck, autopilots, auto]);
}

/** Everything waiting on you, here and on the fleet's other machines, in order. */
export function useInbox(): InboxItem[] {
  const local = useLocalInboxRows();
  const { summaries, summariesOff, loaded } = useInboxPanel();
  useEffect(() => summarizeRows(local), [local, summaries, summariesOff, loaded]);
  const fleet = useFleet();
  const views = useFleetViews();
  const [now, setNow] = useState(nowS);
  useEffect(() => {
    const t = setInterval(() => setNow(nowS()), REORDER_MS);
    return () => clearInterval(t);
  }, []);
  return useMemo(() => {
    const others: MachineRows[] = (fleet?.members ?? []).map((m) => ({
      machine: m.id,
      machineName: m.name,
      rows: views.get(m.id)?.snapshot?.inbox ?? [],
    }));
    return mergeInbox(local, others, now);
  }, [local, fleet, views, now]);
}

/** Dismiss an item, on the machine its session runs on. A run's row has no item to
 *  dismiss: its decisions are answered in its control room. */
export function dismissItem(item: InboxItem): void {
  if (!item.instanceId) return;
  if (item.machine) sendRemote(item.machine, { type: "inbox", op: "dismiss", instanceId: item.instanceId });
  else dismissInbox(item.instanceId);
}

/** Put an item off for an hour or until its session's next turn. */
export function laterItem(item: InboxItem): void {
  if (!item.instanceId) return;
  if (item.machine) sendRemote(item.machine, { type: "inbox", op: "later", instanceId: item.instanceId });
  else laterInbox(item.instanceId);
}
