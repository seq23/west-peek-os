import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { resurfaceStaleBlocks } from "../src/worker/services/blocks";
import { remindRequesterByEmail } from "../src/worker/services/webPropertyChange";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { reportRun } from "../src/worker/ai/subscriptionSeats";
import { handleRequest } from "../src/worker/index";
import { runPartnerSessionCard } from "../src/worker/services/partnerSession";
import { ringChiefs } from "../src/worker/services/workSweep";

/**
 * A BLOCK REMINDER REACHES AN EMAILED REQUESTER BY EMAIL (9 Oct 2026).
 *
 * Production, 9 Oct 2026: wc_cdc33590 and wc_739461bd — both asked for by Scooter by email, both
 * blocked on him — rang "Still waiting on you" into the in-app notice centre only (IN_APP DELIVERED,
 * PUSH UNAVAILABLE, no email_thread row). Scooter works by email alone, so the reminder never
 * reached him. What is proven here:
 *
 *   (a) a due reminder on a card blocked on its PREVIEW sends ONE email to Scooter, on the card's
 *       own thread, recorded in work_card_notice with cause `nag:1`, carrying the card's
 *       block_needed (its preview link) and the in-app notice still rings;
 *   (b) the same nag handed over again sends nothing;
 *   (c) a blocked card nobody asked for by email sends no email and still gets its in-app notice.
 */

let t: TestDb;
let env: Env;
const sent: Array<{ to: string; subject: string; text: string; headers: Record<string, string> }> = [];

const SCOOTER = "scooter@westpeek.ventures";
const CARD = "wc_block_nag_email";
const BARE = "wc_block_nag_no_requester";
// D8 has its own cards: an in-app notice outlives its card, so a reused id would count an earlier test's ring.
const D8_CLOSED = "wc_d8_closed";
const D8_MERGED = "wc_d8_merged";
const D8_UNREAD = "wc_d8_unread";
const ROOT_TOKEN = `wpt_${"d".repeat(32)}`;
const PREVIEW = "https://work-wpc-test.topbarz-voting.pages.dev";
const NOW = new Date("2026-10-09T20:00:00.000Z");

async function seedBlocked(id: string, requestedBy: string | null): Promise<void> {
  await env.WP_OS_DB.prepare(
    `INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, created_by, kind, requested_by_email,
                            block_who, block_needed, block_reason, block_stopped, block_trying, block_actions_json, blocked_at, block_nag_at, block_nags, created_at)
     VALUES (?1, 'Change topbarz-voting: the voting page', 'x', 'AI', 'aie_porter', 'BLOCKED', 'NORMAL', 'INTERNAL', 'west-peek', 'test', 'WEB_PROPERTY_CHANGE', ?2,
             'SCOOTER', ?3, 'a_question_for_you', 'the preview', 'the voting page', '[{"key":"ANSWER","label":"Answer"}]', '2026-10-07T20:00:00.000Z', '2026-10-08T20:00:00.000Z', 0, '2026-10-07T19:00:00.000Z')`,
  )
    .bind(id, requestedBy, `PREVIEW READY. Look at it here: ${PREVIEW}\nReply "approved" to land it.`)
    .run();
  await env.WP_OS_DB.prepare(
    `INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase, pr_url, branch, check_state, check_green_at, preview_url, publish_ready, preview_only)
     VALUES (?1, 'topbarz-voting', 'topbarz-voting.pages.dev', 'the voting page', 'BUILD', 'https://github.com/seq23/topbarz-voting/pull/9', 'work/wpc-test', 'GREEN', '2026-10-07T19:59:00.000Z', ?2, 0, 1)`,
  )
    .bind(id, PREVIEW)
    .run();
}

async function notices(id: string): Promise<Array<{ kind: string; cause: string; sent: number; sent_to: string }>> {
  return ((await env.WP_OS_DB.prepare("SELECT kind, cause, sent, sent_to FROM work_card_notice WHERE work_card_id = ?1 AND cause LIKE 'nag:%'").bind(id).all<never>()).results ?? []) as never;
}

