// Repo cleanup (efficiency plan G2): old branches and worktrees in one look.
//
// Merged branches and worktrees with nothing unlanded start ticked. A branch whose
// upstream is gone doesn't: a squash merge or a rebase hides from git that it
// landed, so its row shows the commits that would be lost. Unpushed commits and
// stashes are listed for information. A removed branch can be brought back for 30
// days. Below, one line per other project with something to clean or push, which
// opens that project's list here.

import { useCallback, useEffect, useState } from "react";
import { gitCleanupApply, gitCleanupRestore, gitCleanupScan, type CleanupDone, type CleanupScan } from "../../ipc/git";
import { getRegistry } from "../../state/registry";
import { sameDir } from "../../state/worktree";
import { GLYPH } from "../../theme";
import Modal from "../InstanceManager/Modal";
import { age, branchKey, initialTicks, inUseDirs, picked, reasonText, repoLine, worktreeKey } from "./cleanup";
import { confirmButtonStyle, miniActionStyle } from "./format";

interface Repo {
  root: string;
  name: string;
}

/** Folders sessions on the rail work in: what the scan leaves out. */
const inUse = () => inUseDirs(getRegistry().instances);

/** The other local projects, each its own repo. */
function otherRepos(root: string): Repo[] {
  const seen = new Set<string>();
  return getRegistry()
    .projects.filter((p) => !p.remoteSshDest && !sameDir(p.rootPath, root))
    .filter((p) => {
      const k = p.rootPath.replace(/\\/g, "/").toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .map((p) => ({ root: p.rootPath, name: p.name }));
}

const err = (e: unknown) => String(e instanceof Error ? e.message : e);

export default function CleanupDialog({
  repoRoot,
  name,
  onClose,
  onChanged,
}: {
  repoRoot: string;
  name: string;
  onClose: () => void;
  /** Something was removed or brought back in `repoRoot`: the panel re-reads. */
  onChanged: () => void;
}) {
  const [repo, setRepo] = useState<Repo>({ root: repoRoot, name });
  const [scan, setScan] = useState<CleanupScan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ticks, setTicks] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CleanupDone | null>(null);
  const [others, setOthers] = useState<{ repo: Repo; line: string }[] | null>(null);

  const read = useCallback(async (root: string) => {
    try {
      const s = await gitCleanupScan(root, inUse());
      setScan(s);
      setTicks(initialTicks(s));
      setError(null);
    } catch (e) {
      setScan(null);
      setError(err(e));
    }
  }, []);

  useEffect(() => {
    setScan(null);
    setResult(null);
    void read(repo.root);
  }, [repo.root, read]);

  // Across projects: one line each, read once when the dialog opens.
  useEffect(() => {
    let live = true;
    const list = otherRepos(repoRoot);
    void Promise.all(
      list.map((r) =>
        gitCleanupScan(r.root, inUse())
          .then((s) => ({ repo: r, line: repoLine(s) }))
          .catch(() => ({ repo: r, line: null })),
      ),
    ).then((all) => {
      if (live) setOthers(all.filter((o): o is { repo: Repo; line: string } => o.line !== null));
    });
    return () => {
      live = false;
    };
  }, [repoRoot]);

  const changed = () => {
    if (sameDir(repo.root, repoRoot)) onChanged();
  };

  const toggle = (key: string) =>
    setTicks((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const remove = async () => {
    if (!scan) return;
    const { branches, worktrees } = picked(scan, ticks);
    setBusy(true);
    try {
      setResult(await gitCleanupApply(repo.root, inUse(), branches, worktrees));
      changed();
      await read(repo.root);
    } catch (e) {
      setResult({ done: [], failed: [err(e)] });
    } finally {
      setBusy(false);
    }
  };

  const bringBack = async (branch: string) => {
    setBusy(true);
    try {
      const line = await gitCleanupRestore(repo.root, branch);
      setResult({ done: [line], failed: [] });
      changed();
      await read(repo.root);
    } catch (e) {
      setResult({ done: [], failed: [err(e)] });
    } finally {
      setBusy(false);
    }
  };

  const now = Date.now();
  const count = scan ? picked(scan, ticks) : null;
  const n = count ? count.branches.length + count.worktrees.length : 0;
  const nothing = scan && scan.branches.length === 0 && scan.worktrees.length === 0;

  return (
    <Modal title={`Clean up · ${repo.name}`} onClose={onClose} width={620}>
      <div style={{ maxHeight: "min(64vh, 620px)", overflowY: "auto", font: "11.5px var(--wb-mono)", color: "var(--wb-text)" }}>
        {result && (result.done.length > 0 || result.failed.length > 0) && (
          <div style={{ marginBottom: 10, whiteSpace: "pre-wrap" }}>
            {result.done.map((l) => (
              <div key={l} style={{ color: "var(--wb-done)" }}>
                {GLYPH.ok} {l}
              </div>
            ))}
            {result.failed.map((l) => (
              <div key={l} style={{ color: "var(--wb-needs)" }}>
                {GLYPH.fail} {l}
              </div>
            ))}
          </div>
        )}
        {error ? (
          <div style={{ color: "var(--wb-needs)" }}>
            {GLYPH.warn} {error}
          </div>
        ) : !scan ? (
          <div style={{ color: "var(--wb-textFaint)" }}>reading the repo…</div>
        ) : (
          <>
            {nothing && <div style={{ color: "var(--wb-textDim2)" }}>Nothing to clean up: no merged branches or finished worktrees.</div>}
            {scan.branches.length > 0 && <Head>branches</Head>}
            {scan.branches.map((b) => (
              <Row key={b.name} checked={ticks.has(branchKey(b.name))} onToggle={() => toggle(branchKey(b.name))} disabled={busy}>
                <span style={{ color: "var(--wb-accent)" }}>{b.name}</span>
                <Dim>
                  {" "}
                  · {reasonText(b.reason, scan.base)} · {age(b.date, now)}
                </Dim>
                <Lost lines={b.lost} count={b.lostCount} />
              </Row>
            ))}
            {scan.worktrees.length > 0 && <Head>worktrees</Head>}
            {scan.worktrees.map((w) => (
              <Row key={w.path} checked={ticks.has(worktreeKey(w.path))} onToggle={() => toggle(worktreeKey(w.path))} disabled={busy}>
                <span>{w.path}</span>
                <Dim>
                  {" "}
                  · {w.branch ?? "detached"} · {reasonText(w.reason, scan.base)}
                  {w.withBranch && " · its branch goes too"}
                  {w.unlanded > 0 && w.branch && ` · ${w.unlanded} commit${w.unlanded === 1 ? "" : "s"} stay on ${w.branch}`}
                </Dim>
                <Lost lines={w.lost} count={w.lostCount} />
              </Row>
            ))}
            {(scan.unpushed.length > 0 || scan.stashes.length > 0) && <Head>for information</Head>}
            {scan.unpushed.map((u) => (
              <Line key={u.branch}>
                {u.branch}
                <Dim>
                  {" "}
                  · {u.ahead} commit{u.ahead === 1 ? "" : "s"} {u.upstream ? `not on ${u.upstream}` : "on no remote"}
                </Dim>
              </Line>
            ))}
            {scan.stashes.map((s) => (
              <Line key={s.reference}>
                {s.reference}
                <Dim>
                  {" "}
                  · {age(s.date, now)} old · {s.message}
                </Dim>
              </Line>
            ))}
            {scan.removed.length > 0 && <Head>removed in the last 30 days</Head>}
            {scan.removed.map((r) => (
              <Line key={r.name}>
                {r.name}
                <Dim>
                  {" "}
                  · {r.sha.slice(0, 7)} · {age(r.at, now)}
                </Dim>
                <button onClick={() => void bringBack(r.name)} disabled={busy} style={{ ...miniActionStyle, marginLeft: 10 }}>
                  bring back
                </button>
              </Line>
            ))}
          </>
        )}
        {others && others.length > 0 && (
          <>
            <Head>other projects</Head>
            {others.map((o) => (
              <Line key={o.repo.root}>
                <button
                  onClick={() => setRepo(o.repo)}
                  disabled={busy}
                  style={{ ...miniActionStyle, marginLeft: 0, color: sameDir(o.repo.root, repo.root) ? "var(--wb-accent)" : "var(--wb-text)", font: "11.5px var(--wb-mono)" }}
                >
                  {o.repo.name}
                </button>
                <Dim> · {o.line}</Dim>
              </Line>
            ))}
            {!sameDir(repo.root, repoRoot) && (
              <Line>
                <button onClick={() => setRepo({ root: repoRoot, name })} disabled={busy} style={{ ...miniActionStyle, marginLeft: 0 }}>
                  ← back to {name}
                </button>
              </Line>
            )}
          </>
        )}
      </div>
      <div style={{ marginTop: 10, font: "10.5px var(--wb-mono)", color: "var(--wb-textFaint)", lineHeight: 1.5 }}>
        Never offered: a folder a session on the rail works in, a run&apos;s slots, uncommitted files, the current and default branch.
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <button onClick={onClose} style={confirmButtonStyle}>
          close
        </button>
        <button
          onClick={() => void remove()}
          disabled={busy || n === 0}
          style={{ ...confirmButtonStyle, borderColor: "var(--wb-needs)", color: n === 0 ? "var(--wb-textFaint)" : "var(--wb-needs)" }}
        >
          {busy ? "working…" : `remove ${n}`}
        </button>
      </div>
    </Modal>
  );
}

function Head({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ margin: "12px 0 4px", font: "600 10px var(--wb-mono)", letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--wb-textDim2)" }}>
      {children}
    </div>
  );
}

function Dim({ children }: { children: React.ReactNode }) {
  return <span style={{ color: "var(--wb-textDim2)" }}>{children}</span>;
}

function Line({ children }: { children: React.ReactNode }) {
  return <div style={{ padding: "2px 0 2px 22px" }}>{children}</div>;
}

function Row({ checked, onToggle, disabled, children }: { checked: boolean; onToggle: () => void; disabled: boolean; children: React.ReactNode }) {
  return (
    <label style={{ display: "flex", alignItems: "baseline", gap: 8, padding: "2px 0", cursor: disabled ? "default" : "pointer" }}>
      <input type="checkbox" checked={checked} onChange={onToggle} disabled={disabled} style={{ accentColor: "var(--wb-accent)" }} />
      <span style={{ minWidth: 0, wordBreak: "break-word" }}>{children}</span>
    </label>
  );
}

/** The commits that would be lost with a row. */
function Lost({ lines, count }: { lines: string[]; count: number }) {
  if (count === 0) return null;
  return (
    <div style={{ marginTop: 2, color: "var(--wb-working)" }}>
      would lose {count} commit{count === 1 ? "" : "s"}:
      {lines.map((l) => (
        <div key={l} style={{ paddingLeft: 12, color: "var(--wb-textDim2)" }}>
          {l}
        </div>
      ))}
      {count > lines.length && <div style={{ paddingLeft: 12, color: "var(--wb-textFaint)" }}>…and {count - lines.length} more</div>}
    </div>
  );
}
