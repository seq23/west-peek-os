import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { sweepIdentity, sweepOnce, type SweepCard } from "../src/worker/services/workSweep";
import { runPartnerMessageCard } from "../src/worker/services/partnerMessage";
import { decidePreview, filePreview } from "../src/worker/services/previewApproval";
import { openAssignmentCard } from "../src/worker/services/dealIntake";
import { PARTNER_MESSAGE_REPLY_NOTE_PREFIX, steerFromReply } from "../src/worker/services/emailThread";
import { threadReference } from "../src/shared/email/thread";
import { EMAILED_TASK_LIMITS } from "../src/shared/intake/partnerAuthority";
import { parsePartnerMessageAsk, partnerMessageTitle } from "../src/shared/intake/partnerMessage";
import { execSubject } from "../src/shared/email/execEmail";
import { saidNothing, cannotDo } from "./helpers/interpret";
import type { Interpreter } from "../src/worker/services/instruction";
import { givesTo } from "./helpers/siteReader";
import { parseReplyIntent, type ReplyIntentReader } from "../src/worker/services/replyIntent";
import { replyIntent } from "./helpers/aiShapes";
import { seeHeld } from "./helpers/ownerPage";

/**
 * PARTNER_MESSAGE — one named employee tells one named partner something short (22 Sep 2026).
 *
 * WHAT MUST BE TRUE, and what this file proves:
 *
 *   · A well-formed card composes a message and files it through the REAL `filePreview()` — not a
 *     stand-in for the send, the real function, writing a real `preview_approval` row a partner
 *     answers through the SAME Home/approval flow (`decidePreview`) as every other employee email.
 *   · A card naming a non-existent or non-ACTIVE employee fails closed, BLOCKED, with a reason a
 *     partner can read, and nothing is sent.
 *   · A card whose "who is this for" does not resolve to a real Managing Partner fails closed the
 *     same way — the partner registry's real-partners-only guarantee holds here exactly as it does
 *     in `filePreview()`'s own `owner: Partner` type.
 *   · The dispatch wiring in `workSweep.ts` actually reaches this duty (not the general loop).
 *   · The email door — "Walker, tell Scooter: …" — opens the same kind of card, whether the named
 *     employee is already the sender's own chief of staff or has to be handed on to somebody else.
 */

let t: TestDb;
let env: Env;

const SCOOTER_EMAIL = "scooter@westpeek.ventures";
const SEQUOIA_EMAIL = "sequoia@westpeek.ventures";
/** A model read the email (her ruling 10 Dec 2026: nothing is acted on before a model has read it). No sites chosen: the door keeps the site the email names. */
const modelRead: ReplyIntentReader = async (_e, input) => ({ ...parseReplyIntent(replyIntent({ intent: "CONTINUE", reason: "a model read it" }), input.text), aiRunId: null });
const SCOOTER_ID = "fu_scooter_taylor";
const SEQUOIA_ID = "fu_sequoia_taylor";

interface Sent {
  to: string[];
  cc?: string[];
  subject: string;
  text: string;
}

function captureFetch(sent: Sent[]): void {
  // What she is told includes a note held for the OS page (tests/setup/ownerHeld.ts).
  seeHeld((n) => sent.push({ ...n, to: [n.to] } as Sent));
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (!u.includes("api.resend.com")) throw new Error(`unexpected request to ${u}`);
    sent.push(JSON.parse(String(init?.body)) as Sent);
    return new Response(JSON.stringify({ id: "re_partner_message" }), { status: 200 });
  });
}

beforeAll(async () => {
  t = await createTestDb();
  env = {
    ...makeTestEnv(t.db, {} as Partial<Env>),
    RESEND_API_KEY: "re_test",
    WP_OS_EMAIL_SEND: "enabled",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
  } as Env;
  await env.WP_OS_DB.prepare(
    "UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_walker', 'aie_wren')",
  ).run();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await disposeTestDb(t);
});

async function makeCard(input: {
  ownerId: string | null;
  resultRecipient: string | null;
  prompt: string | null;
  previewFirst?: boolean | null;
  previewOwnerId?: string | null;
  requestedByEmail?: string | null;
}): Promise<SweepCard> {
  const created = await createWorkCardInternal(env, sweepIdentity("west-peek"), {
    title: `Tell ${input.resultRecipient ?? "somebody"} something`,
    owner_type: input.ownerId ? "AI" : "UNASSIGNED",
    owner_id: input.ownerId ?? undefined,
    priority: "NORMAL",
    firm_scope: "west-peek",
    prompt: input.prompt ?? undefined,
    result_recipient: input.resultRecipient ?? undefined,
    preview_first: input.previewFirst ?? undefined,
    kind: "PARTNER_MESSAGE",
  });
  if (input.previewOwnerId) {
    await env.WP_OS_DB.prepare("UPDATE work_card SET preview_owner_id = ?2 WHERE id = ?1")
      .bind(created.id, input.previewOwnerId)
      .run();
  }
  if (input.requestedByEmail) {
    await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = ?2 WHERE id = ?1")
      .bind(created.id, input.requestedByEmail)
      .run();
  }
  const row = await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1")
    .bind(created.id)
    .first<Record<string, unknown>>();
  return {
    id: created.id,
    title: String(row!.title),
    kind: "PARTNER_MESSAGE",
    owner_id: (row!.owner_id as string | null) ?? null,
    state: String(row!.state),
    work_attempts: 0,
    firm_scope: "west-peek",
    requested_by_email: (row!.requested_by_email as string | null) ?? null,
    preview_first: (row!.preview_first as number | null) ?? null,
    result_recipient: (row!.result_recipient as string | null) ?? null,
    preview_owner_id: (row!.preview_owner_id as string | null) ?? null,
    prompt: (row!.prompt as string | null) ?? null,
    next_action: (row!.next_action as string | null) ?? null,
  };
}

