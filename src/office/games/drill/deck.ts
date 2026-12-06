// A drill deck (tutors plan T3.2): the data a tutor's repo hands the office's drill games,
// one JSON file per deck, so a lesson can make a new game by writing a deck rather than a
// program. Two games read it: **Sort** (items fall; send each to the right bin) and
// **Type** (a prompt; type the answer against the clock).
//
//   {
//     "title": "El / la",                 the game's name, on its title card
//     "type": "sort" | "type",            which game plays it
//     "about": "Send each noun …",        optional: a line under the title
//     "bins": [                           Sort only, 2 to 4, left to right:
//       { "id": "el", "label": "EL", "key": "e" }   `key` (one letter or digit) sends an
//     ],                                            item there; the bin's place 1–4 always does
//     "items": [                          at least 1
//       { "prompt": "mapa",               what falls (Sort) or is asked (Type)
//         "answer": "el",                 Sort: a bin's id. Type: the answer, or a list of
//                                         answers that all count
//         "trap": true,                   optional: one that fools you; it scores triple
//         "why": "TRAP: -a but …" }       optional: shown when it's missed — the deck teaches
//     ],
//     "wave": 6,                          optional: items to a wave (default 6)
//     "waves": 4,                         optional: waves to a game (default 4; fewer if the
//                                         deck runs out)
//     "lives": 3                          optional: misses before it's over (default 3)
//   }
//
// Keys a deck doesn't know are ignored, so a newer deck still plays on an older Workbench.

import { z } from "zod";

const text = z.string().trim().min(1);

const BinSchema = z.object({
  id: text,
  label: text.max(16),
  key: z
    .string()
    .regex(/^[a-z0-9]$/i, "a bin's key is one letter or digit")
    .transform((k) => k.toLowerCase())
    .optional(),
});

const ItemSchema = z.object({
  prompt: text.max(60),
  answer: z.union([text, z.array(text).min(1)]),
  trap: z.boolean().optional(),
  why: z.string().trim().max(240).optional(),
});

export const DeckSchema = z
  .object({
    title: text.max(40),
    type: z.enum(["sort", "type"]),
    about: z.string().trim().max(160).optional(),
    bins: z.array(BinSchema).min(2).max(4).optional(),
    items: z.array(ItemSchema).min(1),
    wave: z.number().int().min(1).max(50).optional(),
    waves: z.number().int().min(1).max(20).optional(),
    lives: z.number().int().min(1).max(9).optional(),
  })
  .superRefine((deck, ctx) => {
    if (deck.type !== "sort") return;
    if (!deck.bins) {
      ctx.addIssue({ code: "custom", path: ["bins"], message: "a sort deck needs 2 to 4 bins" });
      return;
    }
    const ids = new Set<string>();
    const keys = new Set<string>();
    deck.bins.forEach((b, n) => {
      if (ids.has(b.id)) ctx.addIssue({ code: "custom", path: ["bins", n, "id"], message: `bin "${b.id}" twice` });
      ids.add(b.id);
      if (b.key && keys.has(b.key)) ctx.addIssue({ code: "custom", path: ["bins", n, "key"], message: `key "${b.key}" twice` });
      if (b.key) keys.add(b.key);
    });
    deck.items.forEach((item, n) => {
      if (typeof item.answer !== "string" || !ids.has(item.answer))
        ctx.addIssue({ code: "custom", path: ["items", n, "answer"], message: `"${item.prompt}": its answer is none of the bins` });
    });
  });

export type Deck = z.infer<typeof DeckSchema>;
export type DeckItem = Deck["items"][number];
export type DeckBin = NonNullable<Deck["bins"]>[number];

export const DEFAULT_WAVE = 6;
export const DEFAULT_WAVES = 4;
export const DEFAULT_LIVES = 3;

/** A deck from its JSON, or what's wrong with it, the first few problems by where. */
export function parseDeck(json: unknown): { ok: true; deck: Deck } | { ok: false; error: string } {
  const r = DeckSchema.safeParse(json);
  if (r.success) return { ok: true, deck: r.data };
  const error = r.error.issues
    .slice(0, 3)
    .map((i) => `${i.path.join(".") || "deck"}: ${i.message}`)
    .join("; ");
  return { ok: false, error };
}

/** The items a game plays: shuffled, cut into waves of the deck's size, as many as it
 *  asks for or the deck holds. */
export function dealWaves(deck: Deck, random: () => number = Math.random): DeckItem[][] {
  const pool = [...deck.items];
  for (let n = pool.length - 1; n > 0; n--) {
    const m = Math.floor(random() * (n + 1));
    [pool[n], pool[m]] = [pool[m], pool[n]];
  }
  const size = deck.wave ?? DEFAULT_WAVE;
  const waves: DeckItem[][] = [];
  for (let n = 0; n < (deck.waves ?? DEFAULT_WAVES) && n * size < pool.length; n++) waves.push(pool.slice(n * size, (n + 1) * size));
  return waves;
}
