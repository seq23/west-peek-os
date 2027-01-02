import { askMarks } from "./helpers/aiShapes";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { mergeCard } from "../src/worker/services/mergeCards";
import { cardReading } from "../src/worker/services/askReading";
import { asksAtDone, type SeatRead } from "../src/worker/services/partnerUnderstood";
import { jobAsClaimed, parkPhase, readWebPropertyChange, type WebPropertyChangeCard } from "../src/worker/services/webPropertyChange";
import { privateProof } from "../scripts/lib/private-proof.mjs";

/** #984 re-check, 1 Jan 2027: what a merge must leave true on the surviving job. Made-up words. */
const SCOOTER = "scooter@westpeek.ventures";
let t: TestDb;
let env: Env;
beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});
const card = (id: string, access: string | null = null) =>
  env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, state, priority, privacy_label, firm_scope, owner_type, owner_id, created_by, created_at, updated_at, requested_by_email) VALUES (?1, 'Supper page', 'IN_PROGRESS', 'NORMAL', 'INTERNAL', 'west-peek', 'AI', 'aie_porter', 'test', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z', ?2)").bind(id, SCOOTER).run()
    .then(() => (access ? env.WP_OS_DB.prepare("UPDATE work_card SET model_access = ?2 WHERE id = ?1").bind(id, access).run() : undefined));
const mail = async (id: string, cardId: string, brief: unknown) => {
  await env.WP_OS_DB.prepare("INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, subject, received_at, bytes, work_card_id, firm_scope) VALUES (?1, ?1, ?1, ?2, 'os@joinwestpeek.com', 'x', '2026-12-30T08:00:00Z', 1, ?3, 'west-peek')").bind(id, SCOOTER, cardId).run();
  await env.WP_OS_DB.prepare("INSERT INTO partner_understood (inbound_message_id, work_card_id, partner_email, firm_scope, brief_json) VALUES (?1, ?2, ?3, 'west-peek', ?4)").bind(id, cardId, SCOOTER, JSON.stringify(brief)).run();
};

describe("a merge keeps the surviving job's rules", () => {
  it("P1 a typed job's privacy sentence survives an emailed job being merged in", async () => {
    await card("wc_typed");
    await card("wc_mail");
    const typed = "Use the budget sheet to decide the sizes. That sheet is for the two of us only, never copy it.";
    const reader: SeatRead = async () => ({ ok: true, detail: "", reader: "CLAUDE", text: JSON.stringify({ privacy: "That sheet is for the two of us only, never copy it.", live: "unstated" }) });
    const c = { id: "wc_typed", firm_scope: "west-peek" };
    const before = await cardReading(env, c, [typed], reader);
    await mail("inm_p1", "wc_mail", { words: "Make the footer green.", reading: { privacy: null, live: "unstated" } });
    expect((await mergeCard(env, { fromCardId: "wc_mail", intoCardId: "wc_typed", actor: "fu_scooter_taylor" })).ok).toBe(true);
    const after = await cardReading(env, c, [typed], reader);
    expect(after).toEqual(before);
  });

  it("P2 a job he wants previewed first is not turned to go_live by a merged job", async () => {
    await card("wc_prev");
    await card("wc_go");
    await mail("inm_p2a", "wc_prev", { words: "Show me first.", reading: { privacy: null, live: "preview_only" } });
    await mail("inm_p2b", "wc_go", { words: "Publish the logo.", reading: { privacy: null, live: "go_live" } });
    await mergeCard(env, { fromCardId: "wc_go", intoCardId: "wc_prev", actor: "fu_scooter_taylor" });
    const after = await cardReading(env, { id: "wc_prev", firm_scope: "west-peek" }, ["x"]);
    expect(after).toMatchObject({ live: "preview_only" });
  });

  it("P3 words from a private job merged into an open one are still a confidential read", async () => {
    await card("wc_priv", "PRIVATE_MODEL_ONLY");
    await card("wc_open");
    await env.WP_OS_DB.prepare("UPDATE work_card SET model_access = 'PUBLIC_MODEL_APPROVED' WHERE id = 'wc_open'").run().catch(() => undefined);
    await mail("inm_p3", "wc_priv", { words: "Write to the person on that form." });
    await env.WP_OS_DB.prepare("INSERT INTO partner_ask (id, work_card_id, inbound_message_id, seq, words, firm_scope) VALUES ('pa_p3', 'wc_priv', 'inm_p3', 1, 'Write to the person', 'west-peek')").run();
    await mergeCard(env, { fromCardId: "wc_priv", intoCardId: "wc_open", actor: "fu_scooter_taylor" });
    let conf: unknown = "no read";
    await asksAtDone(env, { id: "wc_open", title: "x", owner_id: "aie_porter", firm_scope: "west-peek", requested_by_email: SCOOTER }, "Wrote.", async (_e, i) => {
      conf = i.confidential;
      return { ok: true, detail: "", text: askMarks([{ number: 1, status: "DONE", why: "written" }]) };
    });
    expect(conf).toBe(true);
  });

  it("P4 the queued job says a privacy sentence was carried, so the Mac asks no file of it", async () => {
    await card("wc_kept");
    await card("wc_gone");
    await mail("inm_p4a", "wc_kept", { words: "Make the footer green.", reading: { privacy: null, live: "unstated" } });
    await mail("inm_p4b", "wc_gone", { words: "Sizes are in the sheet.", reading: { privacy: "The sheet is for the two of us only.", live: "unstated" } });
    await env.WP_OS_DB.prepare("INSERT INTO web_property_change (work_card_id, target_repo, ask, firm_scope) VALUES ('wc_kept', 'join-west-peek-main', 'Make the footer green.', 'west-peek')").run();
    await mergeCard(env, { fromCardId: "wc_gone", intoCardId: "wc_kept", actor: "fu_scooter_taylor" });
    const kept = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = 'wc_kept'").first<WebPropertyChangeCard>())!;
    const parked = await parkPhase(env, kept, (await readWebPropertyChange(env, "wc_kept"))!, "PLAN", {});
    expect(parked).toMatchObject({ parked: true });
    const job = await env.WP_OS_DB.prepare("SELECT job_json FROM subscription_seat_run WHERE work_card_id = 'wc_kept'").first<{ job_json: string }>();
    expect(JSON.parse(job!.job_json).reading).toEqual({ privacy: "The sheet is for the two of us only.", live: "unstated", carried: true });
    // The build after the merge: the sheet stayed in the merged job's folder, so the kept build is not stopped over it.
    expect(privateProof({ reading: JSON.parse(job!.job_json).reading, paths: ["01-site/Site brief.txt"], docs: [], diff: "" })).toMatchObject({ ok: true });
  });

  it("P5 files merged in while the job waits go out marked, with the sentence that covers them", async () => {
    await card("wc_wait");
    await card("wc_late");
    await mail("inm_p5a", "wc_wait", { words: "Make the footer green.", reading: { privacy: null, live: "unstated" } });
    const file = (id: string, cardId: string, name: string, eml: string) => env.WP_OS_DB.prepare("INSERT INTO request_attachment (id, work_card_id, filename, media_type, bytes, eml_key) VALUES (?1, ?2, ?3, 'text/plain', 9, ?4)").bind(id, cardId, name, eml).run();
    await file("att_own", "wc_wait", "logo.png", "eml_own");
    await file("att_twin", "wc_wait", "shared.txt", "eml_twin");
    await env.WP_OS_DB.prepare("INSERT INTO web_property_change (work_card_id, target_repo, ask, firm_scope) VALUES ('wc_wait', 'join-west-peek-main', 'Make the footer green.', 'west-peek')").run();
    const kept = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = 'wc_wait'").first<WebPropertyChangeCard>())!;
    expect(await parkPhase(env, kept, (await readWebPropertyChange(env, "wc_wait"))!, "PLAN", {})).toMatchObject({ parked: true });

    await mail("inm_p5b", "wc_late", { words: "The budget is attached.", reading: { privacy: "The attached budget is for the two of us only.", live: "unstated" } });
    await file("att_new", "wc_late", "Dinner budget.txt", "eml_new");
    await file("att_twin2", "wc_late", "shared.txt", "eml_twin");
    expect((await mergeCard(env, { fromCardId: "wc_late", intoCardId: "wc_wait", actor: "fu_scooter_taylor" })).ok).toBe(true);

    const run = (await env.WP_OS_DB.prepare("SELECT * FROM subscription_seat_run WHERE work_card_id = 'wc_wait'").first<Parameters<typeof jobAsClaimed>[1]>())!;
    const job = JSON.parse((await jobAsClaimed(env, run))!) as { attachments: Array<{ filename: string; merged?: boolean }>; reading: unknown; constraints?: string[]; private_model_only?: boolean };
    expect(Object.fromEntries(job.attachments.map((a) => [a.filename, a.merged === true]))).toEqual({ "logo.png": false, "shared.txt": true, "Dinner budget.txt": true });
    expect(job.reading).toEqual({ privacy: "The attached budget is for the two of us only.", live: "unstated", carried: true });
    expect(job.private_model_only).toBe(true);
    expect(job.constraints?.filter((c) => c.includes("two of us only"))).toHaveLength(1);
  });
});