async function cardRow(id: string): Promise<Record<string, unknown>> {
  return (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Record<string, unknown>>())!;
}

const compose = (text: string) => async () => ({ ok: true, text: `SUBJECT: a quick note for you\n\nHi there,\n\n${text}\n\nWesley`, detail: "ok" });

describe("parsePartnerMessageAsk", () => {
  it("reads the employee, the registered partner and the instruction", () => {
    const ask = parsePartnerMessageAsk("", "Walker, tell Scooter: here's the candidate's email, here's what's fixed.");
    expect(ask).not.toBeNull();
    expect(ask!.employeeName).toBe("Walker");
    expect(ask!.partner.firstName).toBe("Scooter");
    expect(ask!.instruction).toBe("here's the candidate's email, here's what's fixed.");
  });

  it("falls back to the subject when the body does not match", () => {
    const ask = parsePartnerMessageAsk("Wren, tell Sequoia: the numbers are in.", "see below");
    expect(ask).not.toBeNull();
    expect(ask!.employeeName).toBe("Wren");
    expect(ask!.partner.firstName).toBe("Sequoia");
  });

  it("is null when the named partner is not a registered Managing Partner", () => {
    // "Bob" is nobody the registry knows — never an arbitrary address.
    expect(parsePartnerMessageAsk("", "Walker, tell Bob: hey there")).toBeNull();
  });

  it("is null for ordinary prose with no partner-message shape", () => {
    expect(parsePartnerMessageAsk("re: the deck", "Can you take a look at this by Friday?")).toBeNull();
  });

  it("is null when there is nothing to say after the colon", () => {
    expect(parsePartnerMessageAsk("", "Walker, tell Scooter:   ")).toBeNull();
  });
});

