import { describe, expect, it } from "vitest";

import { accepted, compare, normalize } from "./lenient";

describe("the lenient compare", () => {
  it("ignores case, accents, ñ/n, punctuation and spacing", () => {
    expect(normalize("  ¿Qué  TAL? ")).toBe("que tal");
    expect(compare("ano", "año")).toBe("exact");
    expect(compare("Está bien.", "esta bien")).toBe("exact");
    expect(compare("cafe", "Café")).toBe("exact");
  });

  it("ignores a leading article, Spanish or English", () => {
    expect(compare("la mano", "mano")).toBe("exact");
    expect(compare("mano", "la mano")).toBe("exact");
    expect(compare("los libros", "unos libros")).toBe("exact");
    expect(compare("the hand", "hand")).toBe("exact");
    expect(compare("a dog", "dog")).toBe("exact");
    // Only a leading one, and a lone article is an answer.
    expect(normalize("mano la")).toBe("mano la");
    expect(compare("la", "la")).toBe("exact");
    expect(compare("el", "la")).toBe("different");
  });

  it("calls a slip close", () => {
    expect(compare("aprendr", "aprender")).toBe("close");
    expect(compare("aprednder", "aprender")).toBe("close");
    expect(compare("habalr", "hablar")).toBe("close");
    // Longer answers get more slack.
    expect(compare("la universitad grandee", "la universidad grande")).toBe("close");
  });

  it("calls the rest different", () => {
    expect(compare("comer", "aprender")).toBe("different");
    expect(compare("aprndr", "aprender")).toBe("different");
    expect(compare("", "mano")).toBe("different");
    expect(compare("  ¿? ", "mano")).toBe("different");
    // Short words have no slack.
    expect(compare("yo", "ya")).toBe("different");
  });

  it("takes any of the listed answers, and leaves notes in brackets out", () => {
    expect(accepted("la mano / el brazo (f.)")).toEqual(["mano", "brazo"]);
    expect(compare("brazo", "la mano / el brazo")).toBe("exact");
    expect(compare("manp", "mano; brazo")).toBe("close");
    expect(compare("to learn", "aprender [v.]; to learn")).toBe("exact");
  });
});
