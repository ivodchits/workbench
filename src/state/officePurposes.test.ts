import { describe, expect, it } from "vitest";
import { entryOf } from "../assistant/routes";
import { PURPOSE as CHATTER } from "./officeChatter";
import { PURPOSE as PICTIONARY } from "./officePictionary";
import { PURPOSE as SPANISH } from "./officeSpanish";
import { PURPOSE as STANDUP } from "./officeStandup";

describe("the office's calls", () => {
  it("are on the office's route (S1)", () => {
    for (const p of [CHATTER, PICTIONARY, SPANISH, STANDUP]) expect(entryOf(p)?.id, p).toBe("office");
  });
});
