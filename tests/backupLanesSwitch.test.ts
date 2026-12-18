import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PARTNERS } from "../src/shared/registry/partners";
import { ladderFor } from "../src/shared/ai/seatOrder";
import { backupLanesOn, readBackupLanes } from "../src/worker/ai/backupLanes";
import { parkRun } from "../src/worker/ai/subscriptionSeats";
import { handleRequest } from "../src/worker/index";
import type { Env } from "../src/worker/env";
import { routeFor } from "../scripts/lib/model-roles.mjs";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

/*
 * HER BACKUP SWITCH (her rulings 10 Dec 2026): agy and Codex, on her own plans, are off unless she flips them on, on
 * the AI controls page. Only her account can read or flip it; every flip is an event; a failed read is OFF; the Mac
 * learns it from the job the Worker hands it at the claim; on, her Codex seat comes right after West Peek's own Claude plan, ahead of its API.
 */
const owner = PARTNERS.find((p) => p.firstName === "Sequoia")!;
const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!;
let t: TestDb;
let env: Env;

function page(user: string, body?: unknown, contentType = "application/json") {
  return handleRequest(new Request("https://fixture.example/api/ai/backup-lanes", {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-wpos-dev-user": user, "content-type": contentType },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
}

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
});
afterAll(async () => { if (t) await disposeTestDb(t); });

describe("her agy and Codex switch", () => {
  it("is on until she flips it (her ruling 18 Dec 2026), only she can read or flip it, and each flip is an event", async () => {
    expect(await backupLanesOn(env)).toBe(true);
    const read = await page(owner.email);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ on: true, changed_at: null });

    // Scooter is a managing partner too, and still gets nothing: the switch is hers.
    expect((await page(scooter.email)).status).toBe(404);
    expect((await page(scooter.email, { on: true })).status).toBe(404);
    expect((await page(scooter.email, { on: false })).status).toBe(404);
    expect(await backupLanesOn(env)).toBe(true);

    // A body that is not a yes or no changes nothing.
    expect((await page(owner.email, { on: "yes" })).status).toBe(400);
    expect((await page(owner.email, { on: true }, "text/plain")).status).toBe(415);
    expect(await backupLanesOn(env)).toBe(true);

    // Her first flip is her choice: off holds, and the default no longer applies.
    expect((await page(owner.email, { on: false })).status).toBe(200);
    expect(await backupLanesOn(env)).toBe(false);
    const on = await page(owner.email, { on: true });
    expect(on.status).toBe(200);
    const state = await on.json() as { on: boolean; changed_at: string | null };
    expect(state.on).toBe(true);
    expect(state.changed_at).not.toBeNull();
    expect(await backupLanesOn(env)).toBe(true);
    const events = await t.db.prepare("SELECT event_type, actor_id FROM event_record WHERE event_type LIKE 'ai.backup_lanes.%' ORDER BY rowid").all<{ event_type: string; actor_id: string }>();
    expect(events.results).toEqual([{ event_type: "ai.backup_lanes.off", actor_id: owner.firmUserId }, { event_type: "ai.backup_lanes.on", actor_id: owner.firmUserId }]);

    expect((await page(owner.email, { on: false })).status).toBe(200);
    expect(await backupLanesOn(env)).toBe(false);
  });

  it("a read that fails is off: her accounts are never used on a guess", async () => {
    const broken = { ...env, WP_OS_DB: { prepare: () => { throw new Error("D1 is down"); } } } as unknown as Env;
    expect(await readBackupLanes(broken)).toEqual({ on: false, changed_at: null });
  });

  it("the Mac gets the switch on the job it claims, as it stands at the claim", async () => {
    const claim = async () => {
      await parkRun(env, { seat: "claude_code", purpose: "Fixture job", prompt: "Fixture", modelAccess: "PUBLIC_MODEL_APPROVED", runKind: "LOCAL_JOB", jobJson: JSON.stringify({ phase: "PLAN", backup_lanes_on: true }) });
      const res = await handleRequest(new Request("https://fixture.example/api/subscription-seats/claim", {
        method: "POST", headers: { "x-wpos-dev-user": owner.email, "content-type": "application/json" },
        body: JSON.stringify({ device_id: "fixture-mac", seats: ["claude_code"], kinds: ["LOCAL_JOB"] }),
      }), env);
      return ((await res.json()) as { run: { job: { backup_lanes_on?: unknown } } }).run.job;
    };
    // Off (she flipped it): a job that arrives claiming the switch is on (a forged or stale field) is told off.
    expect((await claim()).backup_lanes_on).toBe(false);
    await t.db.prepare("UPDATE owner_operating_control SET backup_lanes = 1 WHERE id = 1").run();
    expect((await claim()).backup_lanes_on).toBe(true);
    await t.db.prepare("UPDATE owner_operating_control SET backup_lanes = 0 WHERE id = 1").run();
  });

  it("on the Mac: Codex and agy are in a job's route only when the job says the switch is on", () => {
    const route = (backupOn?: boolean) => routeFor({ kind: "WEB_PROPERTY_CHANGE", phase: "BUILD", prompt: "Fixture public change", backupOn });
    const backups = (order: readonly string[]) => order.filter((r) => r === "codex" || r.startsWith("agy:"));
    expect(backups(route().order)).toEqual([]);
    expect(backups(route(false).order)).toEqual([]);
    const on = route(true).order;
    expect(backups(on).length).toBeGreaterThan(0);
    expect(on.indexOf("claude")).toBeLessThan(Math.min(...backups(on).map((r) => on.indexOf(r as never))));
  });

  it("on the Worker's runAi ladder: her backup seat comes right after West Peek's own Claude plan seat, ahead of its paid lanes behind (the Worker-side Claude API credit lane is not built yet)", () => {
    for (const kind of ["HIGH_STAKES", "FIRST_READ", "LP", "READING"] as const) {
      const chain = ladderFor(kind, { free: ["free"], seats: ["claude_code"], behind: ["west_peek_claude_api"], behindIsFree: false, backup: ["codex"] });
      expect(chain.indexOf("codex"), kind).toBe(chain.indexOf("claude_code") + 1);
      expect(chain.at(-1), `${kind}: the paid Claude API is last`).toBe("west_peek_claude_api");
    }
    // When the spend lever is at Free only, everything behind is free too, so it stays with the free lanes.
    expect(ladderFor("READING", { free: ["free"], seats: ["claude_code"], behind: ["free_behind"], behindIsFree: true, backup: ["codex"] }))
      .toEqual(["free", "free_behind", "claude_code", "codex"]);
  });
});
