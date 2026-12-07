// The classroom dashboard (tutors plan T1.4): what a tutor's `dashboard` command says about
// the learner, beside the window's menu. Generic widgets, so Workbench needn't know the
// subject (the plan's "Output shapes"): the **today** card (a directive written days ago is
// shown as stale), **counters** (one with `action: "review"` opens card review), the **unit
// map** (a tile per unit: done, current with its progress, to do), the **lists**, a
// **forecast** of cards due, and the **recent** lessons, each opening in a reader in the
// window (`link.tutorFile`, a Markdown file from inside the project only).
//
// The command's output is the repo's: every section is optional and read leniently, a
// broken part left out rather than the whole refused.

import "../theme/markdown.css";
import { renderMarkdown } from "../panels/Editor/markdown";
import { el } from "../pwa/dom";
import type { Link } from "./net";

export interface TodayCard {
  title: string;
  mode: string | null;
  summary: string | null;
  /** `YYYY-MM-DD`: when the directive was written. */
  date: string | null;
}

export interface Counter {
  label: string;
  value: string;
  /** `review`: a button into card review. */
  action: string | null;
}

export type UnitState = "done" | "current" | "todo";

export interface Unit {
  id: string;
  title: string;
  state: UnitState;
  /** Done of all, for the current unit. */
  progress: [number, number] | null;
}

export interface Recent {
  date: string | null;
  title: string;
  /** A Markdown file in the project, opened in the reader. */
  path: string | null;
}

