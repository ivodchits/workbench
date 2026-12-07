// The control room's composer (autonomous plan AM1.2, AM4.2): the session
// composer's look and its pure parts (the draft kept per key, ↵ to send, ⇧↵ for a
// line) with its own send path. It doesn't type into a terminal: what it sends
// goes to the run, so a pasted image or a dropped file is stored with Duck's
// attachments (kept as long as the run refers to it) rather than as a token for
// the TUI. Like the session composer it has the 🎤 voice message, and a sketch pad
// whose drawing is attached as a picture (AM7.5).

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import "../../theme/transcript.css";

import { attachBytes, attachPaths, type StoredFile } from "../../ipc/assistant";
import { isOsFileDrag, osDropPaths } from "../../ipc/osDrop";
import { setDraft, useDraft } from "../../state/composer";
import { flash } from "../../util/flash";
import { SketchButton } from "../SketchPopover";
import { useNoteMic } from "../useNoteMic";

const MAX_FIELD_PX = 220;

interface Props {
  /** The draft's key: it survives a switch of views and a restart. */
  draftKey: string;
  placeholder: string;
  sendLabel: string;
  /** Text and files; resolve false to keep them in the field. */
  onSend(text: string, files: StoredFile[]): boolean | void;
  /** Allow sending files with no words. */
  filesAlone?: boolean;
  disabled?: boolean;
  /** Shown over the field ("replying to …"). */
  above?: ReactNode;
  /** In the bar, before the hint (the start screen's checkbox). */
  bar?: ReactNode;
  autoFocus?: boolean;
  /** A taller field to start with (the start screen). */
  minRows?: number;
  /** Focus the field whenever this changes to something (Reply on a post, AM7.5). */
  focusOn?: unknown;
  /** The hint after ↵ and ⇧↵. */
  hint?: string;
}

function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export default function RunComposer({ draftKey, placeholder, sendLabel, onSend, filesAlone, disabled, above, bar, autoFocus, minRows = 1, focusOn, hint }: Props) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const mic = useNoteMic(draftKey, fieldRef, disabled);
  // Reply pressed: the field is ready to type in, the caret at the draft's end.
  useEffect(() => {
    if (focusOn === null || focusOn === undefined) return;
    const f = fieldRef.current;
    if (!f) return;
    f.focus();
    f.setSelectionRange(f.value.length, f.value.length);
  }, [focusOn]);
  const draft = useDraft(draftKey);
  const [files, setFiles] = useState<StoredFile[]>([]);
  const [busy, setBusy] = useState(0);
  const [dragging, setDragging] = useState(false);
  const canSend = !disabled && busy === 0 && (draft.trim().length > 0 || (filesAlone === true && files.length > 0));

  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field || field.getClientRects().length === 0) return;
    field.style.height = "auto";
    const wanted = field.scrollHeight + (field.offsetHeight - field.clientHeight);
    field.style.height = `${Math.min(wanted, MAX_FIELD_PX)}px`;
    field.style.overflowY = wanted > MAX_FIELD_PX ? "auto" : "hidden";
  }, [draft]);

  const store = (work: Promise<StoredFile[]>) => {
    setBusy((n) => n + 1);
    void work
      .then((stored) => setFiles((f) => [...f, ...stored]))
      .catch((e: unknown) => flash(`couldn't attach that: ${String(e)}`))
      .finally(() => setBusy((n) => n - 1));
  };

  /** Images (pasted, or drawn on the pad) stored with Duck's attachments. */
  const attachImages = (images: File[]) =>
    store(
      Promise.all(
        images.map(async (f, i) =>
          attachBytes(f.name || `pasted-${Date.now()}-${i}.${f.type.slice(6) || "png"}`, base64(new Uint8Array(await f.arrayBuffer()))),
        ),
      ),
    );

  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const images = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) return;
    e.preventDefault();
    attachImages(images);
  };

  const onDrop = (e: React.DragEvent) => {
    setDragging(false);
    if (!isOsFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    const dropped = Array.from(e.dataTransfer.files);
    store(
      osDropPaths(dropped).then(async (paths) => {
        if (!paths.length) throw new Error("the dropped files couldn't be read");
        const r = await attachPaths(paths);
        if (r.failed.length) flash(`not attached: ${r.failed.join(", ")}`);
        return r.stored;
      }),
    );
  };

  const send = () => {
    if (!canSend) return;
    if (onSend(draft.trim(), files) === false) return;
    setDraft(draftKey, "");
    setFiles([]);
    fieldRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape" && mic.escape()) {
      e.preventDefault();
      return;
    }
    if (e.key !== "Enter" || e.shiftKey || e.altKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    send();
  };

  return (
    <div
      className="wb-cmp"
      onDragOver={(e) => {
        if (!isOsFileDrag(e.dataTransfer)) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      style={dragging ? { outline: "1px dashed var(--wb-borderActive)", outlineOffset: -3 } : undefined}
    >
      {above}
      {(files.length > 0 || busy > 0) && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {files.map((f) => (
            <span
              key={f.id}
              title={f.path}
              style={{ display: "inline-flex", alignItems: "center", gap: 5, border: "1px solid var(--wb-border)", padding: "1px 4px 1px 2px", color: "var(--wb-textDim2)" }}
            >
              {f.thumb ? <img src={f.thumb} alt="" style={{ height: 22, display: "block" }} /> : <span style={{ padding: "0 3px" }}>▤</span>}
              <span style={{ maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.name}</span>
              <button type="button" onClick={() => setFiles((all) => all.filter((x) => x.id !== f.id))} title="remove" style={{ padding: "0 4px" }}>
                ✕
              </button>
            </span>
          ))}
          {busy > 0 && <span style={{ color: "var(--wb-textFaint)" }}>attaching…</span>}
        </div>
      )}
      <textarea
        ref={fieldRef}
        className="wb-cmp-field"
        value={draft}
        rows={minRows}
        spellCheck={false}
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-label={placeholder}
        disabled={disabled}
        onChange={(e) => setDraft(draftKey, e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
      <div className="wb-cmp-bar">
        {bar}
        {mic.status ?? (
          <span className="wb-cmp-hint">
            <b>↵</b> {sendLabel} · <b>⇧↵</b> new line · {hint ?? "paste or drop to attach"}
          </span>
        )}
        {mic.buttons}
        <SketchButton onPicture={(f) => attachImages([f])} disabled={disabled} />
        <button type="button" className="wb-cmp-send" disabled={!canSend} onClick={send}>
          {sendLabel}
        </button>
      </div>
    </div>
  );
}
