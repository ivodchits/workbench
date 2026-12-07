// The 🎤 voice message of the session composer (`voiceNote`), for any composer with
// a draft key (autonomous plan AM7.5: the run's feed, a decision's answer). The
// transcript lands in the draft `key` to read over and send, never sent unseen.

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { clock } from "../util/dictation";
import { cancelNote, dismissNoteError, NOTE_MAX_S, startNote, stopNote, useNoteState } from "./voiceNote";

export interface NoteMic {
  /** The recording's line for the bar, while there is one (or its problem). */
  status: ReactNode | null;
  /** The mic button, and cancel while recording. */
  buttons: ReactNode;
  /** Esc: drops a recording; true when it did. */
  escape(): boolean;
}

export function useNoteMic(key: string, field: RefObject<HTMLTextAreaElement | null>, disabled = false): NoteMic {
  const note = useNoteState();
  const here = note.instanceId === key ? note.phase : "idle";
  const elsewhere = note.phase !== "idle" && note.instanceId !== key;
  const error = note.error?.instanceId === key ? note.error.text : null;
  const [, tick] = useState(0);
  useEffect(() => {
    if (here !== "recording") return;
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, [here]);
  const seconds = here === "recording" ? Math.floor((Date.now() - note.since) / 1000) : 0;
  // A transcript that just landed: the caret goes to its end, ready for ↵.
  const was = useRef(false);
  useEffect(() => {
    if (was.current && here === "idle" && !error) {
      const f = field.current;
      if (f) {
        f.focus();
        f.setSelectionRange(f.value.length, f.value.length);
      }
    }
    was.current = here === "transcribing";
  }, [here, error, field]);

  const toggle = () => {
    if (here === "recording") void stopNote();
    else if (here === "idle") void startNote(key);
  };

  const status =
    here === "idle" && !error ? null : (
      <span className={error ? "wb-cmp-hint wb-cmp-voice-error" : "wb-cmp-hint wb-cmp-voice"} role="status">
        {here === "starting" ? (
          "opening the microphone…"
        ) : here === "recording" ? (
          <>
            <span className="wb-cmp-voice-dot">●</span> recording {clock(seconds)}
            {seconds >= NOTE_MAX_S - 10 && ` (stops at ${clock(NOTE_MAX_S)})`} — <b>■</b> puts the text in the field · <b>Esc</b> drops it
          </>
        ) : here === "transcribing" ? (
          "transcribing…"
        ) : (
          <>
            {error}{" "}
            <button type="button" onClick={() => dismissNoteError(key)} title="dismiss">
              ✕
            </button>
          </>
        )}
      </span>
    );

  const buttons = (
    <>
      {(here === "recording" || here === "starting") && (
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={cancelNote} title="drop the recording (Esc)">
          cancel
        </button>
      )}
      <button
        type="button"
        className={here === "recording" ? "wb-cmp-mic wb-cmp-mic-on" : "wb-cmp-mic"}
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggle}
        disabled={disabled || elsewhere || here === "starting" || here === "transcribing"}
        aria-label={here === "recording" ? "stop recording and transcribe" : "record a voice message"}
        title={
          elsewhere
            ? "the microphone is recording for another field"
            : here === "recording"
              ? "stop; the text goes into the field to check and send"
              : "record a voice message — transcribed on this PC into the field"
        }
      >
        {here === "recording" ? "■ stop" : here === "transcribing" ? "…" : "🎤"}
      </button>
    </>
  );

  return {
    status,
    buttons,
    escape() {
      if (here !== "recording" && here !== "starting") return false;
      cancelNote();
      return true;
    },
  };
}
