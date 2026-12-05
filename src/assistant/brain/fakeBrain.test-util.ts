// A scripted subscription brain for tests (step M3): it plays Claude Code's side
// of the protocol, tool calls over MCP included.

import type { BrainToolCall, McpResult } from "../../ipc/brain";
import { TOOL_PREFIX, type BrainHost, type BrainMessage, type BrainSpawnOptions } from "./subscription";

/** One scripted turn of the brain: it gets what was sent, and plays the process. */
export type Script = (text: string, io: Io) => Promise<void>;
export interface Io {
  say(msg: BrainMessage): void;
  /** A tool call over MCP, as Claude Code makes it: the reply's block, the call,
   *  and the result message its loop adds. */
  tool(id: string, name: string, input: unknown): Promise<McpResult>;
  text(t: string): void;
  done(subtype?: string, extra?: Record<string, unknown>): void;
  exit(code: number, stderr: string): void;
}

let msgId = 0;
export function fakeBrain(scripts: Script[]) {
  const kills: string[] = [];
  /** The listeners the engine holds (F6.3: a disposed engine drops them). */
  const listening = new Set(["event", "exit", "tool"]);
  const on: {
    event?: (id: string, m: BrainMessage) => void;
    exit?: (id: string, code: number | null, stderr: string) => void;
    tool?: (c: BrainToolCall) => void;
  } = {};
  const sent: string[] = [];
  const spawns: { resumed: boolean; tools: string[]; opts?: BrainSpawnOptions }[] = [];
  const interrupts: string[] = [];
  const sessions = new Set<string>();
  const answers = new Map<string, (r: McpResult) => void>();
  /** Every call id an engine answered. */
  const answered: string[] = [];
  let calls = 0;
  const io = (threadId: string): Io => ({
    say: (m) => on.event!(threadId, m),
    async tool(id, name, input) {
      const mid = `msg_${msgId++}`;
      on.event!(threadId, { type: "assistant", message: { id: mid, content: [{ type: "tool_use", id, name: `${TOOL_PREFIX}${name}`, input }] } });
      const r = await new Promise<McpResult>((resolve) => {
        const callId = `bc-${calls++}`;
        answers.set(callId, resolve);
        on.tool!({ callId, threadId, name, input, toolUseId: id });
      });
      on.event!(threadId, {
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: id, content: r.content, ...(r.isError && { is_error: true }) }] },
      });
      return r;
    },
    text(t) {
      on.event!(threadId, { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } });
      on.event!(threadId, { type: "assistant", message: { id: `msg_${msgId++}`, content: [{ type: "text", text: t }] } });
    },
    done: (subtype = "success", extra = {}) => on.event!(threadId, { type: "result", subtype, ...extra }),
    exit: (code, stderr) => on.exit!(threadId, code, stderr),
  });
  const host: BrainHost = {
    async spawn(threadId, tools, _system, opts) {
      const resumed = sessions.has(threadId);
      sessions.add(threadId);
      spawns.push({ resumed, tools: tools.map((t) => t.name), ...(opts && Object.keys(opts).length && { opts }) });
      return { resumed };
    },
    async send(threadId, text) {
      sent.push(text);
      const s = scripts.shift();
      if (!s) throw new Error("no more scripted turns");
      void s(text, io(threadId));
    },
    async interrupt(threadId) {
      interrupts.push(threadId);
    },
    async kill(threadId) {
      kills.push(threadId);
    },
    async answer(callId, result) {
      answered.push(callId);
      answers.get(callId)?.(result);
    },
    onEvent: (cb) => ((on.event = cb), () => void listening.delete("event")),
    onExit: (cb) => ((on.exit = cb), () => void listening.delete("exit")),
    onToolCall: (cb) => ((on.tool = cb), () => void listening.delete("tool")),
  };
  /** A tool call from a brain process, straight to the listener. */
  const toolCall = (c: BrainToolCall) => on.tool!(c);
  return { host, sent, spawns, interrupts, scripts, kills, listening, answered, toolCall };
}
