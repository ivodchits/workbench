// A sketch as a file to attach to a prompt (autonomous plan AM7.5).

import type { Sketch } from "./model";
import { sketchPng } from "./render";

/** The drawing as a PNG file, named for when it was made. */
export async function sketchFile(s: Sketch, at = new Date()): Promise<File | null> {
  if (!s.doc.marks.length) return null;
  const png = await sketchPng(s.doc);
  if (!png) return null;
  const stamp = `${at.getFullYear()}${String(at.getMonth() + 1).padStart(2, "0")}${String(at.getDate()).padStart(2, "0")}-${String(at.getHours()).padStart(2, "0")}${String(at.getMinutes()).padStart(2, "0")}${String(at.getSeconds()).padStart(2, "0")}`;
  return new File([png], `sketch-${stamp}.png`, { type: "image/png" });
}
