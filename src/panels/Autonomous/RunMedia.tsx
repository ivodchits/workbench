// A run's media (autonomous plan AM4.1, AM4.2): what a decision or a post carries,
// as the transcript shows it: thumbnails, and the viewer over the panel they're in,
// with open and reveal. A file gone from disk shows as gone (the viewer's card).

import { useEffect, useMemo, useRef } from "react";

import type { StoredFile } from "../../ipc/assistant";
import { openPath, revealPath } from "../../ipc/os";
import { attachMediaViewer, mediaStrip, type MediaRef } from "../../transcript/media";
import { flash } from "../../util/flash";
import { refOfFile } from "./decisionView";

export default function RunMedia({ media }: { media: readonly unknown[] }) {
  const stripRef = useRef<HTMLDivElement>(null);
  const files = useMemo(
    () => (media as Partial<StoredFile>[]).filter((m): m is StoredFile => !!m && typeof m.id === "string" && typeof m.name === "string"),
    [media],
  );
  useEffect(() => {
    const host = stripRef.current;
    if (!host || !files.length) return;
    host.replaceChildren(mediaStrip(files.map(refOfFile)));
    const fileOf = (ref: MediaRef) => files.find((f) => f.id === ref.id);
    return attachMediaViewer(host, host.closest(".wb-auto-panel") ?? host, {
      open: (ref) => {
        const f = fileOf(ref);
        if (f) void openPath(f.path).catch(() => flash("couldn't open it"));
      },
      reveal: (ref) => {
        const f = fileOf(ref);
        if (f) void revealPath(f.path).catch(() => flash("couldn't show it"));
      },
    });
  }, [files]);
  if (!files.length) return null;
  return <div ref={stripRef} style={{ marginTop: 6 }} />;
}
