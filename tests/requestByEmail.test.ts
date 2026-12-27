import { SUBJECT_MAX } from "../src/shared/email/execEmail";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { handleInboundEmail } from "../src/worker/effects/inboundEmail";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";
import { INTAKE_MAILBOX } from "../src/shared/intake/emailTriggers";
import { appendFinding, applyDecision, assignCard, workCard, type CardRow } from "../src/worker/services/employeeWork";
import { announceOutcome, sweepIdentity, sweepOnce, type SweepCard } from "../src/worker/services/workSweep";
import { blockCard } from "../src/worker/services/blocks";
import { replyToRequester } from "../src/worker/services/requestReply";
import { employeeSenderHeader } from "../src/shared/registry/employeeMail";
import { PROSE_MAX, buildStepPrompt, parseDecision } from "../src/shared/work/employeeLoop";
import type { Env } from "../src/worker/env";
import { seeHeld } from "./helpers/ownerPage";

/**
 * A PARTNER EMAILS A REQUEST; THE RIGHT EMPLOYEE DOES IT; THE PARTNER'S INBOX HEARS BACK.
 *
 * Operator, 14 Sep 2026: "make sure e2e that sequoia@ and scooter@ can email os@joinwestpeek.com for
 * requests and they will be routed to the right employee by porter and they will be completed e2e
 * and we will be notified when its done."
 *
 * What the review found before this file existed (CONFIRMED by reading, never exercised in
 * production — no partner had ever emailed the mailbox):
 *   1 · The chief of staff's card said "work out who should do this and assign them", and the
 *       employee loop had no `assign` action. The one move the brief asked for was not on the menu.
 *   2 · Completion was announced inside the OS only. A request that came from an inbox got no
 *       answer in that inbox.
 * This file drives the whole path through the real handler, the real sweep and the real reply.
 */

let t: TestDb;
let env: Env;
const NOW = new Date("2026-09-14T18:00:00.000Z");

const genuineFrom = (address: string): string =>
  `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=westpeek-ventures.20251104.gappssmtp.com header.s=20251104; ` +
  `dmarc=none header.from=westpeek.ventures policy.dmarc=none; ` +
  `spf=pass (${TRUSTED_AUTHSERV_ID}: domain of ${address} designates 2607:f8b0:4864:20::f2e as permitted sender) smtp.mailfrom=${address}; arc=none`;

function deliver(headers: Record<string, string>, body: string): Promise<void> {
  const bytes = new TextEncoder().encode(body);
  return handleInboundEmail(
    { from: headers.from ?? "someone@example.com", to: INTAKE_MAILBOX, headers: new Headers(headers), raw: new Blob([bytes]).stream(), rawSize: bytes.byteLength },
    env,
  );
}

type Card = { id: string; title: string; owner_id: string; state: string; description: string; requested_by_email: string | null; assigned_from_card_id: string | null };
async function cardsOwnedBy(owner: string): Promise<Card[]> {
  return (await env.WP_OS_DB.prepare("SELECT id, title, owner_id, state, description, requested_by_email, assigned_from_card_id FROM work_card WHERE owner_id = ?1 ORDER BY created_at").bind(owner).all<Card>()).results ?? [];
}

const sent: Array<{ to: string; subject: string; text: string; from: string; html?: string; reply_to?: string }> = [];
seeHeld((n) => sent.push({ to: n.to, subject: n.subject, text: n.text, from: "" }));

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string; from: string; html?: string; reply_to?: string };
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text, from: body.from, html: body.html, reply_to: body.reply_to });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

