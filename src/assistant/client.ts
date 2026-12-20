// The SDK client (step A2), pointed at the loopback proxy (step A1). The webview never
// holds the API key: `apiKey` is this launch's proxy token, which the proxy swaps for
// the real key. `dangerouslyAllowBrowser` only silences the SDK's browser warning;
// nothing secret is in the page.
//
// Every call says what it is for in `x-wb-purpose`, which the proxy records in the
// ledger and strips before forwarding. The main thread sends `thread`: at the budget
// cap that is what the proxy refuses while Haiku primitives keep running.
//
// `structured` (and `oneShot` over it) goes through the router the app installs
// (`setStructuredRoute`, efficiency plan S1, `router.ts`), which may answer on the
// subscription instead; `apiStructured` is the API call itself.

import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { getProxyInfo } from "../ipc/assistant";
import { PRIMITIVES, PRIMITIVE_MODEL, type PrimitiveName } from "./prompt";

export const THREAD_PURPOSE = "thread";
/** The proxy's error type for a call refused at the budget cap. */
export const CAP_ERROR = "budget_exceeded";

let client: Promise<Anthropic> | null = null;

/** The app's client, built on first use. */
export function getClient(): Promise<Anthropic> {
  client ??= getProxyInfo()
    .then(
      ({ baseUrl, token }) =>
        new Anthropic({
          baseURL: baseUrl,
          apiKey: token,
          dangerouslyAllowBrowser: true,
        }),
    )
    .catch((e: unknown) => {
      client = null; // try again next time (e.g. the hook server came up late)
      throw e;
    });
  return client;
}

export function purpose(p: string): { headers: Record<string, string> } {
  return { headers: { "x-wb-purpose": p } };
}

/** The proxy's budget refusal, if `err` is one. */
export function capMessage(err: unknown): string | null {
  if (!(err instanceof Anthropic.APIError) || err.status !== 402) return null;
  const body = err.error as { error?: { type?: string; message?: string } };
  if (body?.error?.type !== CAP_ERROR) return null;
  return body.error.message ?? "Duck's monthly API budget is used up.";
}

/** A reply that came but can't be used: refused, or cut off before its JSON ended. */
export class UnusableReply extends Error {}

/** `err` is a reply that can't be used: refused, cut off, not JSON, or not
 *  fitting its schema. A failed call (the network, the budget) is not. */
export function unusable(err: unknown): boolean {
  return err instanceof UnusableReply || err instanceof z.ZodError || err instanceof SyntaxError;
}

/** A short, human message for any error from a call. */
export function errorMessage(err: unknown): string {
  if (err instanceof Anthropic.APIError) {
    const body = err.error as { error?: { message?: string } } | undefined;
    return body?.error?.message ?? err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

/** Keywords structured outputs refuse with a 400 (numeric bounds, string
 *  lengths, item counts past 0 or 1). zod 4 gives every `.int()` safe-integer
 *  bounds, so an `int()` anywhere in a schema failed the whole call. They're
 *  dropped from what's sent; zod still checks the reply against all of them. */
const UNSUPPORTED = new Set(["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "maxItems"]);

function strip(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strip);
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (UNSUPPORTED.has(k)) continue;
    if (k === "minItems" && typeof v === "number" && v > 1) continue;
    // Under `properties`, keys are field names, not keywords.
    out[k] = k === "properties" && v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([f, x]) => [f, strip(x)])) : strip(v);
  }
  return out;
}

/** A zod schema as a structured-output format the API takes. */
export function outputSchema(schema: z.ZodType): Record<string, unknown> {
  return strip(z.toJSONSchema(schema)) as Record<string, unknown>;
}

/** One call with structured output (or plain text without `schema`). */
export interface StructuredRequest<S extends z.ZodType> {
  model: string;
  system: string;
  /** Text, or content blocks when there's an image. */
  input: string | Anthropic.Messages.ContentBlockParam[];
  maxTokens: number;
  think: boolean;
  /** The API's effort; `low` when absent. */
  effort?: "low" | "medium";
  /** Mark the system prompt for caching: the same for many calls in a row. */
  cacheSystem?: boolean;
  /** The call's `x-wb-purpose`. */
  purpose: string;
  schema?: S;
  signal?: AbortSignal;
  /** Told the call's model and usage when it returns (AM7.1), and where it ran:
   *  usage on the subscription is no API spend. */
  onUsage?: (model: string, usage: Anthropic.Messages.Usage, backend: "api" | "subscription") => void;
}

/** The setting that turns up-front thinking off for `model`. Claude Sonnet 5.5
 *  refuses `disabled` (a 400) and wants `between_tools`; Haiku takes `disabled`. */
export function noThinking(model: string): "disabled" | "between_tools" {
  return model.startsWith("claude-sonnet-5-5") ? "between_tools" : "disabled";
}

export async function apiStructured<S extends z.ZodType = z.ZodString>(
  r: StructuredRequest<S>,
): Promise<z.infer<S>> {
  const c = await getClient();
  const format = r.schema && {
    type: "json_schema" as const,
    schema: outputSchema(r.schema),
  };
  const msg = await c.messages.create(
    {
      model: r.model,
      max_tokens: r.maxTokens,
      system: r.cacheSystem ? [{ type: "text", text: r.system, cache_control: { type: "ephemeral" } }] : r.system,
      thinking: { type: r.think ? "adaptive" : noThinking(r.model) },
      output_config: { effort: r.effort ?? "low", ...(format && { format }) },
      messages: [{ role: "user", content: r.input }],
    },
    { ...purpose(r.purpose), signal: r.signal },
  );
  r.onUsage?.(msg.model, msg.usage, "api");
  if (msg.stop_reason === "refusal") throw new UnusableReply(`${r.purpose}: refused`);
  // Cut-off JSON won't parse; cut-off text (a title) is still usable.
  if (msg.stop_reason === "max_tokens" && r.schema) throw new UnusableReply(`${r.purpose}: the reply was cut off`);
  const text = msg.content
    .flatMap((b) => (b.type === "text" ? [b.text] : []))
    .join("")
    .trim();
  return (r.schema ? r.schema.parse(JSON.parse(text)) : text) as z.infer<S>;
}

/** Where `structured` sends a call: the router, once the app installs it. */
type StructuredRoute = <S extends z.ZodType>(r: StructuredRequest<S>) => Promise<z.infer<S>>;
let route: StructuredRoute | null = null;

/** Install (or, with null, remove) the router `structured` goes through. */
export function setStructuredRoute(r: StructuredRoute | null): void {
  route = r;
}

/** One call with structured output, on the API or the subscription as the
 *  router decides; on the API until one is installed. */
export function structured<S extends z.ZodType = z.ZodString>(r: StructuredRequest<S>): Promise<z.infer<S>> {
  return route ? route(r) : apiStructured(r);
}

/**
 * One Haiku call with a frozen prompt (`PRIMITIVES[name]`), for background jobs
 * that need no judgment: titles, summaries, rewrites. With `schema`, the reply is
 * constrained to it (structured output) and parsed; without, it's the reply text.
 */
export function oneShot<S extends z.ZodType = z.ZodString>(
  name: PrimitiveName,
  input: string,
  opts: { schema?: S; signal?: AbortSignal } = {},
): Promise<z.infer<S>> {
  const p = PRIMITIVES[name];
  return structured({
    model: PRIMITIVE_MODEL,
    system: p.system,
    input,
    maxTokens: p.maxTokens,
    think: p.think,
    purpose: name,
    schema: opts.schema,
    signal: opts.signal,
  });
}
