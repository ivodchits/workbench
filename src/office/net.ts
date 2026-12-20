// The office's link to Workbench (office plan O0.2). Workbench opens the page as
// `/office/#t=<launch token>`; the token is traded once for a session, kept in this
// tab's sessionStorage so a reload still works. Then one socket: the snapshot on
// connect and on every change, and actions back up it — plus one for the transcript the
// sidebar shows (O1.5), on the phone's terms. The same snapshot and actions
// as the phone (`src/remote/protocol.ts`). The page's own settings (`prefs`) are kept by
// Workbench too, in its DB, so they outlive the tab; so are chatter's settings (O4.1),
// whose scenes it asks for here. A `notes` frame on the socket says a project's notes
// changed, for the bookshelves' notes (notesPanel.ts).

import type { ChatterAnswer, ChatterRequest, ChatterSettings } from "../remote/chatter";
import type { PictionaryAnswer, PictionaryRequest } from "../remote/pictionary";
import type { StandupAnswer, StandupRequest } from "../remote/standup";
import type { SpanishAnswer, SpanishRequest } from "../remote/spanish";
import type { TutorDeckAnswer, TutorDeckRequest, TutorFileAnswer, TutorFileRequest, TutorRunAnswer, TutorRunLog, TutorRunRequest } from "../remote/tutorRun";
import type { RemoteAction, RemoteSnapshot } from "../remote/protocol";
import type { ChatterState } from "./chatter";
import { mergeFleet, toMachine, transcriptParams, type OfficeFrame } from "./fleet";
import type { WakeMachine } from "../pwa/wakeState";

const API = "/office/api";
const SESSION_KEY = "wb-office-session";
const RETRY_MIN = 1000;
const RETRY_MAX = 10_000;

export type LinkState =
  | { kind: "connecting" }
  /** `machines`: the fleet's other machines, for the sidebar's wake buttons (W1). */
  | { kind: "live"; snapshot: RemoteSnapshot; machines: WakeMachine[] }
  /** Workbench is unreachable (quit, restarting); retrying. */
  | { kind: "offline" }
  /** No session, or one Workbench no longer knows (it restarted): open the office from Workbench again. */
  | { kind: "signedOut" };

/** CPU (a share of the whole machine, 0–100) and RAM of some of Workbench's
 *  processes (`office/stats.rs`). */
export interface Usage {
  cpu: number;
  ramMb: number;
  processes: number;
}

/** What Workbench costs (office plan O0.4): itself with its webview, and the
 *  sessions' processes under it. */
export interface Cost {
  workbench: Usage;
  sessions: Usage;
}

export interface Link {
  /** Send an action; false when there is no live connection to send it on. */
  send(action: RemoteAction): boolean;
  /** What Workbench costs now, CPU since the previous call; null when it can't say. */
  cost(): Promise<Cost | null>;
  /** The page's settings as saved (`{}` before the first save), once signed in; null
   *  when they can't be had. */
  prefs(): Promise<Record<string, unknown> | null>;
  /** Replace the saved settings; false when that didn't work. */
  savePrefs(prefs: Record<string, unknown>): Promise<boolean>;
  /** Chatter's settings and usage (O4.1); null when they can't be had. */
  chatter(): Promise<ChatterState | null>;
  /** Change some of chatter's settings; the new state, or null. */
  setChatter(patch: Partial<ChatterSettings>): Promise<ChatterState | null>;
  /** A scene for workers who meet, or why there's none; null when Workbench can't be
   *  reached. */
  askScene(req: ChatterRequest): Promise<ChatterAnswer | null>;
  /** Duck's guess at the whiteboard, or a word it draws (O5.4); null when Workbench
   *  can't be reached. */
  pictionary(req: PictionaryRequest): Promise<PictionaryAnswer | null>;
  /** What each project got done the day before, for the standup (O5.5). */
  standup(req: StandupRequest): Promise<StandupAnswer | null>;
  /** Fernando's Spanish lessons: their project, and the word of the day when asked. */
  spanish(req: SpanishRequest): Promise<SpanishAnswer | null>;
  /** One of a tutor's declared commands, by id (tutors plan T1.3): what it printed, or
   *  why not; null when Workbench can't be reached. A `grade` or `test` run's log line
   *  goes to `connect`'s `onLog` too. */
  tutorRun(req: TutorRunRequest): Promise<TutorRunAnswer | null>;
  /** A drill deck from a tutor's manifest's `games`, by the game's id (T3.2); null when
   *  Workbench can't be reached. */
  tutorDeck(req: TutorDeckRequest): Promise<TutorDeckAnswer | null>;
  /** A Markdown file or the answer sheet from a tutor's project (T1.4, T3.1); null when
   *  Workbench can't be reached. */
  tutorFile(req: TutorFileRequest): Promise<TutorFileAnswer | null>;
  /** A signed-in request to `/office/api/<path>` (the TV's Library, O5.3d): its
   *  response, or null with no session or when Workbench can't be reached. */
  request(path: string, init?: RequestInit): Promise<Response | null>;
  /** The URL of `/office/api/<path>` and the headers that sign a request to it, for one
   *  that can't wait on a promise (a disc read as the core goes, O5.3f); null before
   *  there is a session. */
  signed(path: string): { url: string; headers: Record<string, string> } | null;
  /** A socket on `/office/api/<path>` with these query parameters (the transcript's),
   *  signed in; null before there is a session. */
  socket(path: string, params: Record<string, string>): WebSocket | null;
}

