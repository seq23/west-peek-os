/**
 * A held email is work owed and not done, so it reaches Wren's daily check; a stop a partner chose is off, not
 * failed; and an approval for words that have since changed is withdrawn so it cannot release them.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/worker/env";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { DRIP_DEPS } from "./helpers/tlcSamplesPdf";
import { contactsAreChecked } from "./helpers/namedContacts";
import { runDrip, contentHashes, ensureRollingEvents, fileDraft } from "../src/worker/services/learningClub";
import { brandMailRefusal } from "../src/worker/services/tlcSendGuard";
import { FOLLOW_UPS_OFF } from "../src/shared/tlc/learningClub";
import { runJob } from "../src/worker/services/jobs";
import { prepareSupervision } from "../src/worker/services/supervision";
import { tellSendPause } from "../src/worker/services/tlcSendPause";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));

let t: TestDb;
let env: Env;
const realFetch = globalThis.fetch;
const sends: string[] = [];
const NOW = new Date("2026-11-05T15:00:00.000Z");
const ACTOR = { type: "HUMAN" as const, firmUserId: "fu_sequoia_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] };

const setting = (key: string, value: string) => env.WP_OS_DB.prepare("INSERT OR REPLACE INTO tlc_setting (key, value, set_by) VALUES (?1, ?2, 'test')").bind(key, value).run();
const approve = async () => {
  const h = await contentHashes(env);
  await setting("pitch_approved_hash", h.pitch);
  await setting("playbook_approved_hash", h.playbook);
};
// A deal that is due, with its address already checked: a first email is only drafted to a checked address.
const deal = async (id: string, brand: string) => {
  const email = `pat@${brand.toLowerCase().replace(/[^a-z]/g, "")}.example`;
  await env.WP_OS_DB.prepare("INSERT INTO tlc_address_check (email, result, source, checked_at) VALUES (?1, 'valid', 'neverbounce', ?2)").bind(email, NOW.toISOString()).run();
  await env.WP_OS_DB.prepare(
    `INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, why_fit, stage, drip_step, next_send_at, firm_scope)
     VALUES (?1, 'tlc_2027-01', ?2, 'Pat Lee', ?3, 'https://example.com/team', 'they run small evenings', 'PROSPECT', 0, '2026-11-05T14:00:00.000Z', 'west-peek')`,
  ).bind(id, brand, email).run();
};
const lastRun = async () => {
  const row = await env.WP_OS_DB.prepare("SELECT work_json FROM job_run WHERE job_id IN (SELECT id FROM scheduled_job WHERE job_key = 'tlc_drip') ORDER BY started_at DESC, rowid DESC LIMIT 1").first<{ work_json: string }>();
  return JSON.parse(row!.work_json) as { owed: number; done: number; off?: boolean };
};
const wrenReads = async () => (await prepareSupervision(env, "aie_wren", "west-peek", NOW)).text;
// Wren's list names a job by what it is called, not by its key.
const DRIP_JOB = "The Learning Club: drip every half hour (Wynn)";

beforeAll(async () => {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("resend.com")) { sends.push(url); return new Response(JSON.stringify({ id: `re_${sends.length}` }), { status: 200 }); }
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  t = await createTestDb();
  env = makeTestEnv(t.db, { RESEND_API_KEY: "re_test" } as Partial<Env>);
  await contactsAreChecked(t.db);
  await ensureRollingEvents(env, NOW);
  await env.WP_OS_DB.prepare("UPDATE tlc_event SET status = 'TOPIC_READY', stage = 'SPONSOR_SEARCH', topic = 'Build Your Own AI Agent', angle = 'A hands-on evening.' WHERE id = 'tlc_2027-01'").run();
  await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')").run();
  await setting("brand_send", "on");
  await approve();
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await disposeTestDb(t);
});

describe("a held email is owed and not done", () => {
  it("the changed words hold the due email, and Wren's daily check lists the drip job", async () => {
    await deal("tld_heldco", "Held Co");
    await env.WP_OS_DB.prepare("UPDATE tlc_event SET angle = 'A different evening' WHERE id = 'tlc_2027-01'").run();
    expect(await wrenReads()).not.toContain(`NOT WORKING: ${DRIP_JOB}`);
    await runJob(env, ACTOR, "tlc_drip", { trigger: "SCHEDULED", now: NOW });
    const work = await lastRun();
    expect(work.off).toBeFalsy();
    expect(work.done).toBe(0);
    expect(work.owed).toBeGreaterThan(0);
    expect(sends).toHaveLength(0);
    expect(await wrenReads()).toContain(`NOT WORKING: ${DRIP_JOB}. 0 of 1 done`);
  });
});

describe("a follow-up queued before the retirement", () => {
  it("is refused at the send and taken back by the next drip pass", async () => {
    await approve();
    await deal("tld_queuedco", "Queued Co");
    await env.WP_OS_DB.prepare("UPDATE tlc_deal SET drip_step = 1, next_send_at = NULL WHERE id = 'tld_queuedco'").run();
    await fileDraft(env, { id: "tld_queuedco", brand: "Queued Co", contact_email: "pat@queuedco.example", drip_step: 1 }, { subject: "Queued Co + a small room", text: "Hi Pat,\n\nOld words." }, "west-peek", null, [],
      // Its first email is on a conversation in her mailbox, as any queued follow-up's was.
      async () => ({ threadId: "th_queuedco", messageId: "first@mail.gmail.example", subject: "Queued Co + a small room", references: [] }));
    const row = async () => (await env.WP_OS_DB.prepare("SELECT m.held_reason, c.state AS card, r.id, r.destination, r.payload_json, r.state AS request FROM tlc_drip_message m JOIN external_effect_request r ON r.id = m.effect_request_id JOIN approval_card c ON c.id = m.approval_card_id WHERE m.deal_id = 'tld_queuedco'").first<{ held_reason: string | null; card: string; id: string; destination: string; payload_json: string; request: string }>())!;
    expect(await brandMailRefusal(env, await row(), NOW)).toMatchObject({ code: "tlc_not_approved_text", reason: FOLLOW_UPS_OFF });
    await runDrip(env, NOW, "west-peek", DRIP_DEPS);
    const after = await row();
    expect(after).toMatchObject({ card: "rejected", request: "DENIED" });
    expect(after.held_reason).toMatch(/^RETIRED/);
  });
});

describe("approval for words since replaced", () => {
  it("is withdrawn: the card is rejected and the send request denied", async () => {
    await approve();
    await deal("tld_oldco", "Old Words Co");
    const pass = await runDrip(env, NOW, "west-peek", DRIP_DEPS);
    const drafted = async () => (await env.WP_OS_DB.prepare("SELECT m.state, m.held_reason, c.state AS card, r.state AS request FROM tlc_drip_message m JOIN external_effect_request r ON r.id = m.effect_request_id JOIN approval_card c ON c.id = m.approval_card_id WHERE m.deal_id = 'tld_oldco' AND m.step = 0").first<{ state: string; held_reason: string | null; card: string; request: string }>())!;
    expect((await drafted())?.state, JSON.stringify(pass)).toBe("AWAITING_APPROVAL");
    await env.WP_OS_DB.prepare("UPDATE tlc_event SET angle = 'A third evening' WHERE id = 'tlc_2027-01'").run();
    await runDrip(env, new Date(NOW.getTime() + 60_000), "west-peek", DRIP_DEPS);
    const after = await drafted();
    expect(after).toMatchObject({ state: "HELD", card: "rejected", request: "DENIED" });
    // The same pass rewrites the held first email, so the row says what a partner has to do now.
    expect(after.held_reason).toMatch(/pitch changed after it was approved/);
    // Approving the new words brings the brand back on a new card: a withdrawal loses no brand.
    await approve();
    await runDrip(env, new Date(NOW.getTime() + 120_000), "west-peek", DRIP_DEPS);
    const redrafted = await drafted();
    expect(redrafted.state).toBe("AWAITING_APPROVAL");
    expect(redrafted.card).not.toBe("rejected");
    expect(redrafted.request).not.toBe("DENIED");
    expect(sends).toHaveLength(0);
  });
});

describe("sending turned off by a partner", () => {
  it("is off, not failed: nothing owed, nothing listed, no pause notice", async () => {
    await env.WP_OS_DB.prepare("DELETE FROM job_run WHERE job_id IN (SELECT id FROM scheduled_job WHERE job_key = 'tlc_drip')").run();
    await setting("brand_send", "off");
    await runJob(env, ACTOR, "tlc_drip", { trigger: "SCHEDULED", now: NOW });
    expect(await lastRun()).toMatchObject({ owed: 0, done: 0, off: true });
    // An earlier failing line may be reported once as dropped because it was switched off; it is never a failure.
    expect(await wrenReads()).not.toContain(`NOT WORKING: ${DRIP_JOB}`);
    sends.length = 0;
    await env.WP_OS_DB.prepare("UPDATE tlc_event SET angle = 'A fourth evening' WHERE id = 'tlc_2027-01'").run();
    // A notice already up from before the switch was turned off is taken down, not left standing.
    await setting("send_pause_raised", "TLP-TEST000");
    await tellSendPause(env, NOW, "west-peek", { open: false });
    expect(await env.WP_OS_DB.prepare("SELECT value FROM tlc_setting WHERE key = 'send_pause_raised' AND value IS NOT NULL AND value <> ''").first()).toBeNull();
    expect(await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'tlc.send_paused' AND json_extract(payload_json,'$.cleared') = 1").first()).toEqual({ n: 1 });
    expect(sends).toHaveLength(0);
    expect(await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'tlc.send_paused' AND json_extract(payload_json,'$.cleared') = 0").first()).toEqual({ n: 0 });
  });
});