async function inApp(id: string): Promise<number> {
  return (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM notification WHERE dedupe_key = ?1").bind(`work_card:${id}:block_nag:1`).first<{ n: number }>())?.n ?? 0;
}

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
  } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string; headers?: Record<string, string> };
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text, headers: body.headers ?? {} });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    if (String(url).startsWith("https://api.github.com/repos/seq23/topbarz-voting/pulls/")) {
      return pull ? new Response(JSON.stringify(pull), { status: 200 }) : new Response("rate limited", { status: 403 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_porter'").run();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

/** The card's pull request as GitHub answers for it; null is a GitHub that cannot be read. */
let pull: { state: string; merged_at?: string | null } | null = { state: "open" };

beforeEach(async () => {
  sent.length = 0;
  pull = { state: "open" };
  for (const id of [CARD, BARE, D8_CLOSED, D8_MERGED, D8_UNREAD]) {
    await env.WP_OS_DB.prepare("DELETE FROM work_card_notice WHERE work_card_id = ?1").bind(id).run();
    await env.WP_OS_DB.prepare("DELETE FROM web_property_change WHERE work_card_id = ?1").bind(id).run();
    await env.WP_OS_DB.prepare("DELETE FROM work_card WHERE id = ?1").bind(id).run();
  }
});

describe("a block reminder reaches an emailed requester by email", () => {
  it("(a)+(b) sends ONE reminder email to Scooter on the card's thread, cause nag:1, carrying the preview link; the same nag again sends nothing", async () => {
    await seedBlocked(CARD, SCOOTER);
    // The card's first email to Scooter: the reminder must land under it, not start a new conversation.
    await env.WP_OS_DB.prepare("INSERT INTO work_card_notice (id, work_card_id, kind, cause, sent_to, message_id, sent, sent_at) VALUES (?1, ?2, 'RECEIVED', '', ?3, ?4, 1, '2026-10-07T19:00:05.000Z')")
      .bind(`wcn_${crypto.randomUUID()}`, CARD, SCOOTER, ROOT_TOKEN)
      .run();

    // 21 Nov 2026: the re-ask email is part of the sweep's re-ask itself (resurfaceStaleBlocks), not a second step.
    const rung = await resurfaceStaleBlocks(env, NOW);
    expect(rung.map((r) => r.id)).toEqual([CARD]);
    expect(rung[0]!.requested_by_email).toBe(SCOOTER);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(SCOOTER);
    expect(sent[0]!.text).toContain(PREVIEW);
    expect(sent[0]!.text).toMatch(/A reminder, \**2\** days on\./);
    expect(sent[0]!.subject, "it waits on him").toMatch(/^ACTION REQUIRED: /);
    expect(`${sent[0]!.headers["In-Reply-To"] ?? ""} ${sent[0]!.headers["References"] ?? ""}`).toContain(ROOT_TOKEN);
    expect(await notices(CARD)).toEqual([{ kind: "PREVIEW", cause: "nag:1@2026-10-07T20:00:00.000Z", sent: 1, sent_to: SCOOTER }]);
    // The in-app notice is kept, exactly as before.
    expect(await inApp(CARD)).toBe(1);

    // (b) The same re-ask handed over again sends nothing.
    const again = await remindRequesterByEmail(env, { ...rung[0]!, block_nags: 0 }, NOW);
    expect(again).toEqual({ sent: false, reason: "PREVIEW already sent for this cause", failed: false });
    expect(sent).toHaveLength(1);
    expect(await notices(CARD)).toHaveLength(1);
    // And the next real sweep finds nothing due: the clock moved on to the next re-ask (about 7 days).
    expect(await resurfaceStaleBlocks(env, new Date(NOW.getTime() + 60_000))).toEqual([]);
  });

  it("(c) a card nobody asked for by email still reaches the partner it waits on (21 Nov 2026), once, and still gets its in-app notice", async () => {
    await seedBlocked(BARE, null);
    const rung = await resurfaceStaleBlocks(env, NOW);
    expect(rung.map((r) => r.id)).toEqual([BARE]);
    expect(sent.map((m) => m.to), "block_who names Scooter: the re-ask goes to him").toEqual([SCOOTER]);
    expect(sent[0]!.subject).toMatch(/^ACTION REQUIRED: /);
    expect(await notices(BARE)).toEqual([{ kind: "QUESTION", cause: "nag:1@2026-10-07T20:00:00.000Z", sent: 1, sent_to: SCOOTER }]);
    expect(await inApp(BARE)).toBe(1);
  });
  it("(d) a wait that clears itself (the Mac asleep) re-asks him nothing by email; its in-app ring stays (23 Nov 2026, wc_59ef2d40)", async () => {
    await seedBlocked(CARD, SCOOTER);
    await env.WP_OS_DB.prepare("UPDATE work_card SET block_context = ?2 WHERE id = ?1").bind(CARD, JSON.stringify({ wait: "MAC_ASLEEP", run: "ccr_test" })).run();
    const rung = await resurfaceStaleBlocks(env, NOW);
    expect(rung.map((r) => r.id), "the re-ask still rings").toEqual([CARD]);
    expect(sent, "no 'ACTION REQUIRED: New preview ready' for a build that never ran").toHaveLength(0);
    expect(await notices(CARD)).toEqual([]);
    expect(await inApp(CARD)).toBe(1);
    expect(await resurfaceStaleBlocks(env, new Date(NOW.getTime() + 60_000)), "the clock moved on: no retry loop").toEqual([]);
  });

  it("(d) negative: a block whose cause is his own word, or unreadable, is still re-asked by email", async () => {
    for (const context of [JSON.stringify({ wait: "WHICH_SITE" }), "{not json"]) {
      sent.length = 0;
      await env.WP_OS_DB.prepare("DELETE FROM work_card_notice WHERE work_card_id = ?1").bind(CARD).run();
      await env.WP_OS_DB.prepare("DELETE FROM web_property_change WHERE work_card_id = ?1").bind(CARD).run();
      await env.WP_OS_DB.prepare("DELETE FROM work_card WHERE id = ?1").bind(CARD).run();
      await seedBlocked(CARD, SCOOTER);
      await env.WP_OS_DB.prepare("UPDATE work_card SET block_context = ?2 WHERE id = ?1").bind(CARD, context).run();
      await resurfaceStaleBlocks(env, NOW);
      expect(sent.map((m) => m.to), `cause ${context}`).toEqual([SCOOTER]);
    }
  });

  it("(e) a card re-blocked on a NEW preview gets its own 2-day re-ask; the old block's nag:1 never silences it (27 Nov 2026, wc_59ef2d40)", async () => {
    await seedBlocked(CARD, SCOOTER);
    // The previous block's re-ask, sent under the old per-card key before this block began.
    await env.WP_OS_DB.prepare("INSERT INTO work_card_notice (id, work_card_id, kind, cause, sent_to, message_id, sent, sent_at) VALUES (?1, ?2, 'PREVIEW', 'nag:1', ?3, ?4, 1, '2026-10-05T12:00:00.000Z')")
      .bind(`wcn_${crypto.randomUUID()}`, CARD, SCOOTER, ROOT_TOKEN).run();
    await resurfaceStaleBlocks(env, NOW);
    expect(sent.map((m) => m.to), "the new block's re-ask reaches him").toEqual([SCOOTER]);
    expect((await notices(CARD)).map((n) => n.cause).sort()).toEqual(["nag:1", "nag:1@2026-10-07T20:00:00.000Z"]);
    await resurfaceStaleBlocks(env, new Date(NOW.getTime() + 60_000));
    expect(sent, "and only once").toHaveLength(1);
  });

  it("(e) negative: a re-ask sent under the old key AFTER this block began still counts, so an in-flight block is not asked twice", async () => {
    await seedBlocked(CARD, SCOOTER);
    await env.WP_OS_DB.prepare("INSERT INTO work_card_notice (id, work_card_id, kind, cause, sent_to, message_id, sent, sent_at) VALUES (?1, ?2, 'PREVIEW', 'nag:1', ?3, ?4, 1, '2026-10-08T20:30:00.000Z')")
      .bind(`wcn_${crypto.randomUUID()}`, CARD, SCOOTER, ROOT_TOKEN).run();
    await resurfaceStaleBlocks(env, NOW);
    expect(sent, "no duplicate of the reminder he already has").toHaveLength(0);
    const ev = await env.WP_OS_DB.prepare("SELECT payload_json FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.reask_not_emailed'").bind(CARD).first<{ payload_json: string }>();
    expect(ev?.payload_json, "the skip is written on the card").toMatch(/already sent/);
  });
});

describe("D8: a reminder never asks about a pull request that is no longer open", () => {
  const card = (id: string) => env.WP_OS_DB.prepare("SELECT state, block_nags, block_nag_at FROM work_card WHERE id = ?1").bind(id).first<{ state: string; block_nags: number; block_nag_at: string | null }>();
  const change = (id: string) => env.WP_OS_DB.prepare("SELECT phase, check_state, preview_url FROM web_property_change WHERE work_card_id = ?1").bind(id).first<{ phase: string; check_state: string | null; preview_url: string | null }>();

  it("closed without merging: no email, no ring, and the card goes back to the build", async () => {
    await seedBlocked(D8_CLOSED, SCOOTER);
    pull = { state: "closed", merged_at: null };
    await resurfaceStaleBlocks(env, NOW);
    expect(sent).toHaveLength(0);
    expect(await inApp(D8_CLOSED)).toBe(0);
    expect(await card(D8_CLOSED)).toMatchObject({ state: "OPEN", block_nag_at: null });
    expect(await change(D8_CLOSED)).toEqual({ phase: "BUILD", check_state: null, preview_url: null });
  });

  it("already merged: no email, and his chief of staff is handed the re-check", async () => {
    await seedBlocked(D8_MERGED, SCOOTER);
    pull = { state: "closed", merged_at: "2026-10-08T00:00:00Z" };
    await resurfaceStaleBlocks(env, NOW);
    expect(sent).toHaveLength(0);
    expect(await inApp(D8_MERGED)).toBe(0);
    expect(await card(D8_MERGED)).toMatchObject({ state: "BLOCKED", block_nags: 1 });
    const handed = await env.WP_OS_DB.prepare("SELECT json_extract(payload_json, '$.to') AS chief FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.stuck_chief_handed'").bind(D8_MERGED).first<{ chief: string }>();
    expect(handed?.chief).toBe("aie_walker");
  });

  it("GitHub unreadable: nobody is asked this time, and the next re-ask looks again", async () => {
    await seedBlocked(D8_UNREAD, SCOOTER);
    pull = null;
    await resurfaceStaleBlocks(env, NOW);
    expect(sent).toHaveLength(0);
    expect(await card(D8_UNREAD)).toMatchObject({ state: "BLOCKED", block_nags: 1 });
    pull = { state: "open" };
    await resurfaceStaleBlocks(env, new Date(NOW.getTime() + 10 * 86_400_000));
    expect(sent).toHaveLength(1);
    expect(await inApp(D8_UNREAD)).toBe(0); // the second ask is nag 2
    expect(await card(D8_UNREAD)).toMatchObject({ block_nags: 2 });
  });

  it("still open: the ring and the email both go", async () => {
    await seedBlocked(D8_UNREAD, SCOOTER);
    await resurfaceStaleBlocks(env, NOW);
    expect(sent).toHaveLength(1);
    expect(await inApp(D8_UNREAD)).toBe(1);
  });
});

describe("a card waiting on a partner's preview approval is a normal wait: one request, never a second from the chief (25 Dec 2026)", () => {
  const GREEN = "2026-10-07T19:59:00.000Z";
  const device = "mac-preview-wait";
  const previewNotice = (sentOk: boolean) => env.WP_OS_DB.prepare(
    "INSERT INTO work_card_notice (id, work_card_id, kind, cause, sent_to, message_id, sent, detail, sent_at) VALUES (?1, ?2, 'PREVIEW', ?3, ?4, ?5, ?6, ?7, '2026-10-07T20:00:01.000Z')",
  ).bind(`wcn_${crypto.randomUUID()}`, CARD, GREEN, SCOOTER, ROOT_TOKEN, sentOk ? 1 : 0, sentOk ? "sent" : "send failed: refused").run();

  /** The sweep rings the chief; the chief's turn is parked and the Mac claims it. */
  async function chiefTurn() {
    // Each case is its own hand-off: an earlier case's turn is over.
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE kind = 'PARTNER_SESSION'").run();
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren', 'aie_walker')").run();
    // The chief's reminders are on here, so the refusal under test is this card's own and not the switch's.
    await env.WP_OS_DB.prepare("DELETE FROM chief_setting WHERE key = 'reminders_off'").run();
    await env.WP_OS_DB.prepare("UPDATE work_card SET blocked_at = ?2 WHERE id = ?1").bind(CARD, new Date().toISOString()).run();
    await ringChiefs(env, new Date(), 10);
    const turn = (await env.WP_OS_DB.prepare(
      `SELECT c.id, c.title, s.request_text AS words FROM event_record e JOIN work_card c ON c.id = json_extract(e.payload_json, '$.chief_card')
         JOIN partner_session s ON s.work_card_id = c.id WHERE e.object_id = ?1 AND e.event_type = 'work_card.stuck_chief_handed' AND c.state NOT IN ('DONE', 'CANCELLED')`,
    ).bind(CARD).first<{ id: string; title: string; words: string }>())!;
    expect(turn, "the chief still watches the card").toBeTruthy();
    await work(turn.id);
    const run = (await env.WP_OS_DB.prepare("SELECT id FROM subscription_seat_run WHERE work_card_id = ?1 AND status = 'QUEUED'").bind(turn.id).first<{ id: string }>())!;
    await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3, attempt_count = 1 WHERE id = ?1").bind(run.id, device, new Date().toISOString()).run();
    return { ...turn, runId: run.id };
  }
  const work = async (id: string) => runPartnerSessionCard(env, (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first()) as never);
  const tellScooter = async (runId: string) => {
    const res = await handleRequest(new Request("https://fixture.example/api/subscription-seats/chief-tool", {
      method: "POST", headers: { "x-wpos-dev-user": SUBSCRIPTION_CLAIMER_EMAIL, "content-type": "application/json" },
      body: JSON.stringify({ run_id: runId, device_id: device, attempt_count: 1, tool: "tell_partner",
        args: { to: [SCOOTER], what: "the voting page", summary: "The voting page preview needs your approval.", points: ["Reply approved."] } }),
    }), env);
    return (await res.json()) as { ok: boolean; code?: string };
  };

  it("the turn calls it a normal wait, and neither its note nor its report asks the partner again, before or after the answer", async () => {
    await seedBlocked(CARD, SCOOTER);
    await previewNotice(true);
    const turn = await chiefTurn();
    expect(turn.words).toMatch(/^NORMAL PARTNER WAIT/);
    expect(turn.words).not.toMatch(/STUCK CARD/);
    expect(await tellScooter(turn.runId)).toMatchObject({ ok: false, code: "PARTNER_ALREADY_ASKED" });
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'OPEN', block_answer = 'approved', block_answered_at = ?2 WHERE id = ?1").bind(CARD, new Date().toISOString()).run();
    expect(await tellScooter(turn.runId), "answered: still nothing to ask").toMatchObject({ ok: false, code: "PARTNER_ALREADY_ASKED" });
    const report = { phase: "SESSION", status: "ok", email_partner: true, reply: "The preview needs your approval.",
      asks: [{ words: "Approve the voting page preview?", status: "QUESTION", why: "waits on you", options: ["approve", "change"] }] };
    expect((await reportRun(env, { runId: turn.runId, deviceId: device, outputText: JSON.stringify(report) })).accepted).toBe(true);
    expect((await work(turn.id)).finished, "the watch ends; it never waits on a question nobody was sent").toBe(true);
    expect(sent.filter((m) => m.to === SCOOTER), "the preview email stays the one request").toHaveLength(0);
  });

  it("a finished watch that asks to email its partner stays quiet too, and stays open until the partner answers", async () => {
    await seedBlocked(CARD, SCOOTER);
    await previewNotice(true);
    const turn = await chiefTurn();
    const report = { phase: "SESSION", status: "ok", email_partner: true, reply: "The preview needs your approval.", asks: [{ words: "Watch the card", status: "DONE", why: "link opens" }] };
    expect((await reportRun(env, { runId: turn.runId, deviceId: device, outputText: JSON.stringify(report) })).accepted).toBe(true);
    // A watch never closes a partner wait on its own word (26 Dec 2026).
    expect(await work(turn.id)).toMatchObject({ finished: false, held: true });
    expect(sent.filter((m) => m.to === SCOOTER)).toHaveLength(0);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'OPEN', block_answer = 'approved', block_answered_at = ?2 WHERE id = ?1").bind(CARD, new Date().toISOString()).run();
    expect((await work(turn.id)).finished).toBe(true);
    expect(sent.filter((m) => m.to === SCOOTER), "closing it later sends nothing either").toHaveLength(0);
  });

  // An open pull request gets the email sent again at the hand-off (tests/previewResend.test.ts); unread, it cannot be.
  it("a preview email that never left and cannot be sent again is still a stuck card, and the chief may write", async () => {
    pull = null;
    await seedBlocked(CARD, SCOOTER);
    await previewNotice(false);
    const turn = await chiefTurn();
    expect(turn.words).toMatch(/^STUCK CARD/);
    expect((await tellScooter(turn.runId)).code).not.toBe("PARTNER_ALREADY_ASKED");
    const report = { phase: "SESSION", status: "ok", email_partner: true, reply: "The preview is ready and its email did not go.", asks: [{ words: "Find the cause", status: "DONE", why: "found" }] };
    expect((await reportRun(env, { runId: turn.runId, deviceId: device, outputText: JSON.stringify(report) })).accepted).toBe(true);
    expect((await work(turn.id)).finished).toBe(true);
    expect(sent.filter((m) => m.to === SCOOTER), "what the chief told him does not go a second time as its report").toHaveLength(1);
  });

  it("a daily session still sends its daily note after writing to the partner: the note carries what that email does not", async () => {
    pull = null;
    await seedBlocked(CARD, SCOOTER);
    await previewNotice(false);
    const turn = await chiefTurn();
    await env.WP_OS_DB.prepare("UPDATE work_card SET title = 'Scooter daily session' WHERE id = ?1").bind(turn.id).run();
    expect((await tellScooter(turn.runId)).ok).toBe(true);
    const report = { phase: "SESSION", status: "ok", email_partner: true, reply: "Today's note.", asks: [{ words: "Find the cause", status: "DONE", why: "found" }] };
    expect((await reportRun(env, { runId: turn.runId, deviceId: device, outputText: JSON.stringify(report) })).accepted).toBe(true);
    await work(turn.id);
    expect(sent.filter((m) => m.to === SCOOTER)).toHaveLength(2);
  });
});
