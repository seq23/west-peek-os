import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { openAssignmentCard } from "../src/worker/services/dealIntake";
import { EMAILED_TASK_LIMITS } from "../src/shared/intake/partnerAuthority";
import { parseReplyIntent, type ReplyIntentReader } from "../src/worker/services/replyIntent";
import { runPartnerSessionCard } from "../src/worker/services/partnerSession";
import { reportRun } from "../src/worker/ai/subscriptionSeats";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { handleRequest } from "../src/worker/index";
import { brandOffLine, setBrandAskReader } from "../src/worker/services/brandSendAsk";
import { firstRead, replyIntent } from "./helpers/aiShapes";
import { handleInboundEmail } from "../src/worker/effects/inboundEmail";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";
import { employeeSenderAddress } from "../src/shared/registry/employeeMail";
import { seeHeld } from "./helpers/ownerPage";

/**
 * BRAND EMAILS ARE ON BY DEFAULT (owner ruling, 25 Dec 2026). Wren asked her to switch on what she had already ruled on
 * ("Option B: brand emails on"). A chief may not ask that, and a partner's email to Wren can still turn them off.
 */

// No model answers anywhere in this file unless a test says what one replies: the structure check is what runs then.
const model = vi.hoisted(() => ({ says: null as string | null }));
vi.mock("../src/worker/ai/runAi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/worker/ai/runAi")>()),
  runAi: async () => ({ run: model.says === null
    ? { id: "run_none", status: "FAILED", output_text: null, failure_reason: "no model in this test" }
    : { id: "run_model", status: "COMPLETED", output_text: model.says, failure_reason: null } }),
}));

const SEQUOIA = "sequoia@westpeek.ventures";
const MAC = "mac-brand-test";
const REFUSED = "BRAND_EMAILS_ARE_ON_BY_DEFAULT";
// The email Wren sent on 25 Dec 2026, as a session would file it.
const THE_ASK = {
  words: '"March club sponsor: 0 agreed, go/no-go 2027-01-28"',
  why: "Sponsor emails are off and I do not have the authority to turn them on.",
  options: ["yes, name contacts first", "brand emails on"],
};
const OTHER_ASK = { words: "the thing with the Nashville folks", why: "two Nashville threads are open", options: ["the sponsor dinner", "the coffee"] };

let t: TestDb;
let env: Env;
let mail: string[];
seeHeld((n) => mail.push(JSON.stringify({ to: [n.to], subject: n.subject, text: n.text })));
let cards = 0;

const unclear: ReplyIntentReader = async (_env, input) => ({ ...parseReplyIntent(replyIntent({ intent: "CONTINUE", door: "ANSWER", reason: "an ask" }), input.text), aiRunId: null });

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  await t.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren', 'aie_walker')").run();
  await t.db.prepare("UPDATE chief_setting SET value = '0' WHERE chief_id IN ('aie_walker', 'aie_wren') AND key = 'reminders_off'").run();
});
afterAll(async () => disposeTestDb(t));

beforeEach(async () => {
  mail = [];
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      mail.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ id: `re_${mail.length}` }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
  await setSwitch("on");
});
afterEach(() => { model.says = null; setBrandAskReader(null); vi.unstubAllGlobals(); });

