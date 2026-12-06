// The drill games (tutors plan T3.2): a deck's JSON in, a game for the overlay out. A
// tutor's window calls `drillGame` with the deck it read from the tutor's repo and the
// id its manifest gives it (the bests are kept by that id), and shows the game with the
// overlay's `show`. Sort is in; Type comes with T1.5's lenient compare.

import type { GameDef } from "../game";
import { pageBests, type DrillBests } from "./best";
import { parseDeck } from "./deck";
import { sortGame } from "./sort";
import spanishGender from "./decks/spanish-gender.json";

/** The game a deck plays, or why it can't. */
export function drillGame(id: string, json: unknown, bests: DrillBests = pageBests): { ok: true; game: GameDef } | { ok: false; error: string } {
  const parsed = parseDeck(json);
  if (!parsed.ok) return parsed;
  const { deck } = parsed;
  if (deck.type === "sort") return { ok: true, game: sortGame(id, deck, bests) };
  return { ok: false, error: `"${deck.title}": type games aren't in yet` };
}

/** Decks kept with the office, to try the games without a tutor: `?drill=<id>` on the
 *  office page opens one. */
export const TEST_DECKS: Readonly<Record<string, unknown>> = {
  "spanish-gender": spanishGender,
};
