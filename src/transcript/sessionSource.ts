// A finished session's transcript by its Claude Code session id (autonomous plan
// AM6.1): a past run's worker, read whether or not its session is still in the
// dock. Nothing is followed, since nothing more is written; history is read back
// from the file's end.

import { readSessionBack } from "../ipc/transcript";
import type { TranscriptSource } from "./feed";

export function sessionSource(sessionId: string): TranscriptSource {
  return {
    follow: async () => {
      const p = await readSessionBack(sessionId, undefined, 1);
      return { sessionId: p.sessionId, offset: p.end };
    },
    unfollow: () => {},
    readBack: (before) => readSessionBack(sessionId, before),
    onAppended: () => Promise.resolve(() => {}),
    onRotated: () => Promise.resolve(() => {}),
  };
}
