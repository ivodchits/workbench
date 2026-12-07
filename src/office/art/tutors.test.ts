import { describe, expect, it } from "vitest";

import { FERNANDO_ANIMS, fernandoFrame } from "./fernando";
import { OTTO_ANIMS, ottoFrame } from "./otto";
import { GENERIC_TUTOR, allTutorSprites, tutorSprite, type TutorAnim } from "./tutors";

const ANIMS: TutorAnim[] = ["idle", "teach", "ask"];

describe("tutor sprites", () => {
  it("draws every frame of every animation in its own size, standing on the bottom row", () => {
    for (const s of allTutorSprites()) {
      for (const anim of ANIMS) {
        expect(s.ms[anim].length).toBeGreaterThan(0);
        s.ms[anim].forEach((_, n) => {
          const bmp = s.frame(anim, n);
          expect([bmp.w, bmp.h]).toEqual([s.w, s.h]);
          const bottom = bmp.data.subarray((s.h - 1) * s.w * 4);
          expect(bottom.some((v, i) => i % 4 === 3 && v > 0)).toBe(true);
        });
      }
    }
  });

  it("knows Fernando and Otto by their keys, with their own art, and anything else as the generic tutor", () => {
    const f = tutorSprite("fernando");
    expect(f.key).toBe("fernando");
    expect(f.frame("teach", 2).data).toEqual(fernandoFrame(FERNANDO_ANIMS.teach[2].pose).data);
    expect(tutorSprite("otto").key).toBe("otto");
    expect(tutorSprite("otto").frame("ask", 1).data).toEqual(ottoFrame(OTTO_ANIMS.ask[1].pose).data);
    expect(tutorSprite("hilda").key).toBe(GENERIC_TUTOR);
    expect(tutorSprite("constructor").key).toBe(GENERIC_TUTOR);
  });

  it("gives the generic tutor a pointer that goes up to teach", () => {
    const g = tutorSprite(GENERIC_TUTOR);
    expect(g.frame("teach", 0).data).not.toEqual(g.frame("idle", 0).data);
    // The chalk tip is up by the head while teaching, down by the feet standing about.
    const opaqueRows = (anim: TutorAnim) => {
      const bmp = g.frame(anim, 0);
      const right = bmp.w - 1;
      return [...Array(bmp.h).keys()].filter((y) => bmp.data[(y * bmp.w + right) * 4 + 3] > 0);
    };
    expect(opaqueRows("teach")).toEqual([3]);
    expect(opaqueRows("idle")).toEqual([]);
  });
});