describe("Sequoia emails a request", () => {
  let chiefCard: Card;
  let analystCard: Card;

  it("lands on her chief of staff's desk, remembering that SHE asked, by email", async () => {
    await deliver(
      { from: '"Sequoia Taylor" <sequoia@westpeek.ventures>', subject: "Check whether Sensori is real and fits the thesis", "authentication-results": genuineFrom("sequoia@westpeek.ventures") },
      "Wren — can someone look at Sensori, the functional drinks company, and tell me if it is worth a call?",
    );
    const wren = await cardsOwnedBy("aie_wren");
    expect(wren).toHaveLength(1);
    chiefCard = wren[0]!;
    expect(chiefCard.title).toMatch(/^From sequoia@westpeek\.ventures: Check whether Sensori/);
    expect(chiefCard.requested_by_email).toBe("sequoia@westpeek.ventures");
    expect((await env.WP_OS_DB.prepare("SELECT kind FROM work_card WHERE id = ?1").bind(chiefCard.id).first<{ kind: string | null }>())!.kind).toBe("PARTNER_SESSION");
  });

  it("the chief's brief offers `assign` with the roster, and a hand-off decision parses", async () => {
    const prompt = buildStepPrompt(
      { title: chiefCard.title, next_action: null, description: chiefCard.description, employee_name: "Wren", employee_role: "Sequoia's Chief of Staff", allows_browser: false, prompt: null, guidance: "", history: [], colleagues: [{ name: "Wyatt", role: "Analyst & Scout" }, { name: "Preston", role: "Finance & Fund Admin" }] },
      5,
    );
    expect(prompt).toMatch(/assign — hand this to the colleague whose job it is/);
    expect(prompt).toMatch(/Wyatt — Analyst & Scout/);
    expect(parseDecision('{"action":"assign","to":"Wyatt","brief":"Verify Sensori is real and on-thesis; say whether it is worth a call."}')).toEqual({
      action: "assign", to: "Wyatt", brief: "Verify Sensori is real and on-thesis; say whether it is worth a call.",
    });
    expect(parseDecision('{"action":"assign","to":"Wyatt"}'), "a hand-off with no brief is not a decision").toBeNull();
    // 22 Nov 2026, card wc_18b03a20: a 4,480-character finding was cut silently at 2,000 and the
    // draft reply at its end never reached the partner. Prose comes back whole.
    const long = `${"Evidence line. ".repeat(300)}DRAFT REPLY: 'Please send the deck.'`;
    expect(parseDecision(JSON.stringify({ action: "done", finding: long }))!.finding).toBe(long.trim());
    expect(parseDecision(JSON.stringify({ action: "assign", to: "Wyatt", brief: long }))!.brief).toBe(long.trim());
    // Past the runaway ceiling the cut is said, never silent.
    const runaway = parseDecision(JSON.stringify({ action: "done", finding: "x".repeat(PROSE_MAX + 10) }))!.finding!;
    expect(runaway).toMatch(/\[… cut here at 40,000 of 40,010 characters\]$/);
    // Without colleagues the action is not offered at all.
    expect(buildStepPrompt({ title: "x", next_action: null, description: null, employee_name: "Wyatt", employee_role: "Analyst", allows_browser: false, prompt: null, guidance: "", history: [] }, 3)).not.toMatch(/assign —/);
  });

  it("the sweep queues the chief session, and the shared handoff keeps the request on Wyatt's card", async () => {
    const out = await sweepOnce(env, NOW);
    expect(out.card?.id).toBe(chiefCard.id);
    expect(out.outcome).toBe("PROGRESSED");
    const queued = await env.WP_OS_DB.prepare("SELECT status, run_kind FROM subscription_seat_run WHERE work_card_id = ?1")
      .bind(chiefCard.id).first();
    expect(queued).toEqual({ status: "QUEUED", run_kind: "LOCAL_JOB" });

    // Exercise the shared specialist handoff without running a model or the Mac launcher.
    const card = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(chiefCard.id).first<CardRow & SweepCard>())!;
    const handed = await assignCard(env, card, { id: "aie_wren", name: "Wren" }, "Wyatt", "Verify Sensori is real and on-thesis; say whether it is worth a call.");
    if (!handed.ok) throw new Error(handed.reason);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = ?1").bind(card.id).run();
    await announceOutcome(env, card, "HANDED_ON", `Handed to Wyatt as work card ${handed.cardId}`);
    expect(sent, "a hand-off is not the answer; no email yet").toHaveLength(0);

    const wyatt = await cardsOwnedBy("aie_wyatt");
    expect(wyatt).toHaveLength(1);
    analystCard = wyatt[0]!;
    expect(analystCard.title).toBe("Verify Sensori is real and on-thesis; say whether it is worth a call.");
    expect(analystCard.description).toMatch(/Wren handed this to you; it was asked for by sequoia@westpeek\.ventures by email/);
    expect(analystCard.description).toMatch(/worth a call\?/);
    expect(analystCard.requested_by_email).toBe("sequoia@westpeek.ventures");
    expect(analystCard.assigned_from_card_id).toBe(chiefCard.id);
    const notice = await env.WP_OS_DB.prepare("SELECT title FROM notification WHERE object_id = ?1 ORDER BY created_at DESC LIMIT 1").bind(chiefCard.id).first<{ title: string }>();
    expect(notice!.title).toMatch(/Wren handed .* to a colleague/);
  });

  it("when Wyatt finishes, Sequoia's inbox gets the answer — from WYATT, naming Wren who routed it, to the authenticated address only", async () => {
    const out = await sweepOnce(env, new Date(NOW.getTime() + 5 * 60_000), {
      general: async (e, _ctx, cardId) => {
        await e.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = ?1").bind(cardId).run();
        return { finished: true, blocked: false, detail: "Sensori is real: named angels, a live product, on-thesis CPG. Worth a call.", steps: [{ action: "done", detail: "Sensori is real: named angels, a live product, on-thesis CPG. Worth a call." }] };
      },
    });
    expect(out.card?.id).toBe(analystCard.id);
    expect(out.outcome).toBe("DONE");
    expect(out.summary).toMatch(/sequoia@westpeek\.ventures emailed/);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("sequoia@westpeek.ventures");
    /*
     * THE DOER SIGNS IT — REWRITTEN STRICTER, 22 Sep 2026.
     *
     * This line used to pin `os@westpeek.ventures`, the FIRM's address, and the test's own name
     * said "from the firm". That was the defect written down as the expectation: `transport()`
     * never set a `from`, so every employee's mail fell through to `WP_OS_EMAIL_FROM` — which is
     * still set to exactly that value on this env, five lines up, so a regression lands here
     * rather than on a missing field. One card, one employee, ONE address.
     *
     * The address is RESOLVED from the registry rather than retyped, so a roster change cannot
     * leave this pin asserting an address nobody sends from.
     */
    expect(sent[0]!.from).toBe(employeeSenderHeader("Wyatt"));
    expect(sent[0]!.from).toBe("Wyatt · West Peek <wyatt@joinwestpeek.com>");
    expect(sent[0]!.from, "never the firm's LP-facing address, and never the fallback").not.toContain("@westpeek.ventures");
    // THE BUSY-EXECUTIVE FORMAT (16 Sep 2026): "<Employee>: <what>", TL;DR first, labelled
    // sections as bullets, the employee's full words under the rule, a footer that names them.
    expect(sent[0]!.subject).toMatch(/^Wyatt: done — Verify Sensori is real/);
    expect(sent[0]!.subject.length).toBeLessThanOrEqual(SUBJECT_MAX);
    expect(sent[0]!.text.split("\n")[0]).toMatch(/^\*\*TL;DR:\*\* Finished what you asked for/);
    expect(sent[0]!.text).toMatch(/\*\*What you asked\*\*\n• Verify Sensori/);
    expect(sent[0]!.text).toMatch(/\*\*What I found\*\*\n• Sensori is real/);
    expect(sent[0]!.text).toMatch(/\*\*Your call\*\*/);
    expect(sent[0]!.text).toMatch(/Worth a call/);
    expect(sent[0]!.text).toMatch(/os\.joinwestpeek\.com\/#\/work/);
    expect(sent[0]!.text).toMatch(/— Details —/);
    // AND THE EMAIL NAMES WHO ROUTED THE WORK (her rule, 22 Sep 2026). Wren handed this card to
    // Wyatt above (`assigned_from_card_id`), so the footer carries the whole chain in one line:
    // who passed it on, and who actually did it.
    expect(sent[0]!.text.trim().split("\n").pop()).toMatch(
      /^— Wyatt, .* Wren routed this to me; the work is mine\. Replies go to os@joinwestpeek\.com — we don't check individual inboxes\./,
    );
    expect(sent[0]!.html, "an HTML part with the same content").toMatch(/<strong>TL;DR:<\/strong>/);
    expect(sent[0]!.reply_to, "the mail client's Reply button also lands on the intake mailbox, belt-and-braces with the footer wording").toBe("os@joinwestpeek.com");
    const ev = await env.WP_OS_DB.prepare("SELECT event_type FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.replied_by_email'").bind(analystCard.id).first();
    expect(ev).toBeTruthy();
  });

  it("a blocked request also reaches the inbox, as a question", async () => {
    const card = await env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, requested_by_email, created_by) VALUES ('wc_t_blocked', 'Find the LP letter', 'x', 'AI', 'aie_wesley', 'OPEN', 'NORMAL', 'INTERNAL', 'west-peek', 'scooter@westpeek.ventures', 'test')").run();
    expect(card.success).toBe(true);
    await sweepOnce(env, new Date(NOW.getTime() + 10 * 60_000), {
      general: async (e, _ctx, cardId) => {
        // 0173: blocks go through the catalogue, so the question reaches the inbox as "what would
        // clear it" rather than as whatever the loop was holding.
        await blockCard(e, { id: cardId, title: "Find the LP letter", firm_scope: "west-peek", owner_id: "aie_wesley" }, {
          reason: "a_question_for_you",
          trying: "Find the LP letter",
          employee: "Wesley",
          detail: "Which quarter do you mean?",
        });
        return { finished: false, blocked: true, detail: "Which quarter do you mean?", steps: [{ action: "blocked", detail: "Which quarter do you mean?" }] };
      },
    });
    const last = sent[sent.length - 1]!;
    expect(last.to).toBe("scooter@westpeek.ventures");
    // NEVER "BLOCKED" TO A PARTNER (owner, 23 Sep 2026): a question is called a question, and the
    // first line says what answers it.
    expect(last.subject).toBe("ACTION REQUIRED: Wesley: a question — Find the LP letter");
    // 21 Nov 2026: the ask first, in bold, with what happens if no answer comes; then the question it is about.
    expect(last.text).toMatch(/^\*\*TL;DR:\*\* \*\*Reply to this email with your answer, and I carry on\.\*\* If I don't hear back, I hold it where it is, carry on with anything that does not need you, and ask again in a couple of days\. One question before I go on with Find the LP letter\./);
    // 0254 (R7 / R8 for every kind): the three parts, in order, and the only way to clear it is a reply.
    expect(last.text).toMatch(/\*\*What I need from you\*\*\n• Waiting on: Which quarter do you mean\?\n• Why: Wesley needs something from you[^\n]*\n• To clear it by email: reply to this email with your answer/);
    expect(last.text).not.toMatch(/on the card|#\/work/);
    expect(`${last.subject}\n${last.text}`.replaceAll("wc_t_blocked", "wc_t"), "the word she could not act on is gone").not.toMatch(/blocked|unblock|stuck/i);
    expect(last.text).toMatch(/Which quarter do you mean\?/);
  });

  /*
   * A BLOCK ADDRESSED TO A PARTNER REACHES THEM, EVEN WITH NO REQUESTER TO FALL BACK TO (22 Sep
   * 2026). Confirmed directly in production: a card blocked with `block_who = 'SCOOTER'` produced
   * no email at all — only an in-app notice — because `replyToRequester` has nothing to send to when
   * `requested_by_email` is empty, which is the ordinary shape for a card nobody emailed in for (a
   * weekly duty, something raised by hand). Given how he actually operates, that silence made the
   * block invisible to him. This is the case `announceOutcome`'s new redirect exists to close.
   */
  it("a block addressed to a partner reaches them by email even when nobody requested the card at all", async () => {
    const card = await env.WP_OS_DB.prepare(
      "INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, requested_by_email, created_by) VALUES ('wc_t_blocked_no_requester', 'Approve the March newsletter subject line', 'x', 'AI', 'aie_wesley', 'OPEN', 'NORMAL', 'INTERNAL', 'west-peek', NULL, 'test')",
    ).run();
    expect(card.success).toBe(true);
    const before = sent.length;
    await sweepOnce(env, new Date(NOW.getTime() + 20 * 60_000), {
      general: async (e, _ctx, cardId) => {
        // A REAL, EXPLICIT ADDRESSEE — not the catalogue's SEQUOIA default — so this proves the
        // redirect follows `block_who`, not merely "there was nobody to ask".
        await blockCard(e, { id: cardId, title: "Approve the March newsletter subject line", firm_scope: "west-peek", owner_id: "aie_wesley" }, {
          reason: "a_question_for_you",
          trying: "Approve the March newsletter subject line",
          employee: "Wesley",
          who: "SCOOTER",
          detail: "\"Spring is here\" or \"March in three deals\"?",
        });
        return { finished: false, blocked: true, detail: "which subject line", steps: [{ action: "blocked", detail: "which subject line" }] };
      },
    });
    expect(sent.length, "an email now goes out where none did before").toBe(before + 1);
    const last = sent[sent.length - 1]!;
    expect(last.to, "block_who names Scooter, and Scooter is who hears about it").toBe("scooter@westpeek.ventures");
    expect(last.subject).toBe("ACTION REQUIRED: Wesley: a question — Approve the March newsletter subject line");
    expect(last.subject).not.toMatch(/blocked/i);
    expect(last.text).toMatch(/Spring is here.*March in three deals/s);
  });

  /*
   * THE SAME REDIRECT REACHES A TECHNICAL BLOCK ON A GENERAL (NON-WEB_PROPERTY_CHANGE) CARD, EVEN
   * WITH A REQUESTER PRESENT (22 Sep 2026). The 21 Sep fix this generalises only ever fired for
   * `WEB_PROPERTY_CHANGE_KIND`; a lane fault on any OTHER kind is equally unanswerable by whoever
   * happened to request the work, and previously fell through to `replyToRequester`'s ordinary path
   * — mailing the requester a stop they have no way to act on.
   */
  it("a technical block (a lane refused the work) sends the full block to the owner of the lane and one status line to the requester, on a general card too", async () => {
    const card = await env.WP_OS_DB.prepare(
      "INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, requested_by_email, created_by) VALUES ('wc_t_blocked_lane', 'Draft the investor update', 'x', 'AI', 'aie_wesley', 'OPEN', 'NORMAL', 'INTERNAL', 'west-peek', 'scooter@westpeek.ventures', 'test')",
    ).run();
    expect(card.success).toBe(true);
    const before = sent.length;
    await sweepOnce(env, new Date(NOW.getTime() + 30 * 60_000), {
      general: async (e, _ctx, cardId) => {
        await blockCard(e, { id: cardId, title: "Draft the investor update", firm_scope: "west-peek", owner_id: "aie_wesley" }, {
          reason: "a_lane_refused_the_work",
          trying: "Draft the investor update",
          employee: "Wesley",
          who: "SEQUOIA",
          lane: "Claude Code (her Mac)",
          laneKey: "claude_code",
          laneKind: "LANE_DOWN",
          vendorWords: "the account is out of credit",
        });
        return { finished: false, blocked: true, detail: "the lane is out of credit", steps: [{ action: "blocked", detail: "the lane is out of credit" }] };
      },
    });
    const mails = sent.slice(before);
    expect(mails.map((m) => m.to).sort(), "Sequoia can fix a dead lane; Scooter asked, so he gets the one status line").toEqual(["scooter@westpeek.ventures", "sequoia@westpeek.ventures"]);
    const his = mails.find((m) => m.to === "scooter@westpeek.ventures")!;
    expect(his.subject).toBe("Wesley: Draft the investor update: we're on it");
    // The fixture's card id says "blocked", so it is taken out before the words are judged.
    expect(`${his.subject}\n${his.text}`.replaceAll("wc_t_blocked_lane", "")).not.toMatch(/blocked|stuck|ACTION REQUIRED|out of credit/i);
  });
});

describe("a fault of ours, told to the partner who asked", () => {
  it("says we're on it with a day, asks nothing, and never says blocked or stuck", async () => {
    await env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, description, owner_type, owner_id, state, block_reason, priority, privacy_label, firm_scope, requested_by_email, created_by, block_who, block_needed, block_stopped, block_trying, block_actions_json) VALUES ('wc_t_ours', 'Add the sponsor page', 'x', 'AI', 'aie_wesley', 'BLOCKED', 'stopped_part_way', 'NORMAL', 'INTERNAL', 'west-peek', 'scooter@westpeek.ventures', 'test', 'ENGINEER', 'the job run again', 'the job stopped part way', 'adding the sponsor page', '[{\"key\":\"ANSWER\",\"label\":\"Answer\"}]')").run();
    const before = sent.length;
    await replyToRequester(env, { id: "wc_t_ours", title: "Add the sponsor page", requested_by_email: "scooter@westpeek.ventures", firm_scope: "west-peek" }, "BLOCKED", "Wesley", "The job stopped part way.");
    expect(sent.length).toBe(before + 1);
    const last = sent[sent.length - 1]!;
    expect(last.subject).toBe("Wesley: we're on it — Add the sponsor page");
    expect(last.text).toMatch(/^\*\*TL;DR:\*\* We're on it, ETA (Mon|Tues|Wednes|Thurs|Fri)day: something on our side has to be fixed before Add the sponsor page moves\./);
    expect(`${last.subject}\n${last.text}`).not.toMatch(/blocked|stuck|ACTION REQUIRED/i);
  });
});

describe("the reply cannot be steered", () => {
  it("refuses any destination that is not one of the two partners, whatever the column holds", async () => {
    const before = sent.length;
    const out = await replyToRequester(env, { id: "wc_x", title: "x", requested_by_email: "founder@sensori.example", firm_scope: "west-peek" }, "DONE", "Wyatt", "d");
    expect(out.sent).toBe(false);
    expect(out.reason).toMatch(/not one of the two partner addresses/);
    expect(sent).toHaveLength(before);
  });

  it("does nothing for a card nobody asked for by email, and nothing when the deployment switch is off", async () => {
    const before = sent.length;
    expect((await replyToRequester(env, { id: "wc_x", title: "x", requested_by_email: null, firm_scope: "west-peek" }, "DONE", "Wyatt", "d")).sent).toBe(false);
    const off = { ...env, WP_OS_AI_EMAIL_PARTNERS: "off" } as Env;
    const out = await replyToRequester(off, { id: "wc_x", title: "x", requested_by_email: "sequoia@westpeek.ventures", firm_scope: "west-peek" }, "DONE", "Wyatt", "d");
    expect(out.sent).toBe(false);
    expect(out.reason).toMatch(/WP_OS_AI_EMAIL_PARTNERS is off/);
    expect(sent).toHaveLength(before);
  });

  it("the trigger words are defused on the way out, so a finding cannot re-enter the mailbox as an instruction", async () => {
    await replyToRequester(env, { id: "wc_x", title: "x", requested_by_email: "sequoia@westpeek.ventures", firm_scope: "west-peek" }, "DONE", "Wyatt", "They wrote #wpdealflow in their deck.");
    expect(sent[sent.length - 1]!.text).not.toContain("#wpdealflow");
  });
});

describe("assignCard hands the WHOLE original request on (22 Oct 2026)", () => {
  it("a long brief past 4,000 characters reaches the new card's description intact", async () => {
    const description = `WHAT WAS ASKED, in their own words:\n${"The drip runs per brand per event. ".repeat(150)}\nHARD RULES\n- Agents never spend money.\n\nStored message: inbound-email/x.eml`;
    expect(description.length).toBeGreaterThan(5000);
    const card = { id: "wc_t_long_brief", title: "TLC", description, next_action: null, state: "OPEN", owner_type: "AI", owner_id: "aie_wren", allows_browser: 0, prompt: null, firm_scope: "west-peek", requested_by_email: "sequoia@westpeek.ventures" };
    const handed = await assignCard(env, card as never, { id: "aie_wren", name: "Wren" }, "Percy", "Run the TLC stream.");
    expect(handed.ok).toBe(true);
    const row = await env.WP_OS_DB.prepare("SELECT description FROM work_card WHERE id = ?1").bind((handed as { cardId: string }).cardId).first<{ description: string }>();
    expect(row!.description, "the hand-off cut the HARD RULES off the original request").toContain("- Agents never spend money.");
    expect(row!.description).toContain("Stored message: inbound-email/x.eml");
    expect(row!.description).not.toMatch(/cut here at/);
  });
});

describe("a finding is appended to the card as it is NOW, never to the step's copy (22 Oct 2026)", () => {
  it("keeps a brief restored mid-step, and keeps the newest finding on a long description", async () => {
    const id = "wc_t_stale_copy";
    const stale = `WHAT WAS ASKED:\n${"x".repeat(4000)}\n- Sequoia and Scooter: decid`;
    await env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, firm_scope, privacy_label, created_by, created_at, updated_at) VALUES (?1, 'TLC', ?2, 'AI', 'aie_wren', 'IN_PROGRESS', 'NORMAL', 'west-peek', 'INTERNAL', 'test', '2026-10-22T16:30:00Z', '2026-10-22T16:30:00Z')")
      .bind(id, stale)
      .run();
    const card = { id, title: "TLC", description: stale, firm_scope: "west-peek" };
    // While the step thinks, the brief is restored in full on the row (8,000+ characters).
    const restored = `WHAT WAS ASKED:\n${"x".repeat(8000)}\n- Sequoia and Scooter: decide every deal.\nHARD RULES\n- Agents never spend money.`;
    await env.WP_OS_DB.prepare("UPDATE work_card SET description = ?2 WHERE id = ?1").bind(id, restored).run();
    await appendFinding(env, card as never, "Handed to Parker as work card wc_p: pick three topics.");
    const row = await env.WP_OS_DB.prepare("SELECT description FROM work_card WHERE id = ?1").bind(id).first<{ description: string }>();
    expect(row!.description, "the step's stale copy erased the restored brief").toContain("HARD RULES\n- Agents never spend money.");
    expect(row!.description, "the newest finding was cut off a long description").toMatch(/• Handed to Parker as work card wc_p: pick three topics\.$/);
    expect(card.description).toBe(row!.description);
  });
});

