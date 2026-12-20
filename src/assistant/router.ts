// The router (efficiency plan S1): where each `structured` call runs, by its
// purpose's setting (`routes.ts`).
//
// On the subscription, a call is one message to a warm headless Claude Code
// (`oneshot.rs`): its instructions and input together, and for structured output
// the JSON schema it must meet. The reply goes through the same zod schema as the
// API's, with one retry on a reply that doesn't parse or fit. Past the pause line
// of the 5-hour or weekly window (`limits.ts`), a call waits, looking again every
// minute, until the window has room or its setting lets it go to the API. A
// refusal at the cap from the proxy moves an `auto` call to the subscription at
// once, whatever the ledger said a moment ago.

import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { pastPauseLine } from "../autonomous/limits";
import type { RateLimits } from "../ipc/usageLimits";
import { capMessage, type StructuredRequest } from "./client";
import { entryOf, pickRoute, type RouteSetting } from "./routes";

/** A call waiting at the pause line looks again this often. */
export const WAIT_STEP_MS = 60_000;
/** A schema-breaking reply's reason, as the retry quotes it. */
const WHY_CHARS = 400;

export type OneShotContent = string | Anthropic.Messages.ContentBlockParam[];

export interface SubscriptionAnswer {
  text: string;
  model: string;
  usage: Anthropic.Messages.Usage;
}

export interface RouterDeps {
  /** An entry's setting (`routes.ts`). */
  setting(id: string): RouteSetting;
  /** Duck's monthly API budget is spent. */
  monthCapped(): Promise<boolean>;
  limits(): Promise<RateLimits | null>;
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  api<S extends z.ZodType>(r: StructuredRequest<S>): Promise<z.infer<S>>;
  subscription(model: string, content: OneShotContent, purpose: string): Promise<SubscriptionAnswer>;
}

const schemaNote = (schema: z.ZodType) =>
  `Reply with only one JSON value that matches this JSON Schema: no words before or after it, and no code fence.\n<schema>\n${JSON.stringify(z.toJSONSchema(schema))}\n</schema>`;

/** A call as one message: its instructions, its input, and the schema to meet. */
export function oneShotContent(r: Pick<StructuredRequest<z.ZodType>, "system" | "input" | "schema">): OneShotContent {
  const head = `<instructions>\n${r.system}\n</instructions>`;
  const tail = r.schema ? schemaNote(r.schema) : null;
  if (typeof r.input === "string") return [head, `<input>\n${r.input}\n</input>`, ...(tail ? [tail] : [])].join("\n\n");
  return [{ type: "text", text: `${head}\n\nThe input follows.` }, ...r.input, ...(tail ? [{ type: "text" as const, text: tail }] : [])];
}

/** `content` again, saying why the last reply didn't do. */
function retried(content: OneShotContent, why: string): OneShotContent {
  const note = `Your last reply didn't fit the schema (${why.slice(0, WHY_CHARS)}). Reply again with only the JSON.`;
  return typeof content === "string" ? `${content}\n\n${note}` : [...content, { type: "text", text: note }];
}

/** The JSON in a reply: the whole of it, a fenced block, or the outermost braces. */
export function replyJson(text: string): unknown {
  const t = text.trim();
  const body = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t)?.[1] ?? t;
  try {
    return JSON.parse(body);
  } catch {
    const from = body.search(/[[{]/);
    const to = Math.max(body.lastIndexOf("}"), body.lastIndexOf("]"));
    if (from >= 0 && to > from) return JSON.parse(body.slice(from, to + 1));
    throw new SyntaxError("the reply isn't JSON");
  }
}

/** `p`, or a rejection as soon as `signal` aborts (the call itself runs on). */
function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const off = () => reject(signal.reason);
    signal.addEventListener("abort", off, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", off));
  });
}

/** A timer that an abort ends early, with the abort's reason. */
export function sleepFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const done = () => {
      signal?.removeEventListener("abort", stop);
      resolve();
    };
    const t = setTimeout(done, ms);
    const stop = () => {
      clearTimeout(t);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", stop, { once: true });
  });
}

export function createRouter(d: RouterDeps) {
  async function onSubscription<S extends z.ZodType>(r: StructuredRequest<S>): Promise<z.infer<S>> {
    const ask = async (content: OneShotContent) => {
      const a = await abortable(d.subscription(r.model, content, r.purpose), r.signal);
      r.onUsage?.(a.model, a.usage, "subscription");
      return a.text;
    };
    const content = oneShotContent(r);
    const text = await ask(content);
    if (!r.schema) return text.trim() as z.infer<S>;
    try {
      return r.schema.parse(replyJson(text)) as z.infer<S>;
    } catch (e) {
      const again = await ask(retried(content, e instanceof Error ? e.message : String(e)));
      return r.schema.parse(replyJson(again)) as z.infer<S>;
    }
  }

  async function call<S extends z.ZodType>(r: StructuredRequest<S>): Promise<z.infer<S>> {
    const entry = entryOf(r.purpose);
    if (entry?.route.kind !== "setting") return d.api(r);
    const setting = d.setting(entry.id);
    let capped = false;
    for (;;) {
      r.signal?.throwIfAborted();
      const c = pickRoute({
        setting,
        monthCapped: capped || (await d.monthCapped()),
        full: pastPauseLine(await d.limits(), d.now(), false),
        haiku: r.model.startsWith("claude-haiku"),
      });
      if (c.wait) {
        await d.sleep(Math.min(Math.max(c.wait.until - d.now(), 1_000), WAIT_STEP_MS), r.signal);
        continue;
      }
      if (c.backend === "subscription") return onSubscription(r);
      try {
        return await d.api(r);
      } catch (e) {
        if (setting !== "auto" || capped || !capMessage(e)) throw e;
        capped = true;
      }
    }
  }

  return { call };
}
