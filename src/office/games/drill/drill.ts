// The drill games (tutors plan T3.2): a deck's JSON in, a game for the overlay out. A
// tutor's window calls `drillGame` with the deck it fetched from the tutor's repo (by the
// game's id in the manifest's `games`) and a key for the bests, and shows the game with
// the overlay's `show`. A sort deck plays as Sort (`sort.ts`), a type deck as Type
// (`type.ts`).

import type { GameDef } from "../game";
import { pageBests, type DrillBests } from "./best";
import { parseDeck } from "./deck";
import { sortGame } from "./sort";
import { typeGame } from "./type";
import spanishGender from "./decks/spanish-gender.json";
import spanishPresent from "./decks/spanish-present.json";

/** The game a deck plays, or why it can't. */
export function drillGame(id: string, json: unknown, bests: DrillBests = pageBests): { ok: true; game: GameDef } | { ok: false; error: string } {
  const parsed = parseDeck(json);
  if (!parsed.ok) return parsed;
  const { deck } = parsed;
  return { ok: true, game: deck.type === "sort" ? sortGame(id, deck, bests) : typeGame(id, deck, bests) };
}

/** Decks kept with the office, to try the games without a tutor: `?drill=<id>` on the
 *  office page opens one. */
export const TEST_DECKS: Readonly<Record<string, unknown>> = {
  "spanish-gender": spanishGender,
  "spanish-present": spanishPresent,
};