describe("the newest finding is never the part dropped, and a failed search is on the card (22 Oct 2026)", () => {
  async function seed(id: string, description: string) {
    await env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, firm_scope, privacy_label, created_by, created_at, updated_at) VALUES (?1, 'TLC', ?2, 'AI', 'aie_parker', 'IN_PROGRESS', 'NORMAL', 'west-peek', 'INTERNAL', 'test', '2026-10-22T16:30:00Z', '2026-10-22T16:30:00Z')")
      .bind(id, description)
      .run();
    return { id, title: "TLC", description, firm_scope: "west-peek", owner_id: "aie_parker", next_action: null, state: "IN_PROGRESS", owner_type: "AI", allows_browser: 0, prompt: null, requested_by_email: null };
  }

  it("at the 16,000 ceiling keeps the brief at the head AND the newest finding, and says what was cut", async () => {
    const card = await seed("wc_t_ceiling", `HARD RULES first.\n${"y".repeat(15_980)}`);
    await appendFinding(env, card as never, "Searched NYC sponsors — found three brand-run tasting events.");
    const row = await env.WP_OS_DB.prepare("SELECT description FROM work_card WHERE id = ?1").bind(card.id).first<{ description: string }>();
    expect(row!.description.length).toBeLessThanOrEqual(16_000);
    expect(row!.description.startsWith("HARD RULES first.")).toBe(true);
    expect(row!.description, "the newest finding was dropped at the ceiling").toMatch(/• Searched NYC sponsors — found three brand-run tasting events\.$/);
    expect(row!.description).toContain("older findings cut here");
  });

  it("a search that fails leaves a line on the card, so the next step knows it was tried", async () => {
    const card = await seed("wc_t_search_failed", "Pick three topics.");
    const ctx = { request: new Request("https://os.joinwestpeek.com/internal/test"), env, identity: sweepIdentity(), params: {} };
    const out = await applyDecision(env, ctx as never, card as never, { action: "search", objective: "Which NYC brands sponsor tasting classes?" } as never, 1, "Parker", "aie_parker", null);
    expect(out.action).toBe("search_failed");
    const row = await env.WP_OS_DB.prepare("SELECT description FROM work_card WHERE id = ?1").bind(card.id).first<{ description: string }>();
    expect(row!.description, "a failed search left nothing on the card").toMatch(/• Searched "Which NYC brands sponsor tasting classes\?" — the search failed: /);
  });
});

describe("assignCard refuses what it should", () => {
  it("nobody by that name, self-assignment, and a switched-off employee", async () => {
    const card = { id: "wc_t_blocked", title: "x", description: "", next_action: null, state: "OPEN", owner_type: "AI", owner_id: "aie_wesley", allows_browser: 0, prompt: null, firm_scope: "west-peek", requested_by_email: null };
    expect((await assignCard(env, card as never, { id: "aie_wesley", name: "Wesley" }, "Zebedee", "b")).ok).toBe(false);
    expect((await assignCard(env, card as never, { id: "aie_wesley", name: "Wesley" }, "Wesley", "b")).ok).toBe(false);
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'PAUSED' WHERE id = 'aie_percy'").run();
    const off = await assignCard(env, card as never, { id: "aie_wesley", name: "Wesley" }, "Percy", "b");
    expect(off.ok).toBe(false);
    expect((off as { reason: string }).reason).toMatch(/not employed right now/);
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_percy'").run();
    void workCard;
  });
});
