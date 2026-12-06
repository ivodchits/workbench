// The drill games' best scores (tutors plan T3.2), one per deck, kept in the page's own
// storage like the TV console's (games/console/console.ts).

export interface DrillBests {
  get(deck: string): number;
  /** Keeps `score` for `deck` if it beats the best; true when it did. */
  offer(deck: string, score: number): boolean;
}

const STORE_KEY = "office.drill.best";

/** Bests kept in a record, saved through `save` whenever one is beaten. */
export function drillBests(load: () => Record<string, number>, save: (best: Record<string, number>) => void): DrillBests {
  let best: Record<string, number> | null = null;
  const all = () => (best ??= load());
  return {
    get: (deck) => all()[deck] ?? 0,
    offer(deck, score) {
      if (score <= (all()[deck] ?? 0)) return false;
      all()[deck] = score;
      save({ ...all() });
      return true;
    },
  };
}

/** The page's own storage; nothing kept where it can't be had (a private window). */
export const pageBests: DrillBests = drillBests(
  () => {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}");
      if (!v || typeof v !== "object") return {};
      return Object.fromEntries(Object.entries(v).filter(([, n]) => typeof n === "number" && Number.isFinite(n))) as Record<string, number>;
    } catch {
      return {};
    }
  },
  (best) => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(best));
    } catch {
      // Not kept.
    }
  },
);