async function setSwitch(value: "on" | "off", by = "fu_sequoia_taylor") {
  await t.db.prepare(`INSERT INTO tlc_setting (key, value, set_by, set_at) VALUES ('brand_send', ?1, ?2, '2026-12-25T21:03:00.000Z')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, set_by = excluded.set_by, set_at = excluded.set_at`).bind(value, by).run();
}
const brandSend = () => t.db.prepare("SELECT value, set_by FROM tlc_setting WHERE key = 'brand_send'").first<{ value: string; set_by: string }>();
async function card(id: string) {
  return (await t.db.prepare("SELECT id, title, kind, owner_id, state, COALESCE(work_attempts,0) AS work_attempts, firm_scope, requested_by_email FROM work_card WHERE id = ?1")
    .bind(id).first<{ id: string; title: string; kind: string; owner_id: string; state: string; work_attempts: number; firm_scope: string; requested_by_email: string }>())!;
}
/** A partner emails Wren; the sweep parks the session and the Mac claims it. */
async function emailedWren(body: string): Promise<{ id: string; runId: string }> {
  cards += 1;
  const id = await openAssignmentCard(env, { subject: `Note ${cards}`, partnerAddress: SEQUOIA, chiefOfStaff: "Wren", raw: `${body} (note ${cards})`, limits: EMAILED_TASK_LIMITS, emlKey: null, readWords: unclear });
  await runPartnerSessionCard(env, await card(id));
  const runId = (await t.db.prepare("SELECT current_run_id FROM partner_session WHERE work_card_id = ?1").bind(id).first<string>("current_run_id"))!;
  await t.db.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3, attempt_count = 1 WHERE id = ?1")
    .bind(runId, MAC, new Date().toISOString()).run();
  return { id, runId };
}
/** Her mail through the real inbound door, DKIM-signed as hers, addressed to Wren; then the session it opens. */
async function deliveredToWren(body: string): Promise<{ id: string; runId: string }> {
  const to = employeeSenderAddress("Wren");
  const headers = new Headers({
    from: SEQUOIA, to, subject: "drip campaigns", "message-id": `<${crypto.randomUUID()}@mail.test>`,
    "authentication-results": `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=westpeek-ventures.20251104.gappssmtp.com header.s=20251104; ` +
      `dmarc=none header.from=westpeek.ventures policy.dmarc=none; ` +
      `spf=pass (${TRUSTED_AUTHSERV_ID}: domain of ${SEQUOIA} designates 2607:f8b0:4864:20::f2e as permitted sender) smtp.mailfrom=${SEQUOIA}; arc=none`,
  });
  const head = [...headers].map(([k, v]) => `${k}: ${v}`).join("\r\n");
  const bytes = new TextEncoder().encode(`${head}\r\ncontent-type: text/plain\r\n\r\n${body}`);
  await handleInboundEmail({ from: SEQUOIA, to, headers, raw: new Blob([bytes as unknown as BlobPart]).stream() as never, rawSize: bytes.length }, env);
  const id = (await t.db.prepare("SELECT id FROM work_card WHERE title LIKE '%drip campaigns%' ORDER BY rowid DESC LIMIT 1").first<string>("id"))!;
  await runPartnerSessionCard(env, await card(id));
  const runId = (await t.db.prepare("SELECT current_run_id FROM partner_session WHERE work_card_id = ?1").bind(id).first<string>("current_run_id"))!;
  await t.db.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3, attempt_count = 1 WHERE id = ?1")
    .bind(runId, MAC, new Date().toISOString()).run();
  return { id, runId };
}
async function tool(runId: string, name: string, args: unknown) {
  const response = await handleRequest(new Request("https://test.local/api/subscription-seats/chief-tool", {
    method: "POST", headers: { "x-wpos-dev-user": SUBSCRIPTION_CLAIMER_EMAIL, "content-type": "application/json" },
    body: JSON.stringify({ run_id: runId, attempt_count: 1, device_id: MAC, tool: name, args }),
  }), env);
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}
const question = (ask: typeof THE_ASK) => ({ ...ask, status: "QUESTION" });
async function applied(id: string, runId: string, asks: unknown[]) {
  expect((await reportRun(env, { runId, deviceId: MAC, outputText: JSON.stringify({ phase: "SESSION", status: "ok", asks }) })).accepted).toBe(true);
  return runPartnerSessionCard(env, await card(id));
}
const questionsSent = async (id: string) => (await t.db.prepare("SELECT cause FROM work_card_notice WHERE work_card_id = ?1 AND kind = 'QUESTION'").bind(id).all<{ cause: string }>()).results ?? [];