describe("runPartnerMessageCard — the real send door", () => {
  it("files a real preview through the real filePreview() when the card is marked preview-first", async () => {
    const sent: Sent[] = [];
    captureFetch(sent);
    const card = await makeCard({
      ownerId: "aie_walker",
      resultRecipient: "Scooter",
      prompt: "Nora Motaweh's email is nora.motaweh@example.com, and the parsing bug that lost your reply is fixed.",
      previewFirst: true,
      previewOwnerId: SEQUOIA_ID,
      requestedByEmail: SEQUOIA_EMAIL,
    });

    const out = await runPartnerMessageCard(env, card, {
      interpret: saidNothing,
      compose: compose("Nora's email is nora.motaweh@example.com. The bug that lost your reply is fixed, sorry about that."),
    });
    expect(out.finished).toBe(true);
    expect(out.blocked).toBe(false);

    // A REAL preview_approval row, written by the real filePreview() inside sendOrPreview() — not
    // a stand-in. Addressed to Scooter; owned by Sequoia, who ticked "Show me first?".
    const approval = await env.WP_OS_DB.prepare(
      "SELECT * FROM preview_approval WHERE work_card_id = ?1",
    )
      .bind(card.id)
      .first<Record<string, unknown>>();
    expect(approval).not.toBeNull();
    expect(approval!.state).toBe("PENDING");
    expect(approval!.employee).toBe("Walker");
    expect(approval!.recipient).toBe(SCOOTER_EMAIL);
    expect(approval!.owner_firm_user_id).toBe(SEQUOIA_ID);
    expect(approval!.lane_reason).toBe("ASKED_FOR");
    expect(String(approval!.body_text)).toContain("nora.motaweh@example.com");
    expect(String(approval!.card_kind)).toBe("PARTNER_MESSAGE");

    const finished = await cardRow(card.id);
    expect(finished.state).toBe("DONE");

    // Nothing has reached SCOOTER yet — that is the whole point of "show me first". filePreview()
    // has emailed SEQUOIA the one-tap approve link (the real `filePreview()` behaviour, not a
    // stand-in), which is the only send so far.
    expect(sent.length).toBe(1);
    expect(sent[0]!.to).toEqual([SEQUOIA_EMAIL]);

    // THE SAME HOME/APPROVAL FLOW EVERY OTHER EMPLOYEE EMAIL GOES THROUGH: decidePreview(), the one
    // decision path both Home and the email link call.
    const decided = await decidePreview(env, approval!.id as string, {
      action: "SEND",
      byFirmUserId: SEQUOIA_ID,
      via: "HOME",
    });
    expect(decided.sent).toBe(true);
    expect(sent.length).toBe(2);
    expect(sent[1]!.to).toEqual([SCOOTER_EMAIL]);
    expect(sent[1]!.text).toContain("nora.motaweh@example.com");
  });

  it("sends straight to the partner, with no preview, when the card was not marked show-me-first", async () => {
    const sent: Sent[] = [];
    captureFetch(sent);
    const card = await makeCard({
      ownerId: "aie_wren",
      resultRecipient: "Sequoia",
      prompt: "Tell her the Q3 packet is filed.",
      requestedByEmail: SCOOTER_EMAIL,
    });

    const out = await runPartnerMessageCard(env, card, {
      interpret: saidNothing,
      compose: compose("The Q3 packet is filed and ready for you to look at."),
    });
    expect(out.finished).toBe(true);

    const approval = await env.WP_OS_DB.prepare("SELECT id FROM preview_approval WHERE work_card_id = ?1")
      .bind(card.id)
      .first();
    expect(approval).toBeNull();
    expect(sent.length).toBe(1);
    expect(sent[0]!.to).toEqual([SEQUOIA_EMAIL]);
    // Scooter's own words to Sequoia are EMAILED, never held on the page (26 Dec 2026).
    expect((sent[0] as Sent & { held?: boolean }).held).toBeUndefined();

    const finished = await cardRow(card.id);
    expect(finished.state).toBe("DONE");
  });

  it("a message the send door refuses is BLOCKED with the door's reason, never DONE as delivered (wc_0afbb4c8)", async () => {
    const sent: Sent[] = [];
    captureFetch(sent);
    const card = await makeCard({ ownerId: "aie_walker", resultRecipient: "Scooter", prompt: "the workshops answer", requestedByEmail: SEQUOIA_EMAIL });
    const out = await runPartnerMessageCard(env, card, {
      interpret: saidNothing,
      compose: compose("The Workshops tile reads its events from /api/workshops and shows each one until it ends."),
    });
    expect(sent).toHaveLength(0);
    expect(out.finished).toBe(false);
    const row = await cardRow(card.id);
    expect(row.state).toBe("BLOCKED");
    expect(String(row.block_reason ?? "") + String(row.next_action ?? "") + String(row.block_context ?? "") + String(row.description ?? "")).toMatch(/not sent/);
    // The words were turned down, so it is a question for whoever asked, with a way to answer.
    expect(row.block_reason).toBe("a_question_for_you");
    expect(row.block_who).toBe("SEQUOIA");
    expect(String(row.block_actions_json)).toContain("ANSWER");
    const ev = await env.WP_OS_DB.prepare("SELECT 1 AS x FROM event_record WHERE object_id = ?1 AND event_type = 'partner_message.delivered'").bind(card.id).first();
    expect(ev).toBeNull();
  });

  it("a mail provider that fails is our fault: the card blocks on an engineer and asks the partner for nothing", async () => {
    vi.stubGlobal("fetch", async () => new Response("upstream is down", { status: 503 }));
    const card = await makeCard({ ownerId: "aie_walker", resultRecipient: "Scooter", prompt: "the packet is filed", requestedByEmail: SEQUOIA_EMAIL });
    const out = await runPartnerMessageCard(env, card, { interpret: saidNothing, compose: compose("The Q3 packet is filed and ready for you to look at.") });
    expect(out.finished).toBe(false);
    const row = await cardRow(card.id);
    expect(row.state).toBe("BLOCKED");
    expect(row.block_who).toBe("ENGINEER");
    expect(String(row.block_actions_json)).not.toMatch(/ANSWER|CHANGE|DROP/);
    expect(String(row.block_raw)).toMatch(/not sent/);
  });

  it("BLOCKS, and sends nothing, when the named employee does not exist", async () => {
    const card = await makeCard({ ownerId: null, resultRecipient: "Scooter", prompt: "say hi" });
    // Force an owner_id that names nobody real — the shape a hand-edited or malformed card carries.
    await env.WP_OS_DB.prepare("UPDATE work_card SET owner_type = 'AI', owner_id = 'aie_nobody' WHERE id = ?1")
      .bind(card.id)
      .run();
    const fresh = { ...card, owner_id: "aie_nobody" };

    const out = await runPartnerMessageCard(env, fresh, { interpret: saidNothing, compose: compose("hi") });
    expect(out.blocked).toBe(true);
    expect(out.finished).toBe(false);

    const row = await cardRow(card.id);
    expect(row.state).toBe("BLOCKED");
    expect(String(row.next_action)).toMatch(/not on the roster|nobody real/i);

    const approval = await env.WP_OS_DB.prepare("SELECT id FROM preview_approval WHERE work_card_id = ?1")
      .bind(card.id)
      .first();
    expect(approval).toBeNull();
  });

  it("a reader whose seats were all down is a failed go the sweep retries, never BLOCKED as 'the brief is missing' (the 11-day November card)", async () => {
    const card = await makeCard({ ownerId: "aie_porter", resultRecipient: "Scooter", prompt: "tell him the venue moved to the loft" });
    let composed = 0;
    const down: Interpreter = async () => ({ ok: false, text: "", aiRunId: null, model: null, detail: "Claude did not answer and the Codex seat was unavailable" });
    const hi = compose("hi");
    const out = await runPartnerMessageCard(env, card, { interpret: down, compose: (async (...a: Parameters<typeof hi>) => ((composed += 1), hi(...a))) as typeof hi });
    expect(out).toMatchObject({ finished: false, blocked: false });
    expect(out.detail).toMatch(/could not be read/);
    expect(composed, "nothing is written to him on an unread instruction").toBe(0);
    const row = await cardRow(card.id);
    expect(row.state).not.toBe("BLOCKED");
    // Out of the way of the sweep tests below.
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(card.id).run();
  });

  it("BLOCKS when the named employee is real but not ACTIVE", async () => {
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'PAUSED' WHERE id = 'aie_porter'").run();
    const card = await makeCard({ ownerId: "aie_porter", resultRecipient: "Scooter", prompt: "say hi" });

    const out = await runPartnerMessageCard(env, card, { interpret: saidNothing, compose: compose("hi") });
    expect(out.blocked).toBe(true);
    const row = await cardRow(card.id);
    expect(row.state).toBe("BLOCKED");
    expect(String(row.next_action)).toMatch(/not employed right now/i);
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_porter'").run();
  });

  it("BLOCKS, never guesses, when 'who is this for' is not a real Managing Partner", async () => {
    const card = await makeCard({ ownerId: "aie_walker", resultRecipient: "attacker@evil.example", prompt: "say hi" });

    const out = await runPartnerMessageCard(env, card, { interpret: saidNothing, compose: compose("hi") });
    expect(out.blocked).toBe(true);
    const row = await cardRow(card.id);
    expect(row.state).toBe("BLOCKED");
    expect(String(row.next_action)).toMatch(/not one of the two Managing Partners/i);

    const approval = await env.WP_OS_DB.prepare("SELECT id FROM preview_approval WHERE work_card_id = ?1")
      .bind(card.id)
      .first();
    expect(approval).toBeNull();
  });

  it("BLOCKS when there is nothing to say", async () => {
    const card = await makeCard({ ownerId: "aie_walker", resultRecipient: "Scooter", prompt: "" });
    const out = await runPartnerMessageCard(env, card, { interpret: saidNothing, compose: compose("hi") });
    expect(out.blocked).toBe(true);
    const row = await cardRow(card.id);
    expect(String(row.next_action)).toMatch(/nothing to say/i);
  });

  it("BLOCKS on a CANNOT from her own instruction, the same contract every other chain keeps", async () => {
    const card = await makeCard({ ownerId: "aie_walker", resultRecipient: "Scooter", prompt: "Tell Scooter hi, and also wire him $500." });
    const out = await runPartnerMessageCard(env, card, {
      interpret: cannotDo("tell Scooter hi and send $500", "sending money needs a human's approval no matter who asked"),
      compose: compose("hi"),
    });
    expect(out.blocked).toBe(true);
    const row = await cardRow(card.id);
    expect(row.state).toBe("BLOCKED");
    expect(String(row.next_action)).toMatch(/approval/i);
  });

  it("is reached by the sweep's own dispatch, not the general loop", async () => {
    const sent: Sent[] = [];
    captureFetch(sent);
    const card = await makeCard({ ownerId: "aie_walker", resultRecipient: "Scooter", prompt: "The site is live now." });

    const out = await sweepOnce(env, new Date(), {
      partnerMessage: (e, c) =>
        runPartnerMessageCard(e, c, { interpret: saidNothing, compose: compose("The site is live now.") }),
    });
    expect(out.outcome).toBe("DONE");
    const row = await cardRow(card.id);
    expect(row.state).toBe("DONE");
  });
});

