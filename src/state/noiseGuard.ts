// The churn guard's offer at the end of a turn (efficiency plan G1): when a session
// stops and its folder has only editor noise left, a notice offers to restore it
// (saved first, 14 days). It never restores by itself, and the same noise isn't
// offered twice.

import { gitNoiseRestore, gitNoiseScan } from "../ipc/git";
import { onHookEvent } from "../ipc/hooks";
import { onlyNoiseLeft } from "../panels/Git/noise";
import { flash } from "../util/flash";
import { getRegistry } from "./registry";
import { toolEditedPaths } from "./toolEdits";

/** How long the offer stays up. */
const OFFER_MS = 20_000;

/** The noise last offered per folder, so a turn that changes nothing doesn't ask again. */
const offered = new Map<string, string>();
let shown: HTMLElement | null = null;

async function check(instanceId: string): Promise<void> {
  const inst = getRegistry().instances.find((i) => i.id === instanceId);
  if (!inst?.workingDir) return;
  const scan = await gitNoiseScan(inst.workingDir, inst.projectId, toolEditedPaths());
  if (!onlyNoiseLeft(scan)) return;
  const key = scan.noise.map((f) => `${f.path}:${f.after}`).join("|");
  if (offered.get(inst.workingDir) === key) return;
  offered.set(inst.workingDir, key);
  const n = scan.noise.length;
  offer(`Only editor noise is left in ${inst.workingDir.split(/[\\/]/).pop()}: ${n} file${n === 1 ? "" : "s"}.`, () =>
    gitNoiseRestore(inst.workingDir, inst.projectId, scan.noise.map((f) => f.path), toolEditedPaths()).then(
      (saved) => flash(`restored ${saved.files.length} noise file${saved.files.length === 1 ? "" : "s"}; the Git panel can bring them back`),
      (e: unknown) => flash(`couldn't restore the noise: ${e instanceof Error ? e.message : String(e)}`),
    ),
  );
}

/** A notice with "restore" and "not now", bottom right. */
function offer(text: string, restore: () => void): void {
  shown?.remove();
  const node = document.createElement("div");
  node.setAttribute("role", "status");
  Object.assign(node.style, {
    position: "fixed",
    right: "16px",
    bottom: "44px",
    zIndex: "9999",
    display: "flex",
    gap: "8px",
    alignItems: "center",
    padding: "6px 10px",
    font: "11.5px var(--wb-mono)",
    color: "var(--wb-text)",
    background: "var(--wb-panel)",
    border: "1px solid var(--wb-borderActive)",
  });
  const close = () => {
    node.remove();
    if (shown === node) shown = null;
  };
  const say = document.createElement("span");
  say.textContent = text;
  const yes = document.createElement("button");
  yes.type = "button";
  yes.textContent = "restore (saved 14 days)";
  yes.onclick = () => {
    close();
    restore();
  };
  const no = document.createElement("button");
  no.type = "button";
  no.textContent = "not now";
  no.onclick = close;
  node.append(say, yes, no);
  document.body.appendChild(node);
  shown = node;
  setTimeout(close, OFFER_MS);
}

let started = false;

/** Listen for turns ending; once, at startup. */
export function initNoiseGuard(): void {
  if (started) return;
  started = true;
  void onHookEvent((env) => {
    if (env.event.hook_event_name === "Stop") void check(env.instanceId).catch(() => {});
  }).catch(() => {});
}
