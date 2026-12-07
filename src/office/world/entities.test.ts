import { describe, expect, it } from "vitest";

import { FRAME_H } from "../art/characters";
import { buildOffice } from "../map/build";
import { GUESTS, ROSTER, isGuest } from "../roster";
import { frameAt } from "./anim";
import { tutorSprite } from "../art/tutors";
import { TUTOR_SPOTS } from "../map/office";
import { ORCHESTRATOR_ID, assignSpots, createWorld, placeTutors, setAnim, setTutorAnim, tutorAt, workerAt } from "./entities";

const office = buildOffice();

describe("the world at the start", () => {
  const all = createWorld(office);
  const world = { ...all, workers: all.workers.filter((w) => !isGuest(w.worker.id)) };

  it("seats every worker once, at a desk in their team's room", () => {
    expect(world.workers.map((w) => w.worker.id).sort()).toEqual(ROSTER.map((w) => w.id).sort());
    expect(new Set(world.workers.map((w) => w.home)).size).toBe(ROSTER.length);
    for (const w of world.workers) expect(office.seats[w.home].room).toBe(w.worker.team);
  });

  it("has the guests about too, standing, with no desk of their own", () => {
    const guests = all.workers.filter((w) => isGuest(w.worker.id));
    expect(guests.map((w) => w.worker.id)).toEqual(GUESTS.map((g) => g.id));
    for (const g of guests) expect([g.home, g.seat]).toEqual([-1, null]);
  });

  it("brings Lupa and her ball, on the floor", () => {
    for (const p of [all.lupa, all.ball]) expect(office.walk.blocked[Math.floor(p.y / 8) * office.walk.cols + Math.floor(p.x / 8)]).toBe(0);
  });

  it("draws seated workers at the seat's depth, so desk and chair layer as approved", () => {
    for (const w of world.workers) {
      const seat = office.seats[w.home];
      expect(w.y).toBe(seat.sit.base);
      expect(w.y - FRAME_H).toBe(seat.sit.y);
    }
  });

  it("starts neighbours' typing out of step", () => {
    const frames = new Set(world.workers.map((w) => frameAt(w.playing, 0).index));
    expect(frames.size).toBeGreaterThan(1);
  });

  it("lights the monitors of occupied desks only", () => {
    const home = new Set(world.workers.map((w) => w.home));
    world.screens.forEach((s, i) => expect(s).toBe(home.has(i) ? "code" : "off"));
  });

  it("puts Duck's feet at the bottom of the boss's spot", () => {
    expect(world.duck.y).toBeGreaterThan(office.duck.y);
  });
});

describe("animations and hit tests", () => {
  it("switching animation restarts it; the same one keeps going", () => {
    const world = createWorld(office);
    const w = world.workers[0];
    const before = w.playing;
    setAnim(w, "type", 5000);
    expect(w.playing).toBe(before);
    setAnim(w, "wave", 5000);
    expect(w.anim).toBe("wave");
    expect(frameAt(w.playing, 5000).index).toBe(0);
  });

  it("finds the worker under a point, the front one when two overlap", () => {
    const world = createWorld(office);
    const [a, b] = world.workers;
    expect(workerAt(world, a.x, a.y - 4)?.worker.id).toBe(a.worker.id);
    expect(workerAt(world, a.x, a.y + 40)).not.toBe(a);
    b.x = a.x;
    b.y = a.y + 4;
    expect(workerAt(world, a.x, a.y - 2)?.worker.id).toBe(b.worker.id);
  });
});

describe("tutors' spots", () => {
  const spotOf = (tutors: { id: string; spot: string }[]) => Object.fromEntries([...assignSpots(TUTOR_SPOTS, tutors)].map(([id, s]) => [id, s.id]));

  it("puts each tutor at the spot they name", () => {
    expect(spotOf([{ id: "fernando", spot: "lounge" }, { id: "otto", spot: "kitchen" }])).toEqual({ fernando: "lounge", otto: "kitchen" });
  });

  it("gives a tutor whose spot is taken or unknown the next free one; one past the last, none", () => {
    // A spot a tutor names is theirs before it's anyone's "next free" one.
    expect(spotOf([{ id: "a", spot: "attic" }, { id: "b", spot: "lounge" }, { id: "c", spot: "lounge" }, { id: "e", spot: "kitchen" }])).toEqual({
      b: "lounge",
      e: "kitchen",
      a: "meeting",
    });
  });

  it("are on the floor, clear of everyone's way", () => {
    for (const s of office.tutorSpots) {
      expect(office.rooms[Math.floor(s.y / 16) - 1][Math.floor(s.x / 16)]).not.toBeNull();
      expect(office.walk.blocked[Math.floor((s.y - 1) / 8) * office.walk.cols + Math.floor(s.x / 8)]).toBe(1);
    }
  });
});

describe("placing tutors", () => {
  const fernando = { id: "fernando", name: "Fernando", spot: "lounge", sprite: tutorSprite("fernando") };
  const otto = { id: "otto", name: "Otto", spot: "kitchen", sprite: tutorSprite("otto") };

  it("stands them at their spots, hit by their own sprite's size", () => {
    const world = createWorld(office);
    expect(placeTutors(world, office, [fernando, otto], 0)).toBe(true);
    expect(world.tutors.map((t) => [t.id, t.spot, t.sprite.key])).toEqual([
      ["fernando", "lounge", "fernando"],
      ["otto", "kitchen", "otto"],
    ]);
    const o = world.tutors[1];
    expect(tutorAt(world, o.x, o.y - 5)?.id).toBe("otto");
    expect(tutorAt(world, o.x + o.sprite.w, o.y - 5)).toBeUndefined();
  });

  it("keeps what a tutor still there is doing; nothing changed is no change", () => {
    const world = createWorld(office);
    placeTutors(world, office, [fernando, otto], 0);
    setTutorAnim(world.tutors[0], "teach", 10);
    expect(placeTutors(world, office, [fernando, otto], 20)).toBe(false);
    expect(world.tutors[0].anim).toBe("teach");
    expect(placeTutors(world, office, [otto], 30)).toBe(true);
    expect(world.tutors.map((t) => t.id)).toEqual(["otto"]);
  });
});

describe("the orchestrator (AM7.8)", () => {
  it("stands in the meeting room from the start, hit as a tutor is, and stays when tutors change", () => {
    const world = createWorld(office);
    const o = world.orchestrator;
    expect(o.id).toBe(ORCHESTRATOR_ID);
    expect(o.sprite.key).toBe("orchestrator");
    expect(office.rooms[Math.floor((o.y - 1) / 16)][Math.floor(o.x / 16)]).toBe("meeting");
    expect(tutorAt(world, o.x, o.y - 5)?.id).toBe(ORCHESTRATOR_ID);
    placeTutors(world, office, [{ id: "otto", name: "Otto", spot: "meeting", sprite: tutorSprite("otto") }], 0);
    expect(world.orchestrator).toBe(o);
    // Not on top of Otto.
    const otto = world.tutors[0];
    expect(Math.abs(otto.x - o.x)).toBeGreaterThan((otto.sprite.w + o.sprite.w) / 2);
  });
});