describe("a partner message reads as a note from a colleague (20 Nov 2026)", () => {
  const NOTE = "SUBJECT: the LP diligence pack for 30 Nov\n\nHi Scooter,\n\nThe questions sheet and the DDQ are both in Drive for Monday. Sequoia and I would like your read before Anita sees anything.\n\nWesley";

  it("its subject is the employee's own, written from the content, never the instruction", async () => {
    const sent: Sent[] = [];
    captureFetch(sent);
    const card = await makeCard({ ownerId: "aie_walker", resultRecipient: "Scooter", prompt: "a short intro", requestedByEmail: SEQUOIA_EMAIL });
    await runPartnerMessageCard(env, card, { interpret: saidNothing, compose: async () => ({ ok: true, text: NOTE.replace(/Wesley$/, "Walker"), detail: "ok" }) });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe("Walker here: the LP diligence pack for 30 Nov");
    expect(sent[0]!.subject).not.toMatch(/tell /i);
  });

  it("its body is the note as written: greeting, sentences, sign-off; no report scaffolding", async () => {
    const sent: Sent[] = [];
    captureFetch(sent);
    const card = await makeCard({ ownerId: "aie_walker", resultRecipient: "Scooter", prompt: "the pack is ready", requestedByEmail: SEQUOIA_EMAIL });
    await runPartnerMessageCard(env, card, { interpret: saidNothing, compose: async () => ({ ok: true, text: NOTE.replace(/Wesley$/, "Walker"), detail: "ok" }) });
    const body = sent[0]!.text;
    expect(body.startsWith("Hi Scooter,")).toBe(true);
    expect(body.trim().endsWith("Walker")).toBe(true);
    expect(body).not.toMatch(/TL;DR|The message|I was asked to send you this|\*\*/);
  });

  it("finishing it sends no second \"done\" receipt to the partner who asked", async () => {
    const sent: Sent[] = [];
    captureFetch(sent);
    const card = await makeCard({ ownerId: "aie_walker", resultRecipient: "Scooter", prompt: "the pack is ready", requestedByEmail: SEQUOIA_EMAIL });
    const out = await sweepOnce(env, new Date(), {
      partnerMessage: (e, c) => runPartnerMessageCard(e, c, { interpret: saidNothing, compose: async () => ({ ok: true, text: NOTE.replace(/Wesley$/, "Walker"), detail: "ok" }) }),
    });
    expect(out.outcome).toBe("DONE");
    expect((await cardRow(card.id)).state).toBe("DONE");
    expect(sent.map((m) => m.to), "the note to Scooter, and nothing to Sequoia").toEqual([[SCOOTER_EMAIL]]);
  });
});

