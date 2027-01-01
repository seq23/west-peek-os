import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { bossOf, deadlineFor, lateOf, readQueue, SITE_MARGIN_MS } from "../src/worker/services/workQueue";
import { systemIdentity } from "../src/worker/services/dealIntake";
import { stuckChiefFor } from "../src/worker/services/workSweep";
import { PARTNERS } from "../src/shared/registry/partners";
import type { SeatRead } from "../src/worker/services/partnerUnderstood";
import type { FirmUserIdentity } from "../src/worker/auth";
import type { Env } from "../src/worker/env";

/** THE WORK QUEUE (plan step 5). The model's answer is stubbed; the card filing and the database are the real ones. */
let t: TestDb;
let env: Env;

// Which partner has which chief is read from the code that decides it, so no name is typed here.
const partnerOf = (chief: string) => PARTNERS.find((p) => stuckChiefFor({ kind: null, requested_by_email: p.email }) === chief)!;
const wrens = partnerOf("aie_wren");
const walkers = partnerOf("aie_walker");
const partner: FirmUserIdentity = {
  id: wrens.firmUserId,
  email: wrens.email,
  fullName: wrens.firstName,
  status: "ACTIVE",
  roles: ["MANAGING_PARTNER"],
  authorityScopes: [{ scopeKey: "firm_scope", scopeValue: "west-peek" }],
} as FirmUserIdentity;

const answers = (date: string | null, words: string | null): SeatRead =>
  async () => ({ ok: true, detail: "ok", reader: "CLAUDE", text: JSON.stringify({ date, words }) });
const noModel: SeatRead = async () => { throw new Error("no model call expected"); };

const file = (title: string, extra: { machine_id?: number } = {}, who = partner) =>
  createWorkCardInternal(env, who, { title, ...extra });
const rowOf = (id: string) =>
  env.WP_OS_DB.prepare("SELECT boss_id, deadline_at, deadline_basis, due_at, reach_her_at, proven_at FROM work_card WHERE id = ?1")
    .bind(id).first<Record<string, string | null>>();
const flip = (on: 0 | 1) => env.WP_OS_DB.prepare("UPDATE owner_operating_control SET queue_enabled = ?1 WHERE id = 1").bind(on).run();
const clear = () => env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE'").run();
const itemOf = async (id: string, read: SeatRead, now?: number) => {
  const q = await readQueue(env, now, read);
  if (!q.read) throw new Error(q.why);
  return q.items.find((i) => i.id === id)!;
};

let oldCard = "";

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  oldCard = (await file("Send the summary by 3 March 2027")).id;
});
afterAll(async () => { await disposeTestDb(t); });

describe("switch off", () => {
  it("files a card exactly as before, and reads and asks nothing", async () => {
    expect(Object.values((await rowOf(oldCard))!)).toEqual([null, null, null, null, null, null]);
    expect(await readQueue(env, Date.now(), noModel)).toEqual({ read: false, why: "the queue is off" });
  });
});

