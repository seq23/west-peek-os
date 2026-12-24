import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EMPLOYEE_PERSONAS } from "../src/shared/registry/aiEmployeePersonas";

// The chiefs' job descriptions (owner, Dec 2026): a chief owns results and plans, not only whether a job ran.
const persona = (name: string): string => EMPLOYEE_PERSONAS.find((p) => p.name === name)!.expertise;
const prompt = readFileSync(new URL("../scripts/duties/partner-session-prompt.md", import.meta.url), "utf8");
const section = (title: string): string => prompt.split(`## ${title}\n`)[1]?.split("\n## ")[0] ?? "";

describe("the chiefs of staff own results, not just runs", () => {
  it("Wren owns every programme and reviews its plan as a hostile reader", () => {
    const wren = persona("Wren");
    expect(wren).toMatch(/result of every West Peek programme/);
    expect(wren).toMatch(/hostile reader/);
    expect(wren).toMatch(/monthly while it runs/);
    expect(section("Wren: programmes and their plans")).toMatch(/same promise/);
  });

  it("a zero is opened the same day, down to the held items and switches", () => {
    expect(persona("Wren")).toMatch(/held items and the switches that day/);
    expect(section("What you own (both chiefs)")).toMatch(/"I did not check" is never a finding/);
  });

  it("an important failure is its own email, and a paused job shows who, why and since when", () => {
    expect(persona("Wren")).toMatch(/its own email that day/);
    expect(persona("Wren")).toMatch(/reason, who paused it and since when/);
    expect(section("Wren: programmes and their plans")).toMatch(/never a line inside your daily note/);
  });

  it("Walker checks daily and sends findings to Wren, not to Scooter", () => {
    const walker = persona("Walker");
    expect(walker).not.toMatch(/catch-all/);
    expect(walker).toMatch(/Every day I check Scooter's work and West Peek Productions/);
    expect(walker).toMatch(/goes to Wren, not to Scooter/);
    expect(section("Walker: Scooter's day")).toMatch(/never to Scooter/);
  });

  it("both own a partner's request until it is live", () => {
    for (const name of ["Wren", "Walker"]) expect(persona(name)).toMatch(/end to end until it is live: I give an ETA/);
  });
});