describe("the email door — \"Walker, tell Scooter: …\"", () => {
  async function firstDescendant(cardId: string): Promise<Record<string, unknown> | null> {
    return env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE assigned_from_card_id = ?1 ORDER BY created_at DESC LIMIT 1")
      .bind(cardId)
      .first<Record<string, unknown>>();
  }

  it("keeps an instruction mentioning Walker on the sending partner’s own chief session", async () => {
    const id = await openAssignmentCard(env, {
      subject: "quick one A",
      partnerAddress: SEQUOIA_EMAIL,
      chiefOfStaff: "Wren",
      raw: "Walker, tell Scooter: the parsing bug is fixed.",
      limits: EMAILED_TASK_LIMITS,
      emlKey: null,
    });
    expect(await cardRow(id)).toMatchObject({ owner_id: "aie_wren", kind: "PARTNER_SESSION", result_recipient: null });
    expect(await firstDescendant(id)).toBeNull();
  });

  it("keeps a request to Wren in the original words without setting a recipient", async () => {
    const id = await openAssignmentCard(env, {
      subject: "quick one B",
      partnerAddress: SEQUOIA_EMAIL,
      chiefOfStaff: "Wren",
      raw: "Wren, tell Scooter: the Q3 packet is filed.",
      limits: EMAILED_TASK_LIMITS,
      emlKey: null,
    });
    expect(await cardRow(id)).toMatchObject({ kind: "PARTNER_SESSION", owner_id: "aie_wren", result_recipient: null });
    const session = await env.WP_OS_DB.prepare("SELECT request_text FROM partner_session WHERE work_card_id = ?1").bind(id).first<string>("request_text");
    expect(session).toContain("the Q3 packet is filed");
  });

  it("fails closed with a clear reason when the named employee does not exist", async () => {
    const cardId = await openAssignmentCard(env, {
      subject: "quick one C",
      partnerAddress: SEQUOIA_EMAIL,
      chiefOfStaff: "Wren",
      raw: "Nobody, tell Scooter: this should not go anywhere.",
      limits: EMAILED_TASK_LIMITS,
      emlKey: null,
      readWords: givesTo("Nobody"),
    });
    const row = await cardRow(cardId);
    // Left as an ordinary assignment card — no PARTNER_MESSAGE kind was stamped, and the reason is
    // written where the chief of staff (and a partner reading the card) can see it.
    expect(row.kind ?? null).toBeNull();
    expect(String(row.next_action)).toMatch(/could not be handed to them/i);
  });

  /*
   * PRODUCTION, 9 Oct 2026 23:52Z (card wc_824ebb0a). A partner-message ask whose CONTENT named a
   * preview host and said "the live site" was read as a web property change on "westpeek.live,
   * voting.topbarz.xyz", because the property parse ran first. "<Employee>, tell <Partner>: …" is
   * unambiguous: what it mentions inside is content to relay, never a job.
   */
  const RELAY_BODY =
    `Sequoia asked me to send you this note. First, sorry: the "New preview ready" email you got links to the site root instead of the two pages that changed. Here they are directly: the entry page https://work-wpc-739461bd.topbarz-voting.pages.dev/entry and the rules page https://work-wpc-739461bd.topbarz-voting.pages.dev/rules (preview data, not the live site). That "New preview ready" email is still the one to answer: reply "approved" on it to put the entry page live, or "changes: ..." with what to adjust. Second, your sister is tailing this project and she noticed that both /entry and /rules link out to www.topbarz.xyz (the brand header), so the path exists in one direction only: contest pages -> homepage, never homepage -> contest pages; and the voting page does not link to /entry or /rules either. Do you want a link to these pages on the homepage, and also on the voting page? Reply yes or no on this email.`;

  async function webPropertyCards(): Promise<number> {
    const r = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM web_property_change").first<{ n: number }>();
    return Number(r?.n ?? 0);
  }

  it("reads 'Porter, tell Scooter: …' as a message to relay even when its content names a site and 'the live site' (wc_824ebb0a)", async () => {
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_porter'").run();
    captureFetch([]);
    const before = await webPropertyCards();
    const chiefCardId = await openAssignmentCard(env, {
      subject: "Porter, tell Scooter: preview links for /entry and /rules, and the homepage question",
      partnerAddress: SEQUOIA_EMAIL,
      chiefOfStaff: "Wren",
      raw: `Porter, tell Scooter: ${RELAY_BODY}`,
      limits: EMAILED_TASK_LIMITS,
      emlKey: null,
      readWords: givesTo("Porter"),
    });
    const chief = await cardRow(chiefCardId);
    expect(String(chief.description)).toMatch(/Handed to Porter/);
    expect(String(chief.description)).not.toMatch(/web property change/i);
    const handed = await firstDescendant(chiefCardId);
    expect(handed).not.toBeNull();
    expect(handed!.kind).toBe("PARTNER_MESSAGE");
    expect(handed!.owner_id).toBe("aie_porter");
    expect(handed!.result_recipient).toBe(SCOOTER_EMAIL);
    expect(String(handed!.prompt)).toContain("https://work-wpc-739461bd.topbarz-voting.pages.dev/entry");
    expect(String(handed!.prompt)).toContain("https://work-wpc-739461bd.topbarz-voting.pages.dev/rules");
    expect(String(handed!.prompt)).toContain("on the homepage");
    expect(await webPropertyCards(), "no web property change may open").toBe(before);
  });

  it("still reads the same text WITHOUT 'Porter, tell Scooter:' as a web property change (nothing else moved)", async () => {
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_porter'").run();
    captureFetch([]);
    const before = await webPropertyCards();
    const chiefCardId = await openAssignmentCard(env, {
      subject: "preview links for /entry and /rules, and the homepage question",
      partnerAddress: SEQUOIA_EMAIL,
      chiefOfStaff: "Wren",
      // 19 Nov 2026: "not the live site" is a negated mention and names nothing; the same note naming a site
      // plainly is still a web property change without the "tell Scooter:" prefix. 21 Nov 2026: "the live
      // site" is ordinary English (production) and names no property, so the plain naming is the address.
      raw: RELAY_BODY.replace("(preview data, not the live site)", "(preview data; westpeek.live is unchanged)"),
      limits: EMAILED_TASK_LIMITS,
      emlKey: null,
      readWords: modelRead,
    });
    const chief = await cardRow(chiefCardId);
    expect(String(chief.description)).toMatch(/web property change/i);
    expect(await webPropertyCards()).toBe(before + 1);
    const handed = await firstDescendant(chiefCardId);
    expect(handed!.kind ?? null).not.toBe("PARTNER_MESSAGE");
  });

  it("does not match, and falls through to an ordinary assignment (a partner session on the chief's desk), when the named partner is not real", async () => {
    const cardId = await openAssignmentCard(env, {
      subject: "quick one D",
      partnerAddress: SEQUOIA_EMAIL,
      chiefOfStaff: "Wren",
      raw: "Walker, tell Bob: this is not a partner message.",
      limits: EMAILED_TASK_LIMITS,
      emlKey: null,
    });
    const row = await cardRow(cardId);
    expect(row.kind, "never a PARTNER_MESSAGE").toBe("PARTNER_SESSION");
    expect(row.owner_id).toBe("aie_wren");
  });
});

