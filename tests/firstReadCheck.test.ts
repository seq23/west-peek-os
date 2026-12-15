import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error — a plain .mjs script with no type declarations.
import { CHIEFS } from "../scripts/ops/first-read-check.mjs";
import { JOINT_CHIEFS } from "../src/shared/work/chiefOfStaff";

/** #689's check counted any two reads: two by one chief passed it. Each chief is counted on their own here. */
const SCRIPT = path.resolve(__dirname, "../scripts/ops/first-read-check.mjs");
const row = (chief: string, provider = "prov_claude_code", purpose = "reading a partner's words: what they mean", at = "2026-12-14T15:00:00Z") =>
  ({ ai_employee_id: `aie_${chief.toLowerCase()}`, provider_id: provider, purpose, at });
let dir: string;
beforeAll(() => { dir = mkdtempSync(path.join(tmpdir(), "first-read-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const check = (file: string) => { const r = spawnSync(process.execPath, [SCRIPT, "--rows", file], { encoding: "utf8" }); return { code: r.status, out: r.stdout }; };
const withRows = (...rows: unknown[]) => { const file = path.join(dir, "rows.json"); writeFileSync(file, JSON.stringify(rows)); return check(file); };

describe("the first-read check counts each chief, from the live runs", () => {
  it("names the chiefs the firm has", () => expect([...CHIEFS].sort()).toEqual([...JOINT_CHIEFS].sort()));

  it("two reads by the same chief are one chief seen, never both", () => {
    const r = withRows(row("Wren"), row("Wren", "prov_anthropic"));
    expect(r.code).toBe(1);
    expect(r.out).toBe("Walker: not yet seen\nWren: seen 2026-12-14T15:00:00Z\n");
  });

  it("one Claude read by each is both seen, on the seat or the API", () => {
    const r = withRows(row("Wren", "prov_claude_code", "the read of an inbound email: who sent it"), row("Walker", "prov_anthropic"));
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("not yet seen");
  });

  it("a read by another model, or a Claude run that is not a mail read, is not a first read on Claude", () => {
    const r = withRows(row("Wren"), row("Walker", "prov_gemini"), row("Walker", "prov_claude_code", "the Got it reply to a partner's email"));
    expect(r.code).toBe(1);
    expect(r.out).toContain("Walker: not yet seen");
  });

  it("no rows is not yet seen, for each chief", () => {
    const r = withRows();
    expect(r.code).toBe(1);
    expect(r.out).toContain("Walker: not yet seen\nWren: not yet seen\n");
  });

  it("a database that cannot be read is a named stop and never seen", () => {
    const r = check(path.join(dir, "no-such.json"));
    expect(r.code).toBe(2);
    expect(r.out).toContain("FIRST_READ_DB_UNREADABLE");
    expect(r.out).not.toMatch(/: (not yet )?seen/);
  });
});
