import { askMarks } from "./helpers/aiShapes";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { asksAtDone, maskedFreeRead, type SeatRead } from "../src/worker/services/partnerUnderstood";
import { buildItemsLedger } from "../src/worker/services/webPropertyChange";

/**
 * THE FINAL REPLY MARKS EACH ASK AGAINST EVERY BUILD, NOT ONLY THE LAST REPORT (19 Nov 2026, wc_c548d043). Scooter's
 * "Live" email listed 28 asks as "Not done" — the menu order, the 15% logo, "Turnkey production services" — that earlier
 * builds had done and previewed, because the marking read saw only the LAND report (merge + live links).
 */
let t: TestDb;
let env: Env;
const CARD = "wc_ledger_1";

async function run(id: string, at: string, output: Record<string, unknown>) {
  await env.WP_OS_DB.prepare(
    "INSERT INTO subscription_seat_run (id, seat, purpose, prompt, model_access, work_card_id, firm_scope, status, run_kind, output_text, created_at, reported_at, updated_at) VALUES (?1, 'claude_code', 'Porter: BUILD', 'p', 'PUBLIC_MODEL_APPROVED', ?2, 'west-peek', 'REPORTED', 'LOCAL_JOB', ?3, ?4, ?4, ?4)",
  )
    .bind(id, CARD, JSON.stringify(output), at)
    .run();
}

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  await run("ccr_b1", "2026-11-17T02:50:00.000Z", { phase: "BUILD", status: "ok", items: [{ item: "Make the WP logo about 15% smaller", state: "done", done_when: [{ check: "logo", met: true, note: "logo is 85% of before on the preview" }] }, { item: "Reorder the top menu", state: "partial" }] });
  await run("ccr_b2", "2026-11-18T23:30:00.000Z", { phase: "BUILD", status: "ok", items: [{ item: "Reorder the top menu", state: "done" }] });
  await run("ccr_l1", "2026-11-19T12:36:00.000Z", { phase: "LAND", status: "ok", merge_sha: "abc", items: [{ item: "land it", state: "done" }] });
});
afterAll(async () => disposeTestDb(t));

