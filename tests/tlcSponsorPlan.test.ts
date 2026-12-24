import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, setPlanMoney, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { planMoney, signingRefusalFor } from "../src/worker/services/tlcSponsorPlan";
import { clubDateWords, parsePlanMoney, signRefusal, spendBudgetUsd, type SigningDeal } from "../src/shared/tlc/sponsorPlan";

/**
 * THE 2027 SPONSOR PLAN'S LIMITS (owner, 24 Dec 2026): one signed sponsor is enough, at most three sponsors an
 * evening whose products do not compete, at most two evenings sold before the first has happened. A date no room
 * has confirmed is no date. No money row, nothing priced. Made-up brands and placeholder numbers only.
 */

const d = (id: string, event_id: string, category: string | null, stage = "AGREED"): SigningDeal => ({ id, event_id, category, stage });
const events = (...s: Array<[string, string?]>) => s.map(([id, status]) => ({ id, status: status ?? "TOPIC_READY" }));
const ask = (event_id: string, category: string | null): SigningDeal => d("new", event_id, category, "WAITING_ON_OWNERS");

describe("who may be signed", () => {
  it("takes a first, second and third sponsor whose products differ, and refuses a fourth", () => {
    const two = [d("a", "e1", "Wearable"), d("b", "e1", "Coffee brand")];
    expect(signRefusal(ask("e1", "Wearable"), [], events(["e1"]))).toBeNull();
    expect(signRefusal(ask("e1", "Fragrance house"), two, events(["e1"]))).toBeNull();
    const three = [...two, d("c", "e1", "Fragrance house")];
    expect(signRefusal(ask("e1", "Stationery"), three, events(["e1"]))).toMatch(/already has 3 signed sponsors/);
  });

  it("refuses a competing product, by the same words or the same family, and a missing category", () => {
    const here = [d("a", "e1", "Zero-proof spirit")];
    expect(signRefusal(ask("e1", "zero-proof spirit "), here, events(["e1"]))).toMatch(/competing product/);
    expect(signRefusal(ask("e1", "Beer"), here, events(["e1"]))).toMatch(/competing product/);
    expect(signRefusal(ask("e1", null), here, events(["e1"]))).toMatch(/category first/);
    expect(signRefusal(ask("e1", "Wearable"), [d("a", "e1", " ")], events(["e1"]))).toMatch(/category first/);
  });

  it("sells at most two evenings before the first has happened", () => {
    const sold = [d("a", "e1", "Wearable"), d("b", "e2", "Wearable")];
    const open = events(["e1"], ["e2"], ["e3"]);
    expect(signRefusal(ask("e3", "Wearable"), sold, open)).toMatch(/2 evenings are already sold/);
    expect(signRefusal(ask("e2", "Coffee brand"), sold, open)).toBeNull();
    // One has happened: selling opens again.
    expect(signRefusal(ask("e3", "Wearable"), sold, events(["e1", "DONE"], ["e2"], ["e3"]))).toBeNull();
    // A cancelled evening is not one of the two.
    expect(signRefusal(ask("e3", "Wearable"), sold, events(["e1", "CANCELLED"], ["e2"], ["e3"]))).toBeNull();
    // A yes nobody has signed is not a sale.
    expect(signRefusal(ask("e3", "Wearable"), [sold[0]!, d("b", "e2", "Wearable", "WAITING_ON_OWNERS")], open)).toBeNull();
  });

  it("never refuses a deal already signed: it can still be marked paid and delivered", () => {
    const three = [d("a", "e1", "A"), d("b", "e1", "B"), d("c", "e1", "C")];
    expect(signRefusal(d("x", "e1", "A", "AGREED"), three, events(["e1"]))).toBeNull();
  });
});