/**
 * THE SUBJECT READS LIKE A PERSON WROTE IT (9 Oct 2026, card wc_222a10a1). The title used to be the
 * first hard-wrapped LINE of the email body, so the subject went out as "Porter: Tell Scooter: Sequoia
 * asked me to pass along a note — nothing" — cut mid-sentence with no mark. It is now her first
 * clause, unwrapped, cut at a clause or word boundary, with "…" whenever it was shortened.
 */
describe("the partner-message title and subject (wc_222a10a1)", () => {
  // Exactly how a mail client hard-wraps the plain-text body at ~70 columns.
  const WRAPPED =
    "Porter, tell Scooter: Sequoia asked me to pass along a note — nothing\n" +
    "to do, just something to keep in mind. The contest pages are live on preview\n" +
    "and she will look at them tomorrow.";

  async function firstDescendant(cardId: string): Promise<Record<string, unknown> | null> {
    return env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE assigned_from_card_id = ?1 ORDER BY created_at DESC LIMIT 1")
      .bind(cardId)
      .first<Record<string, unknown>>();
  }

  it("opens the card with her first clause, cut readably, never the first wrapped line", async () => {
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_porter'").run();
    captureFetch([]);
    const chiefCardId = await openAssignmentCard(env, {
      subject: "a note for Scooter",
      partnerAddress: SEQUOIA_EMAIL,
      chiefOfStaff: "Wren",
      raw: WRAPPED,
      limits: EMAILED_TASK_LIMITS,
      emlKey: null,
      readWords: givesTo("Porter"),
    });
    const handed = await firstDescendant(chiefCardId);
    expect(handed!.kind).toBe("PARTNER_MESSAGE");
    const title = String(handed!.title);
    expect(title).not.toBe("Tell Scooter: Sequoia asked me to pass along a note — nothing");
    expect(title).toBe("Tell Scooter: Sequoia asked me to pass along a note…");
    const subject = execSubject("Porter", title);
    expect(subject).toBe("Porter: Tell Scooter: Sequoia asked me to pass along a note…");
    expect(subject.length).toBeLessThanOrEqual(70);
  });

  it("keeps a short first sentence whole and adds no ellipsis", () => {
    expect(partnerMessageTitle("Scooter", "The deck is in the drive. Nothing else.")).toBe("Tell Scooter: The deck is in the drive");
  });

  it("never cuts mid-word, and marks every cut with an ellipsis", () => {
    const long = "Antidisestablishmentarianism notwithstanding everything considered thoroughly beforehand anyway";
    const title = partnerMessageTitle("Sequoia", long);
    expect(title.length).toBeLessThanOrEqual(60);
    expect(title.endsWith("…")).toBe(true);
    const kept = title.slice("Tell Sequoia: ".length, -1);
    expect(long.startsWith(kept)).toBe(true);
    expect(long.charAt(kept.length)).toBe(" ");
  });

  it("execSubject cuts an over-long title at a word boundary, never mid-word", () => {
    const subject = execSubject("Porter", "A considerably longer title than any subject line should carry, really quite long");
    expect(subject.length).toBeLessThanOrEqual(76);
    expect(subject.endsWith("…")).toBe(true);
    expect(subject).toBe("Porter: A considerably longer title than any subject line should carry…");
  });
});