describe("the DONE marking reads every build's item ledger", () => {
  it("lists each item once with its newest state, builds only, and returns null for a job with no build", async () => {
    const ledger = (await buildItemsLedger(env, CARD))!;
    expect(ledger).toMatch(/DONE: Make the WP logo about 15% smaller \(logo is 85%/);
    expect(ledger).toMatch(/2026-11-18 DONE: Reorder the top menu/);
    expect(ledger, "an older state of the same item is not repeated").not.toMatch(/PARTIAL: Reorder the top menu/);
    expect(ledger, "a LAND's items are the final report's, not the ledger's").not.toMatch(/land it/);
    expect(await buildItemsLedger(env, "wc_no_builds")).toBeNull();
  });

  it("an ask an earlier build did reaches the marking read beside the final report", async () => {
    await env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, state, priority, privacy_label, firm_scope, owner_type, owner_id, created_by, created_at, updated_at, requested_by_email, kind) VALUES (?1, 'Site', 'IN_PROGRESS', 'NORMAL', 'INTERNAL', 'west-peek', 'AI', 'aie_porter', 'test', '2026-11-17', '2026-11-19', 'scooter@westpeek.ventures', 'WEB_PROPERTY_CHANGE')").bind(CARD).run();
    await env.WP_OS_DB.prepare("INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, subject, received_at, bytes, work_card_id, firm_scope) VALUES ('inm_1', '<inm_1@test>', 'inbound/inm_1.eml', 'scooter@westpeek.ventures', 'os@joinwestpeek.com', 'Re: preview', '2026-11-17T00:00:00.000Z', 10, ?1, 'west-peek')").bind(CARD).run();
    await env.WP_OS_DB.prepare("INSERT INTO partner_ask (id, work_card_id, inbound_message_id, seq, words, firm_scope) VALUES ('pa_1', ?1, 'inm_1', 1, 'Make the WP logo about 15% smaller.', 'west-peek')").bind(CARD).run();
    let prompt = "";
    const read: SeatRead = async (_e, input) => {
      prompt = input.prompt;
      return { ok: true, detail: "", text: /15% smaller \(logo is 85%/.test(input.prompt) ? askMarks([{ number: 1, status: "DONE", why: "the logo build" }]) : askMarks([{ number: 1, status: "NOT_DONE", why: "not in the report" }]) };
    };
    const card = (await env.WP_OS_DB.prepare("SELECT id, title, owner_id, firm_scope, requested_by_email FROM work_card WHERE id = ?1").bind(CARD).first<{ id: string; title: string; owner_id: string; firm_scope: string; requested_by_email: string }>())!;
    const ledger = await buildItemsLedger(env, CARD);
    const out = await asksAtDone(env, card, `Merged abc; LIVE_LINKS OK.\n\n${ledger}`, read);
    expect(prompt).toMatch(/Every build on this job/);
    expect(out.ok && out.section?.bullets[0]).toMatch(/^Done: /);
  });
});

/**
 * HIS WHOLE EMAIL JUDGES "DONE" (1 Jan 2027). The numbered ask had lost "unless legal says no", and the runner's own
 * report said DONE: both would have told him it was done. Made-up words.
 */
describe("the DONE marking reads his email word for word beside the numbered asks", () => {
  const HIS = "Please publish the fall supper page unless legal says no. Larkspur Lantern Holdings is hosting.";
  const ASK = "Publish the fall supper page.";
  const REPORT = `Published the page.\n{"asks":[{"words":"${ASK}","status":"DONE","why":"it is published"}]}`;
  const seed = async (card: string, n: number) => {
    await env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, state, priority, privacy_label, firm_scope, owner_type, owner_id, created_by, created_at, updated_at, requested_by_email) VALUES (?1, 'Supper page', 'IN_PROGRESS', 'normal', 'INTERNAL', 'west-peek', 'AI', 'aie_porter', 'test', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z', 'scooter@westpeek.ventures')").bind(card).run();
    await env.WP_OS_DB.prepare("INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, subject, received_at, bytes, work_card_id, firm_scope) VALUES (?1, ?1, ?1, 'scooter@westpeek.ventures', 'os@joinwestpeek.com', 'Supper page', '2026-12-30T00:00:00Z', 10, ?2, 'west-peek')").bind(`inm_w${n}`, card).run();
    await env.WP_OS_DB.prepare("INSERT INTO partner_understood (inbound_message_id, work_card_id, partner_email, firm_scope, brief_json) VALUES (?1, ?2, 'scooter@westpeek.ventures', 'west-peek', ?3)").bind(`inm_w${n}`, card, JSON.stringify({ words: HIS })).run();
    await env.WP_OS_DB.prepare("INSERT INTO partner_ask (id, work_card_id, inbound_message_id, seq, words, firm_scope) VALUES (?1, ?2, ?3, 1, ?4, 'west-peek')").bind(`pa_w${n}`, card, `inm_w${n}`, ASK).run();
    return { id: card, title: "Supper page", owner_id: "aie_porter", firm_scope: "west-peek", requested_by_email: "scooter@westpeek.ventures" };
  };
  /** Stands in for the model: it can only hold the condition against the report if it was given his words. */
  const judge = (input: { prompt: string }) =>
    /unless legal says no/.test(input.prompt) && !/legal (agreed|said yes)/i.test(input.prompt.split("Report:")[1] ?? "")
      ? askMarks([{ number: 1, status: "NOT_DONE", why: "nothing shows legal was asked" }])
      : askMarks([{ number: 1, status: "DONE", why: "the report says published" }]);

  it("a condition the numbered ask lost is not marked done, even when the runner's own report says DONE", async () => {
    let prompt = "";
    const read: SeatRead = async (_e, input) => {
      prompt = input.prompt;
      return { ok: true, detail: "", text: judge(input) };
    };
    const out = await asksAtDone(env, await seed("wc_words_1", 1), REPORT, read);
    expect(prompt).toContain(HIS);
    expect(prompt).toContain("Say DONE only when the report shows it was done with every condition");
    expect(out.ok && out.section?.bullets).toEqual([expect.stringMatching(/^Not done: .*legal/)]);
  });

  it("his email reaches a free lane with every name masked", async () => {
    await env.WP_OS_DB.prepare("INSERT INTO budget_policy (id,firm_scope,cost_mode,privacy_mode,daily_cap_usd,per_run_cap_usd,honours_pins,prefers_frontier,spend_lever,defer_non_critical,set_by) VALUES ('bp_words','west-peek','NORMAL','FRONTIER',500,500,1,0,'FREE_ONLY',0,'fu_sequoia_taylor')").run();
    await env.WP_OS_DB.prepare("INSERT INTO lp_record (id, legal_name, lp_type, status, created_by) VALUES ('lpr_words', 'Larkspur Lantern Holdings', 'FAMILY_OFFICE', 'COMMITTED', 'test')").run();
    const ai = { run: async (_m: string, input: unknown) => ((sent = JSON.stringify(input)), { response: askMarks([{ number: 1, status: "NOT_DONE", why: "no legal answer" }]) }) };
    let sent = "";
    const free = makeTestEnv(t.db, { AI: ai as unknown as Env["AI"], WP_OS_CHIEF_WORKERS_AI_FREE_ONLY: "true" } as Partial<Env>);
    let read = false;
    await asksAtDone(env, await seed("wc_words_2", 2), "Published the page.", async (_e, input) => {
      const out = await maskedFreeRead(free, input, "workers_ai");
      read = out.ok;
      return out;
    });
    expect(read).toBe(true);
    expect(sent).toContain("unless legal says no");
    expect(sent).toContain("[Investor A]");
    expect(sent).not.toMatch(/Larkspur/i);
  });
});
