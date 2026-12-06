// Tutors (tutors plan T1.1): a study repo describes its teacher in `.workbench/tutor.json`,
// and a registered local project with a valid manifest has a tutor. This is the
// manifest's schema (`documentation/tutors-plan.md`, "The manifest") and what the
// office's snapshot carries of each tutor (`RemoteSnapshot.tutors`).
//
// The office page imports the types only: zod stays out of its bundle.

import { z } from "zod";

/** Where a tutor's manifest lives, from the project's root. */
export const TUTOR_MANIFEST = ".workbench/tutor.json";

/** The extra that gives a tutor the word of the day (Fernando's). */
export const WORD_OF_DAY = "word-of-day";

const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const text = (max: number) => z.string().trim().min(1).max(max);

const SessionSchema = z.object({
  id: z.string().regex(ID, "a session's id is lowercase letters, digits and dashes"),
  label: text(40),
  hint: z.string().max(120).optional(),
  /** The first prompt; null opens a session with none. */
  prompt: z.string().min(1).max(4000).nullable(),
  default: z.boolean().optional(),
});

/** A deck's path in the repo: relative, forward slashes, a `.json` file, never out of
 *  the repo (no `..`). Workbench's core checks it again before reading it. */
const DeckPath = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*\.json$/, "a deck is a relative path to a .json file, with / between folders")
  .refine((p) => !p.split("/").some((part) => part === ".." || part === "."), "a deck's path stays in the repo (no . or ..)");

/** A drill game on the office's overlay (T3.2): Sort or Type, from a deck in the repo. */
const GameSchema = z.object({
  id: z.string().regex(ID, "a game's id is lowercase letters, digits and dashes"),
  title: text(40),
  type: z.enum(["sort", "type"]),
  deck: DeckPath,
});

/** One command's argv, run in the repo root with no shell (T1.3). */
const ArgvSchema = z.array(z.string().min(1).max(400)).min(1).max(32);

export const TutorManifestSchema = z.object({
  schema: z.literal(1),
  /** Unique among tutors; keys the office's state. */
  id: z.string().regex(ID, "the id is lowercase letters, digits and dashes"),
  name: text(40),
  /** The hover line and the window's subtitle. */
  role: text(60),
  /** A built-in sprite; an unknown one is drawn as the generic tutor (T1.2). */
  sprite: text(32),
  /** A named tutor spot on the map; taken or unknown → the next free one (T1.2). */
  spot: text(32),
  /** The window's menu, in order. */
  sessions: z
    .array(SessionSchema)
    .min(1)
    .max(8)
    .refine((ss) => new Set(ss.map((s) => s.id)).size === ss.length, "two sessions share an id")
    .refine((ss) => ss.filter((s) => s.default).length <= 1, "more than one session is the default"),
  /** By id (`dashboard`, `due`, `grade`, `test`): what the office may ask the repo to run. */
  commands: z.record(z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, "a command's id is lowercase letters, digits and dashes"), ArgvSchema).default({}),
  /** Tutor-specific features Workbench knows by name (`word-of-day`). */
  extras: z.array(z.string().min(1).max(32)).max(16).default([]),
  /** Drill games, in the window's order (T3.2). */
  games: z
    .array(GameSchema)
    .max(16)
    .refine((gs) => new Set(gs.map((g) => g.id)).size === gs.length, "two games share an id")
    .default([]),
});

export type TutorManifest = z.infer<typeof TutorManifestSchema>;
export type TutorSession = TutorManifest["sessions"][number];
export type TutorGame = TutorManifest["games"][number];

/** A tutor, as the office sees it: the manifest and the project it came from. */
export interface RemoteTutor {
  projectId: string;
  projectName: string;
  manifest: TutorManifest;
}

/** A project whose manifest was there but couldn't be used, and why. */
export interface TutorProblem {
  projectId: string;
  projectName: string;
  reason: string;
}

/** Every tutor found, in the registry's order, and the manifests turned away. */
export interface RemoteTutors {
  found: RemoteTutor[];
  problems: TutorProblem[];
}

/** A manifest's text checked: the manifest, or why it can't be used. */
export function parseTutorManifest(raw: string): { ok: true; manifest: TutorManifest } | { ok: false; reason: string } {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    return { ok: false, reason: `not JSON (${e instanceof Error ? e.message : String(e)})` };
  }
  const parsed = TutorManifestSchema.safeParse(json);
  if (parsed.success) return { ok: true, manifest: parsed.data };
  const first = parsed.error.issues[0];
  const where = first?.path.length ? `${first.path.join(".")}: ` : "";
  return { ok: false, reason: `${where}${first?.message ?? "not a tutor manifest"}` };
}