/**
 * A REPLY TO A PARTNER MESSAGE GOES TO THE PARTNER WHO ASKED FOR IT (owner, 9 Oct 2026).
 *
 * Old behaviour, traced: the token matched the DONE card (emailThread.ts `steerFromReply`), the card
 * was neither BLOCKED nor OPEN, so `handleReplyOnClosedCard` took it — and returned at once for a
 * reply with no question in it (silently dropped: only a `work_steer` row nothing reads for this
 * kind), or raised an in-app notification for a question. Sequoia, whose note it was, never got it.
 */
describe("a reply to a partner message (DONE card) is relayed to the partner who asked", () => {
  const GOOD_AUTH = (who: string) => `mx.cloudflare.net; spf=pass smtp.mailfrom=${who}; dkim=pass header.d=westpeek.ventures; dmarc=pass`;
  interface Mail { to: string[]; subject: string; text: string; headers?: Record<string, string>; held?: true }

  function capture(mails: Mail[]): void {
    seeHeld((n) => mails.push({ ...n, to: [n.to] } as Mail));
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url).includes("api.resend.com")) throw new Error(`unexpected request to ${String(url)}`);
      mails.push(JSON.parse(String(init?.body)) as Mail);
      return new Response(JSON.stringify({ id: `re_${mails.length}` }), { status: 200 });
    });
  }
  async function cardCount(): Promise<number> {
    return Number((await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card").first<{ n: number }>())?.n ?? 0);
  }
  function scooterReplies(token: string, written: string) {
    const raw = [`From: ${SCOOTER_EMAIL}`, "To: os@joinwestpeek.com", "Subject: Re: Porter: Tell Scooter: a note", "", written, "", "On Thu, Porter wrote:", "> Sequoia asked me to pass along a note"].join("\n");
    return steerFromReply(env, {
      fromHeader: `<${SCOOTER_EMAIL}>`,
      authenticationResults: GOOD_AUTH(SCOOTER_EMAIL),
      subject: "Re: Porter: Tell Scooter: a note",
      raw,
      inReplyTo: threadReference(token),
      references: threadReference(token),
      emlKey: null,
    });
  }

  it("lands on the same DONE card, emails Sequoia once, and opens no new card", async () => {
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_porter'").run();
    const mails: Mail[] = [];
    capture(mails);
    const card = await makeCard({ ownerId: "aie_porter", resultRecipient: "Scooter", prompt: "Sequoia asked me to pass along a note — nothing to do.", requestedByEmail: SEQUOIA_EMAIL });
    expect((await runPartnerMessageCard(env, card, { interpret: saidNothing, compose: compose("Sequoia asked me to pass along a note: the contest pages are on preview.") })).finished).toBe(true);
    expect((await cardRow(card.id)).state).toBe("DONE");
    expect(mails).toHaveLength(1);
    const token = (await env.WP_OS_DB.prepare("SELECT token FROM email_thread WHERE object_id = ?1 ORDER BY created_at DESC LIMIT 1").bind(card.id).first<{ token: string }>())!.token;

    const before = await cardCount();
    const out = await scooterReplies(token, "Thanks — tell her I will look at them tonight.");
    expect(out.steered).toBe(true);
    expect(out.thread?.object_id).toBe(card.id);
    expect(await cardCount(), "no new card").toBe(before);

    const relayed = mails.slice(1);
    expect(relayed, "Sequoia gets the reply by email").toHaveLength(1);
    expect(relayed[0]!.held, "a real email, not a note held for the OS page").toBeUndefined();
    expect(relayed[0]!.to).toEqual([SEQUOIA_EMAIL]);
    expect(relayed[0]!.subject).toBe("Porter: Scooter replied to your note");
    expect(relayed[0]!.text).toContain("tell her I will look at them tonight");
    const note = await env.WP_OS_DB.prepare("SELECT body FROM work_card_note WHERE work_card_id = ?1 AND body LIKE ?2").bind(card.id, `${PARTNER_MESSAGE_REPLY_NOTE_PREFIX}%`).first<{ body: string }>();
    expect(note?.body).toContain("tonight");
    expect(String((await cardRow(card.id)).description)).toMatch(/Scooter replied to this message; relayed to Sequoia by email/);
    expect((await cardRow(card.id)).state, "never re-opened: the sweep would send the message again").toBe("DONE");

    // The same reply processed twice is ONE email.
    await scooterReplies(token, "Thanks — tell her I will look at them tonight.");
    expect(mails.slice(1)).toHaveLength(1);
    expect(await cardCount()).toBe(before);
  });

  it("a preview-first message that was approved carries a thread token, so its reply lands on the card too", async () => {
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_porter'").run();
    const mails: Mail[] = [];
    capture(mails);
    const card = await makeCard({ ownerId: "aie_porter", resultRecipient: "Scooter", prompt: "Tell him the rules page is up.", previewFirst: true, previewOwnerId: SEQUOIA_ID, requestedByEmail: SEQUOIA_EMAIL });
    await runPartnerMessageCard(env, card, { interpret: saidNothing, compose: compose("The rules page is up on the preview.") });
    const approval = await env.WP_OS_DB.prepare("SELECT id FROM preview_approval WHERE work_card_id = ?1").bind(card.id).first<{ id: string }>();
    expect((await decidePreview(env, approval!.id, { action: "SEND", byFirmUserId: SEQUOIA_ID, via: "HOME" })).sent).toBe(true);
    const toScooter = mails.filter((m) => m.to[0] === SCOOTER_EMAIL);
    expect(toScooter).toHaveLength(1);
    const ref = toScooter[0]!.headers?.References ?? "";
    const token = /<(wpt_[^@>]+)@/.exec(ref)?.[1];
    expect(token, "the approved send carries a wpt_ thread token").toBeTruthy();
    const thread = await env.WP_OS_DB.prepare("SELECT object_id FROM email_thread WHERE token = ?1").bind(token!).first<{ object_id: string }>();
    expect(thread?.object_id).toBe(card.id);
    const before = await cardCount();
    await scooterReplies(token!, "Got it, looks good.");
    expect(await cardCount()).toBe(before);
    expect(mails.filter((m) => m.to[0] === SEQUOIA_EMAIL && /Scooter replied to your note/.test(m.subject))).toHaveLength(1);
  });
});

