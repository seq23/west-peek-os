import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LANE_ORDER_FILE, PINNED, centralToday, laneOrderProblems, loadList, problems, readRepo, rosterChiefs, selfTest } from "../scripts/validate/every-chief-has-every-capability.mjs";

/*
 * WREN AND WALKER ARE FULL AGENTS (her ask 10 Dec 2026). The one list, src/shared/chiefs/full-agents.json, accounts for
 * every capability of every chief of staff on the roster; CI runs the gate itself (npm run validate:full-agents), and
 * this file holds the same gate for `npm test`.
 */
describe("every chief of staff has every capability", () => {
  it("the roster names Wren and Walker as its chiefs of staff, and the list has no gap", () => {
    const chiefs = rosterChiefs();
    expect([...chiefs].sort()).toEqual(["Walker", "Wren"]);
    expect(problems(loadList(), { today: centralToday(), read: readRepo, chiefs, pinned: PINNED })).toEqual([]);
  });

  it("judges each planted gap right (the validator's own self-test)", () => {
    const { cases, bad } = selfTest();
    expect(cases).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });

  it("points at the one model order, whose every lane names a credential and a floor", () => {
    expect(laneOrderProblems(loadList(), { read: readRepo })).toEqual([]);
    // The same gate on the real order with one thing taken away: a row's credential, a free lane's masking.
    const broken = (change: (table: any) => void) => {
      const table = JSON.parse(readRepo(LANE_ORDER_FILE)!);
      change(table);
      return laneOrderProblems(loadList(), { read: (p: string) => (p === LANE_ORDER_FILE ? JSON.stringify(table) : readRepo(p)) });
    };
    expect(broken((t) => { delete t.lanes.claude_api.credential; })).toEqual(["LANE_NO_CREDENTIAL: lane claude_api names no credential"]);
    expect(broken((t) => { delete t.chief_session.lanes.find((s: any) => s.lane === "gemini_free").masked_only; })).toEqual(["LANE_FLOOR_UNKEPT: the chiefs' order takes gemini_free without masked_only"]);
    expect(laneOrderProblems(loadList(), { read: (p: string) => (p === LANE_ORDER_FILE ? null : readRepo(p)) })).toHaveLength(1);
  });

  // The gate CI runs, on a copy of the files it reads, with one of them broken.
  it("the real gate goes red on a lane typed into the list, a renamed cited function or an unreadable order", () => {
    const list = loadList();
    const cited: string[] = [];
    JSON.stringify(list, (key, value) => { if (key === "path") cited.push(value); return value; });
    const files = new Set(["scripts/validate/every-chief-has-every-capability.mjs", "src/shared/chiefs/full-agents.json", "src/shared/registry/aiEmployees.ts", LANE_ORDER_FILE, ...cited]);
    const gateOn = (path: string, change: (text: string) => string) => {
      const root = mkdtempSync(join(tmpdir(), "chief-gate-"));
      try {
        for (const file of files) {
          mkdirSync(dirname(join(root, file)), { recursive: true });
          cpSync(file, join(root, file));
        }
        const text = readFileSync(join(root, path), "utf8");
        const broken = change(text);
        writeFileSync(join(root, path), broken);
        const run = spawnSync(process.execPath, ["scripts/validate/every-chief-has-every-capability.mjs"], { cwd: root, encoding: "utf8" });
        return { status: run.status, changed: broken !== text, out: run.stdout + run.stderr };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    };
    expect(gateOn(LANE_ORDER_FILE, (t) => t)).toMatchObject({ status: 0 });
    for (const [path, change, says] of [
      ["src/shared/chiefs/full-agents.json", (t: string) => t.replace('"kind": "chief_session",', '"kind": "chief_session", "note": "then gemini_free",'), "LANE_NAMED"],
      ["scripts/lib/model-roles.mjs", (t: string) => t.replace("export function chiefSeats", "export function herSeats"), "no longer holds"],
      [LANE_ORDER_FILE, () => "{not json", "LANE_ORDER_UNREAD"],
    ] as const) {
      const run = gateOn(path, change);
      expect({ status: run.status, changed: run.changed }).toEqual({ status: 1, changed: true });
      expect(run.out).toContain(says);
    }
  });

  it("judges by the real day, whatever day the environment claims", () => {
    const gate = (env: Record<string, string>) => spawnSync(process.execPath, ["scripts/validate/every-chief-has-every-capability.mjs"], { env: { ...process.env, ...env }, encoding: "utf8" });
    // Far past every due day: a gate that believed this would report what is still owed as overdue.
    const claimed = gate({ FULL_AGENTS_TODAY: "2999-01-01" });
    const real = gate({});
    expect(real.stdout + real.stderr).toContain("OUTPUT ");
    expect({ status: claimed.status, stderr: claimed.stderr }).toEqual({ status: real.status, stderr: real.stderr });
  });
});
