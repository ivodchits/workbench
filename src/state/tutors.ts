// The tutors (tutors plan T1.1): each registered local project's `.workbench/tutor.json`,
// read on start and again whenever the registry's local projects change. A project
// with no manifest has no tutor; one whose manifest can't be used is kept with the
// reason (logged, and shown in the office's stats). Two tutors with one id: the first
// registered wins.

import { useSyncExternalStore } from "react";
import type { Project } from "../ipc/registry";
import { readFile } from "../ipc/fs";
import { parseTutorManifest, TUTOR_MANIFEST, type RemoteTutor, type RemoteTutors, type TutorProblem } from "../remote/tutor";
import { getRegistry, onRegistry } from "./registry";

/** What reading one project's manifest gave: its text, none there, or a read error. */
export type ManifestRead = { text: string } | { missing: true } | { error: string };

const EMPTY: RemoteTutors = { found: [], problems: [] };

/** The tutors from the manifests read, in the projects' order. */
export function tutorsFrom(projects: readonly Pick<Project, "id" | "name">[], reads: ReadonlyMap<string, ManifestRead>): RemoteTutors {
  const found: RemoteTutor[] = [];
  const problems: TutorProblem[] = [];
  const byId = new Map<string, RemoteTutor>();
  for (const p of projects) {
    const read = reads.get(p.id);
    if (!read || "missing" in read) continue;
    const problem = (reason: string) => problems.push({ projectId: p.id, projectName: p.name, reason });
    if ("error" in read) {
      problem(read.error);
      continue;
    }
    const parsed = parseTutorManifest(read.text);
    if (!parsed.ok) {
      problem(parsed.reason);
      continue;
    }
    const first = byId.get(parsed.manifest.id);
    if (first) {
      problem(`the tutor id "${parsed.manifest.id}" is ${first.projectName}'s already`);
      continue;
    }
    const tutor = { projectId: p.id, projectName: p.name, manifest: parsed.manifest };
    byId.set(parsed.manifest.id, tutor);
    found.push(tutor);
  }
  return { found, problems };
}

/** The registered local projects, as a key: a change elsewhere in the registry
 *  doesn't read the manifests again. */
const localKey = (projects: readonly Project[]) =>
  JSON.stringify(projects.filter((p) => p.remoteSshDest == null).map((p) => [p.id, p.name, p.rootPath]));

async function readManifest(rootPath: string): Promise<ManifestRead> {
  try {
    return { text: await readFile(`${rootPath.replace(/[\\/]+$/, "")}/${TUTOR_MANIFEST}`) };
  } catch (e) {
    const message = String(e);
    // `read_file` says "cannot open" when there's nothing at the path.
    return message.startsWith("cannot open") ? { missing: true } : { error: message };
  }
}

let tutors: RemoteTutors = EMPTY;
let reading: Promise<RemoteTutors> = Promise.resolve(EMPTY);
let readKey: string | null = null;
const listeners = new Set<() => void>();

function readAll(): void {
  const projects = getRegistry().projects.filter((p) => p.remoteSshDest == null);
  const key = localKey(projects);
  if (key === readKey) return;
  readKey = key;
  const read = Promise.all(projects.map(async (p) => [p.id, await readManifest(p.rootPath)] as const)).then((reads) => tutorsFrom(projects, new Map(reads)));
  reading = read;
  void read.then((next) => {
    if (reading !== read) return;
    for (const p of next.problems) console.warn(`tutors: ${p.projectName}'s ${TUTOR_MANIFEST} isn't used: ${p.reason}`);
    tutors = next;
    for (const l of listeners) l();
  });
}

/** Keep the tutors up to date with the registry until the returned function is called. */
export function startTutors(): () => void {
  readAll();
  const off = onRegistry(readAll);
  return () => {
    off();
    readKey = null;
  };
}

/** The tutors as they'll be once the read in progress, if any, is done. */
export function currentTutors(): Promise<RemoteTutors> {
  return reading;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useTutors(): RemoteTutors {
  return useSyncExternalStore(subscribe, () => tutors);
}
