import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { brandMailRefusal } from "../src/worker/services/tlcSendGuard";
import { sendHandsOffReplies } from "../src/worker/services/tlcBrandReply";
import { buildRoundup } from "../src/worker/services/tlcRoundup";
import { teamResults } from "../src/worker/services/chiefTools";
import { WHY_OLD_PLAN } from "../src/worker/services/tlcWords";
import { HANDS_OFF_SETTING } from "../src/shared/tlc/handsOff";

/**
 * THE OLD SPONSOR PLAN IS OUT (owner, 24 Dec 2026). The send guard is asked directly, so each hold is proved on its own
 * and not by another one in front of it. Made-up brands and made-up words only.
 */

let t: TestDb;
let env: Env;
const NOW = new Date("2027-01-12T15:00:00.000Z");
const sql = (q: string, ...args: unknown[]) => env.WP_OS_DB.prepare(q).bind(...args);
const deal = (id: string) => sql("INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, stage, firm_scope) VALUES (?1, 'tlc_2027-03', ?2, 'Pat Example', ?3, 'https://x.example', 'PITCHED', 'west-peek')", id, `Brand ${id}`, `pat@${id}.example`).run();
const words = (id: string, loadedAt = "2027-01-05T00:00:00.000Z") => sql("INSERT INTO tlc_words (deal_id, slot, subject, body, loaded_at) VALUES (?1, 'E1', 'A made-up question', 'A made-up note.', ?2)", id, loadedAt).run();
const refusal = (id: string, text: string, requestId = `eer_${id}`) => brandMailRefusal(env, { id: requestId, destination: `pat@${id}.example`, payload_json: JSON.stringify({ subject: "Hello", text }) }, NOW);
async function reply(id: string, createdAt: string): Promise<string> {
  const requestId = `eer_reply_${id}_${createdAt.slice(0, 4)}`;
  await sql("INSERT INTO external_effect_request (id, effect_type, destination, payload_json, requested_by_type, requested_by_id, created_at) VALUES (?1, 'send_email', ?2, '{}', 'SYSTEM', 'test', ?3)", requestId, `pat@${id}.example`, createdAt).run();
  await sql("INSERT INTO tlc_brand_reply (id, deal_id, brand_message_id, their_subject, their_text, received_at, intent, draft_subject, draft_body, state, effect_request_id) VALUES (?1, ?2, ?1, 's', 't', ?3, 'QUESTION', 's', 'b', 'NOTIFIED', ?1)", requestId, id, createdAt).run();
  return requestId;
}

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  await sql("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token, switch_deadline, go_no_go_date) VALUES ('tlc_2027-03', '2027-03', '2027-03-18', 'EVENING', 'Building with AI', 'a made-up angle', 'TOPIC_READY', '[]', ?1, '2027-02-01', '2027-02-15')", "202703".padEnd(32, "c")).run();
  await sql("INSERT INTO tlc_setting (key, value) VALUES ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  for (const id of ["planned", "plain"]) await deal(id);
});
afterAll(async () => { await disposeTestDb(t); });

// The order matters: the first case runs before any words are loaded.
describe("nothing of the old plan can go", () => {
  it("before the words are loaded, a brand with none is not refused for that, but series wording already is", async () => {
    expect((await refusal("plain", "A made-up note."))?.reason).not.toBe(WHY_OLD_PLAN);
    for (const text of ["Take a series of six evenings.", "A quarterly series is open to you."]) {
      expect(await refusal("plain", text)).toMatchObject({ code: "tlc_not_approved_text", reason: expect.stringMatching(/six-evening series/) });
    }
  });

  it("the old sample sheet, which shows a series of six, does not leave as an attachment", async () => {
    await sql("INSERT INTO tlc_samples (id, deal_id, input_json, state, pdf_name, firm_scope) VALUES ('tsm_1', 'plain', '{}', 'READY', 'Old sheet.pdf', 'west-peek')").run();
    const attach = (filename: string) => brandMailRefusal(env, { id: "eer_sheet", destination: "pat@plain.example", payload_json: JSON.stringify({ subject: "Hello", text: "A made-up note.", attachments: [{ filename }] }) }, NOW);
    expect(await attach("Old sheet.pdf")).toMatchObject({ code: "tlc_not_approved_text", reason: expect.stringMatching(/old sample sheet/) });
    expect((await attach("Something else.pdf"))?.reason ?? "").not.toMatch(/old sample sheet/);
  });

  it("once any words are loaded, a brand with none is refused and a brand with its own is not", async () => {
    await words("planned");
    expect(await refusal("plain", "A made-up note.")).toMatchObject({ code: "tlc_not_approved_text", reason: WHY_OLD_PLAN });
    expect((await refusal("planned", "A made-up note."))?.reason).not.toBe(WHY_OLD_PLAN);
  });

  it("the old you-said-yes pitch is refused even for a brand on the plan", async () => {
    await sql("INSERT INTO tlc_pitch_followup (deal_id, subject, body, state, effect_request_id) VALUES ('planned', 's', 'b', 'HELD', 'eer_pitch')").run();
    expect(await refusal("planned", "A made-up note.", "eer_pitch")).toMatchObject({ reason: WHY_OLD_PLAN });
  });

  it("a reply drafted before the brand's words were loaded is refused; one drafted after is not", async () => {
    const old = await reply("planned", "2026-12-20T00:00:00.000Z");
    expect(await refusal("planned", "A made-up answer.", old)).toMatchObject({ reason: expect.stringMatching(/drafted before the 2027 words/) });
    const fresh = await reply("planned", "2027-01-08T00:00:00.000Z");
    expect((await refusal("planned", "A made-up answer.", fresh))?.reason ?? "").not.toMatch(/drafted before|2027 plan/);
  });

  it("holds, never sends, when the words or the sample sheet cannot be read", async () => {
    const broken = (table: string): Env => ({
      ...env,
      WP_OS_DB: new Proxy(env.WP_OS_DB, {
        get(db, key) {
          if (key !== "prepare") return Reflect.get(db, key).bind(db);
          return (q: string) => { if (q.includes(`FROM ${table}`)) throw new Error("made-up outage"); return db.prepare(q); };
        },
      }),
    });
    const request = (filename: string) => ({ id: "eer_outage", destination: "pat@planned.example", payload_json: JSON.stringify({ subject: "Hello", text: "A made-up note.", attachments: [{ filename }] }) });
    for (const table of ["tlc_words", "tlc_samples"]) {
      expect(await brandMailRefusal(broken(table), request("Old sheet.pdf"), NOW)).toMatchObject({ code: "tlc_sending_held", reason: expect.stringMatching(/cannot be read/) });
    }
  });

  it("nothing replies by itself once the words are loaded", async () => {
    await sql("INSERT INTO tlc_setting (key, value) VALUES (?1, 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value", HANDS_OFF_SETTING).run();
    expect(await sendHandsOffReplies(env, NOW, "west-peek")).toBe("");
  });

  it("the roundup says no old target, pace, backup topic or switch, and an unbooked date is no date", async () => {
    const r = await buildRoundup(env, NOW);
    const all = r.sections.flatMap((s) => s.bullets).join("\n");
    expect(all).toContain("date not set yet (March or later)");
    expect(all).not.toMatch(/of about \d+ brands|a week puts it|Backup topic|Topic switch|March 18/);
    const clubs = (await teamResults(env, NOW)).learningClub.clubs as Array<Record<string, unknown>>;
    expect(clubs.find((c) => c.month === "2027-03")).toMatchObject({ event_date: null, planned_date: "2027-03-18", go_no_go_date: "2027-02-15" });
  });
});