describe("tell both partners: the email-partner door on any work card (24 Nov 2026)", () => {
  it("reads \"both\", \"the partners\" and the two names, and never a stranger or the same partner twice", () => {
    const both = parsePartnerMessageAsk("", "Walker, tell both: the DDQ is ready.");
    expect(both?.partner.email).toBe(SEQUOIA_EMAIL);
    expect(both?.copy?.email).toBe(SCOOTER_EMAIL);
    expect(parsePartnerMessageAsk("", "Walker, tell the partners: x")?.copy).not.toBeNull();
    expect(parsePartnerMessageAsk("", "Walker, tell both partners: x")?.copy).not.toBeNull();
    const named = parsePartnerMessageAsk("", "Preston, tell Scooter and Sequoia: the deck is in the same preview.");
    expect(named?.partner.email).toBe(SCOOTER_EMAIL);
    expect(named?.copy?.email).toBe(SEQUOIA_EMAIL);
    expect(parsePartnerMessageAsk("", "Preston, tell Scooter & Sequoia: x")?.copy?.email).toBe(SEQUOIA_EMAIL);
    expect(parsePartnerMessageAsk("", "Walker, tell Scooter and Nora: x")).toBeNull();
    expect(parsePartnerMessageAsk("", "Walker, tell Scooter and Scooter: x")).toBeNull();
    expect(parsePartnerMessageAsk("", "Walker, tell Scooter: x")?.copy).toBeNull();
  });

  it("copies both partners on an explicitly addressed specialist’s message card", async () => {
    const id = await openAssignmentCard(env, {
      subject: "both one",
      partnerAddress: SEQUOIA_EMAIL,
      chiefOfStaff: "Wren",
      raw: "Porter, tell Scooter and Sequoia: the Q3 packet is filed.",
      limits: EMAILED_TASK_LIMITS,
      emlKey: null,
      readWords: givesTo("Porter"),
    });
    const handed = await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE assigned_from_card_id = ?1").bind(id).first<Record<string, unknown>>();
    expect(handed).toMatchObject({ kind: "PARTNER_MESSAGE", owner_id: "aie_porter", result_recipient: SCOOTER_EMAIL });
    expect(JSON.parse(String(handed?.cc_emails))).toEqual([SEQUOIA_EMAIL]);
    expect(String(handed?.title)).toMatch(/^Tell Scooter and Sequoia: /);
  });

  it("the runner sends ONE email to the partner with the other copied, and the employee greets both", async () => {
    const sent: Sent[] = [];
    captureFetch(sent);
    const card = await makeCard({ ownerId: "aie_walker", resultRecipient: "Scooter", prompt: "the deck is in the same preview", requestedByEmail: SEQUOIA_EMAIL });
    const { recordMessageCopy } = await import("../src/worker/services/ccPartners");
    await recordMessageCopy(env, card.id, SEQUOIA_EMAIL);
    let prompt = "";
    const out = await runPartnerMessageCard(env, card, {
      interpret: saidNothing,
      compose: async (_e, _a, p) => ((prompt = p), { ok: true, text: "SUBJECT: the deck\n\nHi Scooter and Sequoia,\n\nIt is in the same preview.\n\nWalker", detail: "ok" }),
    });
    expect(out.finished).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toEqual([SCOOTER_EMAIL]);
    expect(sent[0]!.cc).toEqual([SEQUOIA_EMAIL]);
    expect(prompt).toContain("Hi Scooter and Sequoia,");
    expect(String((await cardRow(card.id)).description)).toContain(`${SEQUOIA_EMAIL} copied`);
  });

  it("a stranger in cc_emails is never copied: partner addresses only", async () => {
    const sent: Sent[] = [];
    captureFetch(sent);
    const card = await makeCard({ ownerId: "aie_walker", resultRecipient: "Scooter", prompt: "hello", requestedByEmail: SEQUOIA_EMAIL });
    await env.WP_OS_DB.prepare("UPDATE work_card SET cc_emails = ?2 WHERE id = ?1").bind(card.id, JSON.stringify(["lp@example.org"])).run();
    await runPartnerMessageCard(env, card, { interpret: saidNothing, compose: compose("hello") });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.cc ?? []).toEqual([]);
  });
});