describe("switch on", () => {
  beforeAll(async () => { await flip(1); });

  it("an old row with empty new fields reads not known, never on time, and is not written to", async () => {
    expect((await itemOf(oldCard, noModel)).state).toBe("not_known");
    expect((await rowOf(oldCard))!.deadline_basis).toBeNull();
    await clear();
  });

  it("stamps the card at the door, then keeps the date the ask names without touching due_at", async () => {
    const id = (await file("Send the summary by 3 March 2027")).id;
    expect((await rowOf(id))!.deadline_basis).toBe("not_read");
    const item = await itemOf(id, answers("2027-03-03", "by 3 March 2027"), Date.parse("2027-01-02T12:00:00Z"));
    expect(item.state).toBe("not_late");
    expect(await rowOf(id)).toMatchObject({ deadline_basis: "named", deadline_at: "2027-03-03T05:59:00.000Z", due_at: null, boss_id: "aie_wren" });
    expect((await itemOf(id, noModel, Date.parse("2027-03-03T06:00:00Z"))).state).toBe("late");
    await clear();
  });

  it("an ask that names no date says no date", async () => {
    const id = (await file("Tidy the notes")).id;
    expect((await itemOf(id, answers(null, null))).state).toBe("no_date");
    expect((await rowOf(id))!.deadline_at).toBeNull();
    await clear();
  });

  it("a date nobody wrote, a day that does not exist, or a model that is down leaves it not known", async () => {
    const id = (await file("Tidy the notes for the meeting")).id;
    const down: SeatRead = async () => ({ ok: false, detail: "down", reader: "CLAUDE", text: "" });
    for (const read of [answers("2027-03-03", "by 3 March"), answers("2027-02-30", "Tidy the notes"), noModel, down]) {
      expect((await itemOf(id, read)).state).toBe("not_known");
      expect((await rowOf(id))!.deadline_basis).toBe("not_read");
    }
    await clear();
  });

  it("a job's own card is not a deadline and asks no model", async () => {
    const id = (await file("Draft the 3 January 2027 report", {}, systemIdentity())).id;
    expect((await itemOf(id, noModel)).state).toBe("no_date");
    await clear();
  });

  it("the same ask admitted twice is one card", async () => {
    const first = (await file("Prepare the room list", { machine_id: 1 })).id;
    expect((await file("Prepare the room list", { machine_id: 1 })).id).toBe(first);
    const q = await readQueue(env, Date.now(), answers(null, null));
    expect(q.read && q.items.length).toBe(1);
    await clear();
  });

  it("a database that cannot be read is not known, never an empty queue", async () => {
    const broken = { ...env, WP_OS_DB: { prepare: () => { throw new Error("D1 is down"); } } } as unknown as Env;
    const q = await readQueue(broken, Date.now(), noModel);
    expect(q).toMatchObject({ read: false });
    expect(q.read ? "" : q.why).toContain("could not be read");
  });
});

describe("the deadline and the boss", () => {
  const asked = Date.parse("2026-12-01T12:00:00Z");
  const iso = (date: string, site = false, at = asked) => new Date(deadlineFor(date, at, site)).toISOString();

  it("is one working day before, across a weekend, a holiday and a clock change", () => {
    // Monday 4 January: Sunday, Saturday and New Year's Day are stepped over.
    expect(iso("2027-01-04")).toBe("2027-01-01T05:59:00.000Z");
    // Monday 15 March, just after the clocks go forward: Friday 12 March is still winter time.
    expect(iso("2027-03-15")).toBe("2027-03-13T05:59:00.000Z");
  });

  it("is four hours before the end of the day for a site change", () => {
    expect(SITE_MARGIN_MS).toBe(14_400_000);
    expect(iso("2027-03-14", true)).toBe("2027-03-15T00:59:00.000Z");
    expect(iso("2027-03-13", true)).toBe("2027-03-14T01:59:00.000Z");
  });

  it("never falls before the ask itself", () => {
    expect(iso("2027-03-03", false, Date.parse("2027-03-03T15:00:00Z"))).toBe("2027-03-04T05:59:00.000Z");
  });

  it("is Walker's for the asks of the partner he serves, Wren's for the rest, and Wren's over Walker", () => {
    expect(bossOf({ kind: null, requested_by_email: walkers.email, owner_id: "aie_porter" })).toBe("aie_walker");
    expect(bossOf({ kind: null, requested_by_email: wrens.email, owner_id: "aie_porter" })).toBe("aie_wren");
    expect(bossOf({ kind: null, requested_by_email: walkers.email, owner_id: "aie_walker" })).toBe("aie_wren");
  });

  it("never reads an unreadable or empty deadline as on time", () => {
    expect(lateOf({ deadline_at: "soon", deadline_basis: "named" }, 0)).toBe("not_known");
    expect(lateOf({}, 0)).toBe("not_known");
    expect(lateOf({ deadline_basis: "no_date" }, 0)).toBe("no_date");
  });
});