describe("a chief never asks a partner to turn brand emails on", () => {
  it("save_ask refuses the 25 Dec question and keeps any other question", async () => {
    const { runId } = await emailedWren("How is the March club going?");
    const brand = await tool(runId, "save_ask", question(THE_ASK));
    expect(brand.body).toMatchObject({ ok: false, code: REFUSED });
    expect((await tool(runId, "save_ask", question(OTHER_ASK))).body).toMatchObject({ ok: true });
  });

  it("a report that carries the question anyway sends no question, and says nothing needs asking", async () => {
    const { id, runId } = await emailedWren("Where is the March sponsor?");
    await applied(id, runId, [question(THE_ASK)]);
    expect(await questionsSent(id)).toHaveLength(0);
    expect(mail.join("\n")).not.toContain("brand emails on");
  });

  it("another question in the same report is still sent, without the brand one", async () => {
    const { id, runId } = await emailedWren("Two things about March.");
    await applied(id, runId, [question(THE_ASK), question(OTHER_ASK)]);
    const sent = await questionsSent(id);
    expect(sent).toHaveLength(1);
    expect(mail.join("\n")).toContain("Nashville");
    expect(mail.join("\n")).not.toContain("brand emails on");
  });

  it("tell_partner refuses a note that asks for the switch", async () => {
    const { runId } = await emailedWren("Tell me about the sponsor.");
    const told = await tool(runId, "tell_partner", {
      to: [SEQUOIA], what: "Your call: March club sponsor", summary: "Sponsor emails are off and I do not have the authority to turn them on.",
      points: ["Option A: yes, name contacts first", "Option B: brand emails on"],
    });
    expect(told.body).toMatchObject({ ok: false, code: REFUSED });
    expect(mail).toHaveLength(0);
  });

  it("tell_partner reads the note's Your call section too", async () => {
    const { runId } = await emailedWren("Tell me about the sponsor list.");
    const told = await tool(runId, "tell_partner", { to: [SEQUOIA], what: "March club", summary: "The list is ready.", yourCall: ["Shall I turn brand emails on?"] });
    expect(told.body).toMatchObject({ ok: false, code: REFUSED });
    expect(mail).toHaveLength(0);
    expect(await t.db.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'chief.brand_ask_read_by_words'").first<number>("n"), "no model read it: the word list is on record").toBeGreaterThan(0);
  });

  it("the model's reading decides when one answers: it lets a switch-named message through and stops one with no switch name", async () => {
    const { runId } = await emailedWren("Sponsor question.");
    setBrandAskReader(async () => false);
    expect((await tool(runId, "save_ask", question(THE_ASK))).body).toMatchObject({ ok: true });
    setBrandAskReader(async () => true);
    const worded = { words: "Should sponsors start hearing from us again?", why: "March has none", options: ["go ahead", "hold"] };
    expect((await tool(runId, "save_ask", question(worded))).body).toMatchObject({ ok: false, code: REFUSED });
  });

  it("the live first read is what decides: its answer is used, and a reply that is not the answer falls back", async () => {
    const { runId } = await emailedWren("Sponsor question for the first read.");
    model.says = '{"turns_brand_sending_on": false}';
    expect((await tool(runId, "save_ask", question(THE_ASK))).body).toMatchObject({ ok: true });
    model.says = '{"turns_brand_sending_on": true}';
    const worded = { words: "Should sponsors start hearing from us again?", why: "March has none", options: ["go ahead", "hold"] };
    expect((await tool(runId, "save_ask", question(worded))).body).toMatchObject({ ok: false, code: REFUSED });
    model.says = "I am not sure.";
    expect((await tool(runId, "save_ask", question(THE_ASK))).body).toMatchObject({ ok: false, code: REFUSED });
  });

  it("with no model, a question about turning brand emails OFF, or about which brand, still goes", async () => {
    const { runId } = await emailedWren("Sponsor question, no model.");
    for (const words of ["Should I turn brand emails off for the holidays?", "Which brand should the March sponsor email go to?"]) {
      expect((await tool(runId, "save_ask", question({ words, why: "two readings", options: ["this one", "that one"] }))).body).toMatchObject({ ok: true });
    }
  });

  it("when a partner turned them off, the session says so in one line and still does not ask", async () => {
    await setSwitch("off");
    const { id, runId } = await emailedWren("March sponsor again.");
    const outcome = await applied(id, runId, [question(THE_ASK)]);
    expect(await questionsSent(id)).toHaveLength(0);
    expect(await brandOffLine(env)).toBe("Brand emails are off: switched off by Sequoia Taylor on 2026-12-25.");
    // The ruled question was the only ask: the turn is finished, never counted as a run that got nothing done.
    expect(outcome).toMatchObject({ finished: true, blocked: false });
    expect((await card(id)).state).toBe("DONE");
    // The line is in the answer itself (what a scheduled turn emails), not only beside the ask.
    expect(outcome.detail.split('\n\n{"asks"')[0]).toContain("switched off by Sequoia Taylor");
    expect(outcome.detail).not.toContain("brand emails on");
  });

  it("an unread switch is never called on", async () => {
    const broken = { ...env, WP_OS_DB: { prepare: () => { throw new Error("D1 down"); } } } as unknown as Env;
    expect(await brandOffLine(broken)).toBe("Whether brand emails are on could not be read.");
  });
});

describe("a partner's email to Wren turns the drip campaigns off", () => {
  it("brand_emails off, on a session from her email, writes the switch under her name", async () => {
    const { runId } = await emailedWren("Turn the drip campaigns off.");
    const off = await tool(runId, "brand_emails", { op: "off" });
    expect(off.body).toMatchObject({ ok: true, brand_emails: "off" });
    expect(await brandSend()).toMatchObject({ value: "off", set_by: "fu_sequoia_taylor" });
    const events = await t.db.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'tlc.setting' AND object_id = 'brand_send_off'").first<number>("n");
    expect(events).toBeGreaterThan(0);
    expect((await tool(runId, "brand_emails", { op: "status" })).body).toMatchObject({ brand_emails: "off" });
  });

  it("her email to Wren, through the inbound door, opens a session that can turn them off", async () => {
    model.says = firstRead({ asks: ["Turn the drip campaigns off."] });
    const { id, runId } = await deliveredToWren("Turn the drip campaigns off.");
    expect(await card(id)).toMatchObject({ requested_by_email: SEQUOIA, owner_id: "aie_wren" });
    model.says = null;
    expect((await tool(runId, "brand_emails", { op: "off" })).body).toMatchObject({ ok: true, brand_emails: "off" });
    expect(await brandSend()).toMatchObject({ value: "off", set_by: "fu_sequoia_taylor" });
  });

  it("a scheduled turn, or a card a partner did not ask for, cannot turn them off", async () => {
    const scheduled = await emailedWren("A scheduled look.");
    await t.db.prepare("UPDATE partner_session SET source = 'SCHEDULE' WHERE work_card_id = ?1").bind(scheduled.id).run();
    expect((await tool(scheduled.runId, "brand_emails", { op: "off" })).body).toMatchObject({ ok: false, code: "PARTNER_TASK_REQUIRED" });
    const outsider = await emailedWren("Someone else's note.");
    await t.db.prepare("UPDATE work_card SET requested_by_email = 'someone@example.com' WHERE id = ?1").bind(outsider.id).run();
    expect((await tool(outsider.runId, "brand_emails", { op: "off" })).status).toBeGreaterThanOrEqual(400);
    expect(await brandSend()).toMatchObject({ value: "on" });
  });

  it("there is no way to turn them on", async () => {
    await setSwitch("off");
    const { runId } = await emailedWren("Turn them back on.");
    expect((await tool(runId, "brand_emails", { op: "on" })).status).toBe(400);
    expect(await brandSend()).toMatchObject({ value: "off" });
  });

  it("the session is told the tool exists", () => {
    expect(readFileSync("scripts/duties/partner-session-prompt.md", "utf8")).toContain("brand_emails");
    expect(readFileSync("scripts/duties/partner-session.mjs", "utf8")).toContain("brand_emails");
    expect(readFileSync("scripts/chiefs/workspace-mcp.mjs", "utf8")).toContain('"brand_emails"');
  });
});