function readSession(): string | null {
  try {
    return sessionStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

function saveSession(session: string | null): void {
  try {
    if (session) sessionStorage.setItem(SESSION_KEY, session);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // No storage (a private window): the session lives as long as this page.
  }
}

/** The launch token in the URL, taken out of it so it is neither bookmarked nor reused. */
function takeLaunchToken(): string | null {
  const token = new URLSearchParams(location.hash.slice(1)).get("t");
  if (token) history.replaceState(null, "", location.pathname + location.search);
  return token;
}

async function startSession(token: string): Promise<string | null> {
  try {
    const res = await fetch(`${API}/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { session?: string };
    return body.session ?? null;
  } catch {
    return null;
  }
}

/** Whether Workbench still takes `session`: true, false, or null when it can't be reached. */
async function sessionKnown(session: string): Promise<boolean | null> {
  try {
    const res = await fetch(`${API}/state`, { headers: { Authorization: `Bearer ${session}` } });
    if (res.status === 401) return false;
    return res.ok ? true : null;
  } catch {
    return null;
  }
}

/** `onNotes` hears that a project's notes changed (anywhere: here, the desktop, a
 *  phone), from a `notes` frame on the snapshot socket; `onLog` gets the office log's
 *  lines that tutors' runs bring back. */
export function connect(
  onState: (state: LinkState) => void,
  onNotes?: (projectId: string) => void,
  onLog?: (line: TutorRunLog) => void,
): Link {
  let session: string | null = null;
  let signedIn!: (session: string | null) => void;
  const ready = new Promise<string | null>((resolve) => (signedIn = resolve));
  let socket: WebSocket | null = null;
  let retry = RETRY_MIN;

  const socketTo = (path: string, params: Record<string, string> = {}) => {
    const query = new URLSearchParams(params).toString();
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${API}/${path}${query ? `?${query}` : ""}`;
    return new WebSocket(url, ["wb", `wb-token.${session}`]);
  };

  const open = () => {
    const ws = socketTo("ws");
    socket = ws;
    ws.onmessage = (e) => {
      retry = RETRY_MIN;
      try {
        const data = JSON.parse(String(e.data)) as Partial<RemoteSnapshot> & { type?: string; projectId?: string };
        if (data.type === "notes") {
          if (typeof data.projectId === "string") onNotes?.(data.projectId);
        } else if (Array.isArray(data.instances)) onState({ kind: "live", snapshot: mergeFleet(data as OfficeFrame), machines: (data as OfficeFrame).fleet?.machines ?? [] });
      } catch {
        // Not JSON: nothing like that is sent.
      }
    };
    ws.onclose = async () => {
      if (socket !== ws) return;
      socket = null;
      const known = await sessionKnown(session!);
      if (known === false) {
        saveSession(null);
        return onState({ kind: "signedOut" });
      }
      onState({ kind: "offline" });
      setTimeout(open, retry);
      retry = Math.min(retry * 2, RETRY_MAX);
    };
  };

  /** A signed-in JSON call; its answer, or null when it failed. */
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T | null> => {
    const session = await ready;
    if (!session) return null;
    try {
      const res = await fetch(`${API}/${path}`, {
        method,
        headers: { Authorization: `Bearer ${session}`, ...(body !== undefined && { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return res.ok ? ((await res.json()) as T) : null;
    } catch {
      return null;
    }
  };

  void (async () => {
    onState({ kind: "connecting" });
    const token = takeLaunchToken();
    session = (token && (await startSession(token))) || readSession();
    signedIn(session);
    if (!session) return onState({ kind: "signedOut" });
    saveSession(session);
    open();
  })();

  return {
    async request(path, init = {}) {
      const session = await ready;
      if (!session) return null;
      try {
        return await fetch(`${API}/${path}`, { ...init, headers: { ...init.headers, Authorization: `Bearer ${session}` } });
      } catch {
        return null;
      }
    },
    signed(path) {
      return session ? { url: `${API}/${path}`, headers: { Authorization: `Bearer ${session}` } } : null;
    },
    send(action) {
      if (socket?.readyState !== WebSocket.OPEN) return false;
      // Another machine's worker's goes to its machine (fleet plan F9.3).
      socket.send(JSON.stringify(toMachine(action)));
      return true;
    },
    async cost() {
      if (!session) return null;
      try {
        const res = await fetch(`${API}/stats`, { headers: { Authorization: `Bearer ${session}` } });
        return res.ok ? ((await res.json()) as Cost) : null;
      } catch {
        return null;
      }
    },
    async prefs() {
      const session = await ready;
      if (!session) return null;
      try {
        const res = await fetch(`${API}/prefs`, { headers: { Authorization: `Bearer ${session}` } });
        return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    },
    async savePrefs(prefs) {
      const session = await ready;
      if (!session) return false;
      try {
        const res = await fetch(`${API}/prefs`, {
          method: "PUT",
          headers: { Authorization: `Bearer ${session}`, "Content-Type": "application/json" },
          body: JSON.stringify(prefs),
        });
        return res.ok;
      } catch {
        return false;
      }
    },
    chatter: () => call<ChatterState>("GET", "chatter"),
    setChatter: (patch) => call<ChatterState>("PUT", "chatter", patch),
    askScene: (req) => call<ChatterAnswer>("POST", "chatter", req),
    pictionary: (req) => call<PictionaryAnswer>("POST", "pictionary", req),
    standup: (req) => call<StandupAnswer>("POST", "standup", req),
    spanish: (req) => call<SpanishAnswer>("POST", "spanish", req),
    async tutorRun(req) {
      const answer = await call<TutorRunAnswer>("POST", "tutor/run", req);
      if (answer?.status === "ok" && answer.log) onLog?.(answer.log);
      return answer;
    },
    tutorDeck: (req) => call<TutorDeckAnswer>("POST", "tutor/deck", req),
    tutorFile: (req) => call<TutorFileAnswer>("POST", "tutor/file", req),
    socket(path, params) {
      return session ? socketTo(path, path === "transcript" ? transcriptParams(params) : params) : null;
    },
  };
}
