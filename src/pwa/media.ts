// The phone's media strip (improvement plan S3): files a session showed with
// `show_media`, from the machine the page shows (`/api/media`, relayed like the
// other session routes). A media element can't send the device token, so a file is
// fetched with it and shown from a blob URL. Nothing big comes just to be seen in
// the strip: a picture shows its thumbnail (`/api/media/<id>/thumb`) and the whole
// file comes when the viewer opens it; a sound or video up to `AV_PREVIEW_MAX` comes
// at once, a bigger one only when asked ("fetch anyway"); any of them can be opened
// on the machine that has it. A machine without the thumbnail route gets the old
// way: the whole picture, up to 20 MB.

import { fetchable, kindWord, sizeWords, type MediaRef, type ViewerActions } from "../transcript/media";
import type { MediaSource } from "../transcript/render";
import { heldActions, peerRef, type PeerMedia } from "../transcript/peerMedia";
import { machines, routed, shownMachine } from "./machine";
import { action, authHeader } from "./net";

/** The name of the machine whose sessions the page shows. */
function machineName(): string {
  const f = machines();
  const id = shownMachine() ?? f?.here ?? null;
  return f?.instances.find((i) => i.id === id)?.name ?? "the desktop";
}

/** The file's details; undefined when the machine doesn't know it. Throws when
 *  the link failed (the strip offers to try again). */
async function info(id: string): Promise<PeerMedia | undefined> {
  const r = await fetch(routed(`/api/media/${id}/info`), { headers: authHeader() });
  if (r.status === 404) return undefined;
  if (!r.ok) throw new Error(`the file's details didn't load (${r.status})`);
  return (await r.json()) as PeerMedia;
}

/** A sound or video up to this is fetched for the strip; a bigger one when asked. */
export const AV_PREVIEW_MAX = 8 * 1024 * 1024;

const blobs = new Map<string, Promise<string>>();

/** `url` as an object URL, fetched once (again after a failure). */
function cached(key: string, url: string, what: string): Promise<string> {
  let u = blobs.get(key);
  if (!u) {
    u = fetch(url, { headers: authHeader() }).then(async (r) => {
      if (!r.ok) throw Object.assign(new Error(`${what} didn't load (${r.status})`), { status: r.status });
      return URL.createObjectURL(await r.blob());
    });
    u.catch(() => blobs.delete(key));
    blobs.set(key, u);
  }
  return u;
}

/** The file as an object URL, fetched once. */
function blobUrl(id: string): Promise<string> {
  return cached(id, routed(`/api/media/${id}`), "the file");
}

/** A picture's thumbnail as an object URL. */
function thumbUrl(id: string): Promise<string> {
  return cached(`${id}/thumb`, routed(`/api/media/${id}/thumb`), "the thumbnail");
}

/** What the strip draws for one file: a pure choice, given what's known. */
export type Plan = "card" | "thumb" | "whole";

/** How the strip shows `i`: a picture by its thumbnail, a small sound or video
 *  whole, anything else (or one fetched before) as `peerRef` says. */
export function planOf(i: PeerMedia, ref: MediaRef, fetchedBefore: boolean): Plan {
  if (ref.gone || i.kind === "file") return "card";
  if (i.kind === "image") return "thumb";
  if (fetchedBefore) return "whole";
  return fetchable(i.kind, i.size) && i.size <= AV_PREVIEW_MAX ? "whole" : "card";
}

async function resolveOne(id: string, name: string): Promise<MediaRef> {
  let i: PeerMedia | undefined;
  try {
    i = await info(id);
  } catch (e) {
    return { kind: "file", src: "", label: "a shown file", id, note: e instanceof Error ? e.message : "didn't load", failed: true };
  }
  const ref = peerRef(i, id, name, () => "");
  if (!i) return ref;
  const plan = planOf(i, ref, blobs.has(id));
  const shown = { ...ref, kind: i.kind, held: undefined, note: ref.note && !ref.held ? ref.note : undefined };
  try {
    if (plan === "thumb") {
      try {
        return { ...shown, src: await thumbUrl(id), full: () => blobUrl(id) };
      } catch (e) {
        // A machine without thumbnails (404), or a picture it can't decode: the
        // whole file, when that's small enough to fetch.
        const status = (e as { status?: number }).status;
        if (status === 410) return { ...ref, kind: i.kind, src: "", note: "file gone", gone: true };
        if (!status || !fetchable(i.kind, i.size)) throw e;
        return { ...shown, src: await blobUrl(id) };
      }
    }
    if (plan === "whole") return { ...shown, src: await blobUrl(id) };
    if (!ref.gone && i.kind !== "file") return { ...ref, kind: "file", src: "", held: i.kind, note: `${sizeWords(i.size)} · ${kindWord(i.kind)} on ${name}` };
    return ref;
  } catch {
    return { ...ref, kind: "file", src: "", note: "didn't load", held: i.kind === "file" ? undefined : i.kind, failed: true };
  }
}

export const phoneMedia: MediaSource = {
  resolve(ids) {
    const name = machineName();
    return Promise.all(ids.map((id) => resolveOne(id, name)));
  },
};

export function phoneActions(): ViewerActions {
  return heldActions(
    machineName(),
    (ref) => ref.id && action({ type: "openMedia", mediaId: ref.id }),
    async (ref) =>
      ref.held && ref.id ? { ...ref, kind: ref.held, held: undefined, note: undefined, src: await blobUrl(ref.id) } : undefined,
  );
}