describe("money and dates", () => {
  it("reads the money row only when both are whole positive numbers", () => {
    expect(parsePlanMoney('{"price_usd":4321,"keep_usd":1234}')).toEqual({ priceUsd: 4321, keepUsd: 1234 });
    for (const bad of [null, "", "not json", "null", '{"price_usd":"4321"}', '{"price_usd":0,"keep_usd":-1}', '{"price_usd":1.5}']) {
      expect(parsePlanMoney(bad)).toEqual({ priceUsd: null, keepUsd: null });
    }
    expect(spendBudgetUsd(4321, { priceUsd: 4321, keepUsd: null })).toBeNull();
    expect(spendBudgetUsd(4321, { priceUsd: 4321, keepUsd: 1234 })).toBe(3087);
    expect(spendBudgetUsd(1000, { priceUsd: 4321, keepUsd: 1234 })).toBe(0);
  });

  it("says no date until a room confirms one", () => {
    expect(clubDateWords({ month: "2027-03", event_date: "2027-03-18" })).toBe("date not set yet (March or later)");
    expect(clubDateWords({ month: "2027-04", event_date: "2027-04-15", confirmed_date: null })).toBe("date not set yet (March or later)");
    expect(clubDateWords({ month: "2027-05", event_date: "2027-05-20" })).toBe("date not set yet");
    expect(clubDateWords({ month: "2027-05", event_date: "2027-05-20", confirmed_date: "2027-05-20T00:00:00Z" })).toBe("Thursday, May 20, 2027");
  });
});

describe("against the database and the page", () => {
  let t: TestDb;
  let env: Env;
  const SEQUOIA = "sequoia@westpeek.ventures";

  beforeEach(async () => {
    t = await createTestDb();
    env = makeTestEnv(t.db);
    await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES ('fu_sequoia_taylor', ?1, 'Sequoia Taylor', 'ACTIVE')").bind(SEQUOIA).run();
    await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO role_grant (id, user_id, role_id, firm_scope) VALUES ('rg_t', 'fu_sequoia_taylor', 'role_managing_partner', 'west-peek')").run().catch(() => undefined);
    for (const [m, day] of [["2027-01", "21"], ["2027-02", "18"], ["2027-03", "18"]]) {
      await env.WP_OS_DB.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES (?1, ?2, ?3, 'EVENING', 'A made-up evening', 'Hands on.', 'TOPIC_READY', ?4, ?5)")
        .bind(`tlc_${m}`, m, `${m}-${day}`, JSON.stringify([{ category: "Frontier model", frontier_model: true }]), m!.replace("-", "").padEnd(32, "c")).run();
    }
  });
  afterEach(async () => { await disposeTestDb(t); });

  async function deal(id: string, month: string, category: string, stage: string): Promise<void> {
    await env.WP_OS_DB.prepare("INSERT INTO tlc_deal (id, event_id, brand, category, contact_name, contact_email, contact_source_url, stage, yes_at) VALUES (?1, ?2, ?3, ?4, 'Pat Example', ?5, 'https://example.com/team', ?6, NULL)")
      .bind(id, `tlc_${month}`, `Brand ${id}`, category, `pat@${id}.example`, stage).run();
  }
  const move = (id: string, stage: string) =>
    handleRequest(new Request(`https://test.local/api/tlc/deals/${id}`, { method: "POST", body: JSON.stringify({ stage }), headers: { "content-type": "application/json", "x-wpos-dev-user": SEQUOIA } }), env);
  const stageOf = async (id: string): Promise<string> => (await env.WP_OS_DB.prepare("SELECT stage FROM tlc_deal WHERE id = ?1").bind(id).first<{ stage: string }>())!.stage;

  it("has no price until the private row is written, and writes no other unknown key", async () => {
    expect(await planMoney(env)).toEqual({ priceUsd: null, keepUsd: null });
    await setPlanMoney(env);
    expect(await planMoney(env)).toEqual({ priceUsd: 4321, keepUsd: 1234 });
    await expect(env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value, set_by) VALUES ('sponsor_plans', 'x', 'test')").run()).rejects.toThrow(/TLC_UNKNOWN_SETTING/);
  });

  it("refuses on the page to mark a third evening agreed, and changes no other deal while refusing", async () => {
    await deal("a", "2027-01", "Wearable", "AGREED");
    await deal("b", "2027-02", "Coffee brand", "AGREED");
    await deal("c", "2027-03", "Frontier model", "WAITING_ON_OWNERS");
    await deal("e", "2027-03", "Frontier model", "PROSPECT");
    expect(await signingRefusalFor(env, "c")).toMatch(/2 evenings are already sold/);
    const res = await move("c", "AGREED");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "sponsor_limit" });
    expect(await stageOf("c")).toBe("WAITING_ON_OWNERS");
    expect(await stageOf("e")).toBe("PROSPECT");
  });

  it("lets the page mark a second evening agreed", async () => {
    await deal("a", "2027-01", "Wearable", "AGREED");
    await deal("c", "2027-02", "Coffee brand", "WAITING_ON_OWNERS");
    const res = await move("c", "AGREED");
    expect(res.status).toBe(200);
    expect(await stageOf("c")).toBe("AGREED");
  });
});
