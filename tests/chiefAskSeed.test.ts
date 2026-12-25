/**
 * WALKER'S TWO SEEDED ASKS (25 Dec 2026). Her words: "he needs to nudge scooter to get started on that after the new
 * year if he hasnt asked for help". The seed runs against the real schema and the real reminder pass.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { runChiefAskReminders } from "../src/worker/services/chiefAskReminders";
import { PARTNERS } from "../src/shared/registry/partners";
import type { Env } from "../src/worker/env";
// @ts-expect-error a plain script, run by node
import { seedChiefAsks } from "../scripts/ops/seed-chief-asks.mjs";

const SEQUOIA = PARTNERS.find((p) => p.firstName === "Sequoia")!.email!;
const SCOOTER = PARTNERS.find((p) => p.firstName === "Scooter")!.email!;

let t: TestDb;
let env: Env;
const run = async (q: string) => (await env.WP_OS_DB.prepare(q).all()).results as any[];
const seed = (more: object = {}) => seedChiefAsks({ run, partner: SCOOTER, askedBy: SEQUOIA, apply: true, ...more });
const counts = async () =>
  (await run("SELECT (SELECT COUNT(*) FROM chief_asks) AS asks, (SELECT COUNT(*) FROM work_card WHERE id LIKE 'wc_seed_%') AS cards"))[0];

beforeEach(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, {
    WP_OS_DOCUMENTS: t.docs,
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
  } as Partial<Env>);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await disposeTestDb(t);
});

describe("seeding Walker's open asks", () => {
  it("writes nothing on a dry run", async () => {
    const out = await seed({ apply: false });
    expect(out.ok).toBe(true);
    expect(out.lines.filter((l: string) => l.startsWith("would add"))).toHaveLength(2);
    expect(await counts()).toEqual({ asks: 0, cards: 0 });
  });

  it("adds both as Walker's held cards, once however often it runs", async () => {
    expect((await seed()).added).toHaveLength(2);
    expect((await seed()).added).toHaveLength(0);
    expect(await counts()).toEqual({ asks: 2, cards: 2 });
    const rows = await run("SELECT a.chief, a.partner, a.nudge_from, c.owner_id, c.held_at FROM chief_asks a JOIN work_card c ON c.id = a.work_card_id ORDER BY a.created_at");
    expect(rows.map((r) => [r.chief, r.partner, r.owner_id, Boolean(r.held_at)])).toEqual([
      ["walker", SCOOTER.toLowerCase(), "aie_walker", true],
      ["walker", SCOOTER.toLowerCase(), "aie_walker", true],
    ]);
    expect(rows[0]!.nudge_from).toBe("2027-01-04T15:00:00.000Z");
  });

  it("refuses one address for both people, and says so when an earlier run stored someone else", async () => {
    expect((await seed({ askedBy: SCOOTER })).ok).toBe(false);
    expect(await counts()).toEqual({ asks: 0, cards: 0 });
    await seed();
    const swapped = await seed({ partner: SEQUOIA, askedBy: SCOOTER });
    expect(swapped.ok).toBe(false);
    expect(await counts()).toEqual({ asks: 2, cards: 2 });
  });

  it("is not chased about the Top Barz plan before 9:00 Central on 4 January, and is then", async () => {
    await seed();
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status='ACTIVE' WHERE id IN ('aie_walker','aie_wren')").run();
    const sent: Array<{ to: string; subject: string; text: string }> = [];
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url).includes("api.resend.com")) throw new Error(`unexpected fetch in test: ${String(url)}`);
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string };
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    });
    const read = async () => ({ ok: true as const, detail: "ok", text: JSON.stringify({ stop: false, why: "", first_step: "I drafted the trademark checklist for you; reply go and I start it." }) });
    const remind = (at: string) => runChiefAskReminders(env, { now: new Date(at), read: read as never });
    const topBarz = () => sent.filter((m) => m.subject.includes("Reminder") && `${m.subject} ${m.text}`.includes("Top Barz"));

    // Thursday 31 December: the fund pack (shared the 25th) is due by then, the Top Barz plan is not.
    await remind("2026-12-31T16:00:00.000Z");
    expect(topBarz()).toHaveLength(0);
    expect(sent.filter((m) => m.subject.includes("Reminder") && m.to === SCOOTER.toLowerCase())).toHaveLength(1);
    await remind("2027-01-04T14:59:00.000Z");
    expect(topBarz()).toHaveLength(0);
    await remind("2027-01-04T15:00:00.000Z");
    expect(topBarz().map((m) => m.to)).toEqual([SCOOTER.toLowerCase()]);
  });
});
