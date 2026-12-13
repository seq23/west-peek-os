import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error — a plain .mjs script with no type declarations.
import { CHIEFS } from "../scripts/ops/first-read-check.mjs";
import { JOINT_CHIEFS } from "../src/shared/work/chiefOfStaff";

/** #689's check counted any two lines: two reads by one chief passed it. Each chief is counted on their own here. */
const SCRIPT = path.resolve(__dirname, "../scripts/ops/first-read-check.mjs");
const read = (chief: string, id: string, reader = "CLAUDE", via = "MODEL") => `LIVE_FIRST_READ ${chief} ${id} read 2026-12-11T15:00:00Z reader=${reader} via=${via}`;
let dir: string;
beforeAll(() => { dir = mkdtempSync(path.join(tmpdir(), "first-read-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const check = (file: string) => { const r = spawnSync(process.execPath, [SCRIPT, file], { encoding: "utf8" }); return { code: r.status, out: r.stdout }; };
const withLog = (...lines: string[]) => { const file = path.join(dir, "log"); writeFileSync(file, `${lines.join("\n")}\n`); return check(file); };

describe("the first-read check counts each chief", () => {
  it("names the chiefs the firm has", () => expect([...CHIEFS].sort()).toEqual([...JOINT_CHIEFS].sort()));

  it("two reads by the same chief are one chief seen, never both", () => {
    const r = withLog(read("Wren", "m1"), read("Wren", "m2"));
    expect(r.code).toBe(1);
    expect(r.out).toBe("Walker: not yet seen\nWren: seen 2026-12-11T15:00:00Z\n");
  });

  it("one read by each is both seen", () => {
    const r = withLog(read("Wren", "m1"), read("Walker", "m2", "ANTHROPIC_API"));
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("not yet seen");
  });

  it("a read by another model, one no model did, or a line that only mentions the mark is not a first read on Claude", () => {
    const r = withLog(read("Wren", "m1"), read("Walker", "m2", "GEMINI"), read("Walker", "m3", "CLAUDE", "WORDS"), "note: LIVE_FIRST_READ Walker is still missing", `NOT_COUNTED ${read("Walker", "m4")}`);
    expect(r.code).toBe(1);
    expect(r.out).toContain("Walker: not yet seen");
  });

  it("no log file is not yet seen, for each chief", () => {
    const r = check(path.join(dir, "no-such.log"));
    expect(r.code).toBe(1);
    expect(r.out).toContain("Walker: not yet seen\nWren: not yet seen\n");
  });

  it("a log that cannot be read is a named stop and never seen", () => {
    const r = check(dir);
    expect(r.code).toBe(2);
    expect(r.out).toContain("FIRST_READ_LOG_UNREADABLE");
    expect(r.out).not.toMatch(/: (not yet )?seen/);
  });
});
