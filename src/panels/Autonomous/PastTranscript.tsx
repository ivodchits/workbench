// A worker's transcript, read-only (AM6.1): a past run's worker, read by its Claude
// Code session id, whether or not its session is still in the dock. The console's
// own feed and renderer draw it; nothing follows, since nothing is appended. A
// worker that ran on another machine (AM6.6) is read there, over the fleet, with
// that machine's media.

import { useEffect, useRef, useState } from "react";

import "../../theme/transcript.css";

import { fleetMedia } from "../../state/fleetMedia";
import { desktopMedia } from "../../state/media";
import { createFeed } from "../../transcript/feed";
import { fleetSessionSource } from "../../transcript/fleetSource";
import { createRenderer } from "../../transcript/render";
import { sessionSource } from "../../transcript/sessionSource";

export default function PastTranscript({
  sessionId,
  title,
  machine,
  onClose,
}: {
  sessionId: string;
  title: string;
  /** The machine it ran on, when not this one: its fleet id and name. */
  machine?: { id: string; name: string } | null;
  onClose(): void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState({ ready: false, count: 0, earlier: false, loading: false });
  const loadEarlier = useRef<() => void>(() => {});
  const machineId = machine?.id ?? null;
  const machineName = machine?.name ?? "";

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const renderer = createRenderer(list, { media: machineId ? fleetMedia(machineId, machineName) : desktopMedia });
    let first = true;
    const feed = createFeed(machineId ? fleetSessionSource(machineId, sessionId) : sessionSource(sessionId), (why) => {
      const scroll = scrollRef.current;
      const fromEnd = scroll ? scroll.scrollHeight - scroll.scrollTop : 0;
      renderer.update(feed.items);
      setState({ ready: feed.ready, count: feed.items.length, earlier: feed.hasEarlier, loading: feed.loading });
      if (!scroll) return;
      // The newest first: it opens at the end, and an earlier page keeps your place.
      if (first && feed.items.length) {
        scroll.scrollTop = scroll.scrollHeight;
        first = false;
      } else if (why === "prepend") scroll.scrollTop = scroll.scrollHeight - fromEnd;
    });
    loadEarlier.current = () => void feed.loadEarlier();
    return () => {
      feed.stop();
      renderer.clear();
    };
  }, [sessionId, machineId, machineName]);

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "0 12px 8px", color: "var(--wb-textDim2)" }}>
        <button type="button" className="wb-auto-chip" onClick={onClose} title="back to the board">
          ← board
        </button>
        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</span>
        <span style={{ color: "var(--wb-textFaint)" }} title={sessionId}>
          transcript{machine ? ` on ${machine.name}` : ""} · read-only
        </span>
      </div>
      <div ref={scrollRef} style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "0 12px 12px" }}>
        {state.earlier && (
          <button type="button" className="wb-auto-link" disabled={state.loading} onClick={() => loadEarlier.current()} style={{ marginBottom: 8 }}>
            {state.loading ? "loading…" : "earlier"}
          </button>
        )}
        <div ref={listRef} />
        {state.ready && state.count === 0 && (
          <div className="wb-auto-empty">{machine ? `the transcript isn't on ${machine.name} any more, or ${machine.name} isn't connected` : "the transcript isn't on this machine any more"}</div>
        )}
      </div>
    </div>
  );
}
