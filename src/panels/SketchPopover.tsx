// Draw a picture into a prompt (autonomous plan AM7.5): the sketch pad of Duck's
// drawer (`src/sketch/`), opened over any composer. "Attach" turns the drawing
// into a PNG and hands it to the composer, which attaches it as it would a pasted
// image: a session's prompt gets its image token, the run's feed and a decision's
// answer get a stored file, Duck's composer gets a staged one.

import { useEffect, useRef, useState } from "react";

import { sketchFile } from "../sketch/file";
import { COLORS, emptyDoc, Sketch, type Tool } from "../sketch/model";
import { Pad } from "../sketch/pad";

const TOOLS: { tool: Tool; label: string; title: string }[] = [
  { tool: "pen", label: "✎", title: "pen" },
  { tool: "highlighter", label: "▮", title: "highlighter" },
  { tool: "arrow", label: "➚", title: "arrow" },
  { tool: "text", label: "T", title: "text" },
  { tool: "eraser", label: "⌫", title: "eraser" },
];
const SIZES = [2, 4, 8] as const;

/** The ✎ button that opens the pad over a composer, and the pad. */
export function SketchButton({ onPicture, disabled }: { onPicture(file: File): void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(true)} disabled={disabled} title="draw a picture and attach it" aria-label="draw a picture and attach it">
        ✎ draw
      </button>
      {open && (
        <SketchPopover
          onClose={() => setOpen(false)}
          onDone={(f) => {
            setOpen(false);
            onPicture(f);
          }}
        />
      )}
    </>
  );
}

export default function SketchPopover({ onDone, onClose }: { onDone(file: File): void; onClose(): void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pad = useRef<Pad | null>(null);
  const [sketch] = useState(() => new Sketch(emptyDoc()));
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState<string>(COLORS[0]);
  const [size, setSize] = useState<number>(4);
  const [, bump] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!canvas.current) return;
    const p = new Pad(canvas.current, sketch, { askText: () => window.prompt("Text") });
    pad.current = p;
    const off = sketch.onChange(() => bump((n) => n + 1));
    return () => {
      off();
      p.destroy();
      pad.current = null;
    };
  }, [sketch]);
  useEffect(() => {
    if (pad.current) Object.assign(pad.current, { tool, color, size });
  }, [tool, color, size]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        sketch.undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, sketch]);

  const attach = async () => {
    setBusy(true);
    try {
      const f = await sketchFile(sketch);
      if (f) onDone(f);
    } finally {
      setBusy(false);
    }
  };
  const empty = sketch.doc.marks.length === 0;

  return (
    <div
      role="dialog"
      aria-label="draw a picture"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center" }}
    >
      <div style={{ width: "min(900px, 92vw)", height: "min(640px, 86vh)", display: "flex", flexDirection: "column", background: "var(--wb-bg)", border: "1px solid var(--wb-border)" }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center", padding: 6, borderBottom: "1px solid var(--wb-border)" }}>
          {TOOLS.map((t) => (
            <button key={t.tool} type="button" title={t.title} aria-pressed={tool === t.tool} className={tool === t.tool ? "wb-cmp-mic-on" : undefined} onClick={() => setTool(t.tool)}>
              {t.label}
            </button>
          ))}
          <span style={{ width: 8 }} />
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              title={c}
              aria-label={`colour ${c}`}
              onClick={() => setColor(c)}
              style={{ width: 18, height: 18, padding: 0, background: c, outline: color === c ? "2px solid var(--wb-borderActive)" : "none", outlineOffset: 1 }}
            />
          ))}
          <span style={{ width: 8 }} />
          {SIZES.map((s) => (
            <button key={s} type="button" title={`size ${s}`} aria-pressed={size === s} className={size === s ? "wb-cmp-mic-on" : undefined} onClick={() => setSize(s)}>
              {s === 2 ? "·" : s === 4 ? "•" : "●"}
            </button>
          ))}
          <span style={{ flex: 1 }} />
          <button type="button" onClick={() => sketch.undo()} disabled={empty} title="undo (Ctrl+Z)">
            undo
          </button>
          <button type="button" onClick={() => sketch.clear()} disabled={empty} title="clear the pad">
            clear
          </button>
          <button type="button" onClick={onClose} title="close without attaching (Esc)">
            cancel
          </button>
          <button type="button" className="wb-cmp-send" onClick={() => void attach()} disabled={empty || busy} title="attach the drawing to the prompt">
            attach
          </button>
        </div>
        <canvas ref={canvas} style={{ flex: 1, minHeight: 0, width: "100%", background: "#fff", cursor: "crosshair" }} />
      </div>
    </div>
  );
}