export interface Dashboard {
  today: TodayCard | null;
  counters: Counter[];
  units: Unit[];
  lists: { title: string; items: string[] }[];
  recent: Recent[];
  forecast: { date: string; due: number }[];
  /** The exercise in hand (cpp-lessons), a folder name for `test`'s `{exercise}`. */
  exercise: string | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A dashboard's JSON as the window shows it; what can't be read is left out. */
export function readDashboard(v: unknown): Dashboard {
  const d = isRecord(v) ? v : {};
  const t = isRecord(d.today) ? d.today : null;
  const today = t && str(t.title) ? { title: str(t.title)!, mode: str(t.mode), summary: str(t.summary), date: typeof t.date === "string" && DAY.test(t.date) ? t.date : null } : null;
  const counters = list(d.counters).flatMap((c): Counter[] => {
    if (!isRecord(c) || !str(c.label) || (typeof c.value !== "number" && typeof c.value !== "string")) return [];
    return [{ label: str(c.label)!, value: String(c.value), action: str(c.action) }];
  });
  const units = list(d.units).flatMap((u): Unit[] => {
    if (!isRecord(u) || (typeof u.id !== "string" && typeof u.id !== "number") || !str(u.title)) return [];
    const state: UnitState = u.state === "done" || u.state === "current" ? u.state : "todo";
    const p = u.progress;
    const progress: [number, number] | null = Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number" && n >= 0) && p[1] > 0 ? [Math.min(p[0], p[1]), p[1]] : null;
    return [{ id: String(u.id), title: str(u.title)!, state, progress }];
  });
  const lists = list(d.lists).flatMap((l) => {
    if (!isRecord(l) || !str(l.title)) return [];
    const items = list(l.items).filter((i): i is string => typeof i === "string" && !!i.trim());
    return items.length ? [{ title: str(l.title)!, items }] : [];
  });
  const recent = list(d.recent).flatMap((r): Recent[] => {
    if (!isRecord(r) || !str(r.title)) return [];
    const path = str(r.path);
    return [{ date: str(r.date), title: str(r.title)!, path: path && path.endsWith(".md") ? path : null }];
  });
  const forecast = list(d.forecast).flatMap((f) => (isRecord(f) && typeof f.date === "string" && DAY.test(f.date) && typeof f.due === "number" ? [{ date: f.date, due: f.due }] : []));
  return { today, counters, units, lists, recent, forecast, exercise: str(d.exercise) };
}

/** Whole days from `date` (`YYYY-MM-DD`, local) to `now`; null without a date. */
export function daysSince(date: string | null, now = new Date()): number | null {
  if (!date) return null;
  const [y, m, d] = date.split("-").map(Number);
  const then = new Date(y, m - 1, d).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((today - then) / 86_400_000);
}

/** A directive this many days old is shown as stale (the lesson prompt's rule, S1.2). */
export const STALE_DAYS = 3;

/** The line under the today card's title: its mode and when it was written. */
export function todayLine(t: TodayCard, now = new Date()): { text: string; stale: boolean } {
  const days = daysSince(t.date, now);
  const when = days === null ? null : days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
  const stale = days !== null && days > STALE_DAYS;
  const parts = [t.mode, when && (stale ? `written ${t.date}, ${when}` : `written ${when}`)].filter(Boolean);
  return { text: parts.join(" · "), stale };
}

/** A unit's tile's label: its id without leading zeros, at most three characters. */
export const unitLabel = (id: string): string => id.replace(/^0+(?=\d)/, "").slice(0, 3);

/** The current unit's line under the map. */
export function currentLine(units: Unit[]): string | null {
  const u = units.find((x) => x.state === "current");
  if (!u) return null;
  return u.progress ? `${u.id} · ${u.title} — ${u.progress[0]} of ${u.progress[1]}` : `${u.id} · ${u.title}`;
}

export interface DashboardHandlers {
  /** A counter's `review` action. */
  review(): void;
  /** Opens a recent lesson in the reader. */
  read(r: Recent): void;
}

export interface DashboardView {
  root: HTMLElement;
  /** Asking the tutor's `dashboard`. */
  loading(): void;
  show(d: Dashboard): void;
  failed(why: string): void;
  /** Whether a counter's review button may be pressed. */
  canReview(ok: boolean): void;
}

export function createDashboardView(h: DashboardHandlers): DashboardView {
  const root = el("section", "board");
  let reviewOk = true;
  let last: Dashboard | null = null;

  function todayCard(t: TodayCard): HTMLElement {
    const card = el("div", "today");
    const line = todayLine(t);
    card.append(el("h3", "", t.title));
    if (line.text) card.append(el("p", line.stale ? "when stale" : "when", line.text));
    if (t.summary) card.append(el("p", "summary", t.summary));
    return card;
  }

  function counterRow(cs: Counter[]): HTMLElement {
    const row = el("div", "counters");
    for (const c of cs) {
      const review = c.action === "review";
      const chip = el(review ? "button" : "div", review ? "counter action" : "counter");
      chip.append(el("b", "", c.value), el("span", "", c.label));
      if (chip instanceof HTMLButtonElement) {
        chip.type = "button";
        chip.disabled = !reviewOk;
        chip.title = "review them now";
        chip.onclick = () => h.review();
      }
      row.append(chip);
    }
    return row;
  }

  function unitMap(us: Unit[]): HTMLElement {
    const box = el("div", "units");
    const row = el("div", "tiles");
    for (const u of us) {
      const tile = el("span", `tile ${u.state}`, unitLabel(u.id));
      tile.title = `${u.id} · ${u.title}${u.progress ? ` (${u.progress[0]}/${u.progress[1]})` : ""}`;
      if (u.progress) tile.style.setProperty("--done", `${(100 * u.progress[0]) / u.progress[1]}%`);
      row.append(tile);
    }
    box.append(row);
    const now = currentLine(us);
    if (now) box.append(el("p", "now", now));
    return box;
  }

  function forecastBars(fs: { date: string; due: number }[]): HTMLElement {
    const box = el("div", "forecast");
    const max = Math.max(1, ...fs.map((f) => f.due));
    const bars = el("div", "bars");
    for (const f of fs) {
      const bar = el("span", "bar");
      bar.style.height = `${Math.max(2, (100 * f.due) / max)}%`;
      bar.title = `${f.date}: ${f.due} due`;
      bars.append(bar);
    }
    box.append(el("h4", "", `Cards due, next ${fs.length} days`), bars);
    return box;
  }

  function paint(d: Dashboard): void {
    const parts: HTMLElement[] = [];
    if (d.today) parts.push(todayCard(d.today));
    if (d.counters.length) parts.push(counterRow(d.counters));
    if (d.units.length) parts.push(unitMap(d.units));
    for (const l of d.lists) {
      const box = el("div", "list");
      const ul = el("ul");
      ul.append(...l.items.map((i) => el("li", "", i)));
      box.append(el("h4", "", l.title), ul);
      parts.push(box);
    }
    if (d.forecast.some((f) => f.due > 0)) parts.push(forecastBars(d.forecast));
    if (d.recent.length) {
      const box = el("div", "recent");
      box.append(el("h4", "", "Recent lessons"));
      for (const r of d.recent) {
        const text = [r.date, r.title].filter(Boolean).join(" · ");
        if (!r.path) {
          box.append(el("p", "", text));
          continue;
        }
        const b = el("button", "lesson", text);
        b.type = "button";
        b.title = r.path;
        b.onclick = () => h.read(r);
        box.append(b);
      }
      parts.push(box);
    }
    if (!parts.length) parts.push(el("p", "muted", "The dashboard has nothing to show yet."));
    root.replaceChildren(...parts);
  }

  return {
    root,
    loading() {
      if (!last) root.replaceChildren(el("p", "muted", "Reading your progress…"));
    },
    show(d) {
      last = d;
      paint(d);
    },
    failed(why) {
      // What was shown stays; the error goes under it.
      const p = el("p", "muted error", `The dashboard couldn't be read: ${why}.`);
      if (last) paint(last);
      root.append(p);
      if (!last) root.replaceChildren(p);
    },
    canReview(ok) {
      reviewOk = ok;
      for (const b of root.querySelectorAll<HTMLButtonElement>(".counter.action")) b.disabled = !ok;
    },
  };
}

export interface Reader {
  root: HTMLElement;
  /** Reads `path` from tutor `tutor`'s project and shows it. */
  open(tutor: string, title: string, path: string): Promise<void>;
}

/** The reader a recent lesson (or an exercise's README) opens in: Markdown, rendered as
 *  the notes' preview renders it. */
export function createReader(link: Pick<Link, "tutorFile">): Reader {
  const head = el("h3", "");
  const body = el("div", "wb-md preview");
  const root = el("section", "reader");
  root.append(head, body);
  let asked = 0;
  return {
    root,
    async open(tutor, title, path) {
      const n = ++asked;
      head.textContent = title;
      body.replaceChildren(el("p", "muted", "Opening…"));
      const a = await link.tutorFile({ tutor, path });
      if (n !== asked) return;
      if (a?.status === "ok") body.innerHTML = renderMarkdown(a.text);
      else body.replaceChildren(el("p", "muted error", !a ? "Workbench can't be reached." : a.status === "none" ? `There's no ${path} any more.` : a.message));
      root.scrollTop = 0;
    },
  };
}
