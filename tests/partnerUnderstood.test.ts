import { firstRead } from "./helpers/aiShapes";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { heldForOwner } from "./helpers/ownerPage";
import { handleInboundEmail } from "../src/worker/effects/inboundEmail";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";
import { INTAKE_MAILBOX } from "../src/shared/intake/emailTriggers";
import { claimNextCard, sweepOnce } from "../src/worker/services/workSweep";
import { raiseUnacknowledgedMail, sendUnderstoodReplies, parseUnderstood, briefBlockFor, holdsOf, questionsOf, sentencesOf, structuredAsks, understand, type SeatRead } from "../src/worker/services/partnerUnderstood";
import { threadRootFor } from "../src/worker/services/requestReply";
import type { Env } from "../src/worker/env";

vi.mock("../src/worker/services/requestReply", { spy: true });

/**
 * EMAILING THE OS FEELS LIKE TYPING TO CLAUDE — steps 1 and 7 (14 Nov 2026).
 *
 * Step 1: a partner's email that opens a card gets ONE "Got it" on his thread listing each ask in his words; with no
 * seat it still goes, quoting his sentences, and nothing was sent to a free lane.
 * Step 7: the DONE reply marks every stored ask; a report that leaves one out sends no DONE and re-parks the card.
 */

let t: TestDb;
let env: Env;
const sent: Array<{ to: string; subject: string; text: string }> = [];

const genuineFrom = (address: string): string =>
  `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=westpeek-ventures.20251104.gappssmtp.com header.s=20251104; ` +
  `dmarc=none header.from=westpeek.ventures policy.dmarc=none; ` +
  `spf=pass (${TRUSTED_AUTHSERV_ID}: domain of ${address} designates 2607:f8b0:4864:20::f2e as permitted sender) smtp.mailfrom=${address}; arc=none`;

function deliver(subject: string, body: string): Promise<void> {
  const bytes = new TextEncoder().encode(body);
  const headers = new Headers({ from: '"Sequoia Taylor" <sequoia@westpeek.ventures>', subject, "authentication-results": genuineFrom("sequoia@westpeek.ventures"), "message-id": `<${crypto.randomUUID()}@mail.test>` });
  return handleInboundEmail({ from: "sequoia@westpeek.ventures", to: INTAKE_MAILBOX, headers, raw: new Blob([bytes]).stream(), rawSize: bytes.byteLength }, env);
}

const ASK_1 = "look at Sensori and tell me if it is worth a call";
const ASK_2 = "pull their last two rounds";
const ASK_3 = "draft a two-line intro to Scooter";
const BODY = `Wren, can you ${ASK_1}? Also ${ASK_2}. And ${ASK_3}.`;

async function cardFor(subject: string): Promise<{ id: string; state: string; next_action: string | null }> {
  return (await env.WP_OS_DB.prepare("SELECT id, state, next_action FROM work_card WHERE title LIKE ?1 ORDER BY created_at DESC LIMIT 1").bind(`%${subject}%`).first<{ id: string; state: string; next_action: string | null }>())!;
}

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_DOCUMENTS: t.docs, WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string };
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

describe("step 1: Got it, in his words", () => {
  it("a 3-ask email gets exactly one Got it, to the partner only, with each ask quoted in his words", async () => {
    await deliver("Sensori", BODY);
    const card = await cardFor("Sensori");
    expect(sent).toHaveLength(0);
    const read: SeatRead = async () => ({ ok: true, detail: "ok", text: firstRead({ asks: [ASK_1, ASK_2, ASK_3, `something he never wrote`], next: `Wren looks at Sensori first.` }) });
    // Reading his email makes the work sweep due at once, so his card starts on the next minute's tick (wc_55eb94a3).
    const sweepDue = async () => (await env.WP_OS_DB.prepare("SELECT next_run_at FROM scheduled_job WHERE job_key = 'employee_work_sweep'").first<{ next_run_at: string }>())!.next_run_at;
    await env.WP_OS_DB.prepare("UPDATE scheduled_job SET next_run_at = '2099-01-01T00:00:00.000Z' WHERE job_key = 'employee_work_sweep'").run();
    expect(await sendUnderstoodReplies(env, new Date(), read)).toBe(1);
    expect(Date.parse(await sweepDue())).toBeLessThanOrEqual(Date.now());
    expect(await sendUnderstoodReplies(env, new Date(), read), "a second tick sends nothing").toBe(0);
    // Her own receipt is on the OS page, never in her inbox (26 Dec 2026).
    expect(sent).toHaveLength(0);
    const got = (await heldForOwner(env)).filter((h) => /got it/i.test(h.title));
    expect(got.map((h) => [h.lane, h.kind])).toEqual([["page", "receipt"]]);
    for (const ask of [ASK_1, ASK_2, ASK_3]) expect(got[0]!.body).toContain(`"${ask}"`);
    expect(got[0]!.body, "an ask that is not his words is dropped").not.toContain("something he never wrote");
    const asks = (await env.WP_OS_DB.prepare("SELECT words FROM partner_ask WHERE work_card_id = ?1 ORDER BY seq").bind(card.id).all<{ words: string }>()).results;
    expect(asks.map((a) => a.words)).toEqual([ASK_1, ASK_2, ASK_3]);
  });

  it("with no model reader nothing is acted on (no Got it, no brief, the card not started), and no free lane was asked; the first model read then sends the one Got it", async () => {
    const before = sent.length;
    await deliver("Northwind", "Please send me the Northwind deck summary. Then book a call with their CFO.");
    let started = 0;
    const general = async () => { started += 1; return { finished: false, blocked: false, detail: "", steps: [] }; };
    await sweepOnce(env, new Date(), { general });
    expect(sent.slice(before).filter((m) => /got it/i.test(m.subject)), "no Got it from the word lists").toHaveLength(0);
    const row = await env.WP_OS_DB.prepare("SELECT u.state, u.detail, u.brief_json FROM partner_understood u JOIN work_card c ON c.id = u.work_card_id WHERE c.title LIKE '%Northwind%'").first<{ state: string; detail: string; brief_json: string | null }>();
    expect(row!.state, "held, waiting for a reader").toBe("CLAIMED");
    expect(row!.detail).toMatch(/^WAITING_FOR_READER/);
    expect(row!.brief_json, "no brief or decision saved without a read").toBeNull();
    const card = await cardFor("Northwind");
    // Only this card could be claimed: an hour on it is still not started.
    await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = '2999-01-01T00:00:00.000Z' WHERE id <> ?1").bind(card.id).run();
    await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(card.id).run();
    expect(await claimNextCard(env, new Date(Date.now() + 60 * 60_000)), "an hour on, the card is still not started").toBeNull();
    await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL").run();
    // The test firm has no seat and no provider: the only thing that may answer is the in-process local mock. A free
    // (or any outside) lane would show as a provider on the run.
    const runs = (await env.WP_OS_DB.prepare("SELECT provider_id, model FROM ai_run WHERE purpose LIKE 'the Got it%'").all<{ provider_id: string | null; model: string | null }>()).results;
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.filter((r) => r.provider_id !== null || r.model !== "mock-local"), "no outside lane was asked").toEqual([]);
    // Past the ten-minute wait she is told, once: no model has read it and nothing has been done with it.
    await raiseUnacknowledgedMail(env, new Date(Date.now() + 15 * 60_000));
    await raiseUnacknowledgedMail(env, new Date(Date.now() + 20 * 60_000));
    const told = (await env.WP_OS_DB.prepare("SELECT title FROM notification WHERE dedupe_key LIKE 'partner_email_no_model_read:%'").all<{ title: string }>()).results;
    expect(told, "one notice per unread email").toHaveLength(1);
    expect(told[0]!.title).toMatch(/no model has read/i);
    // A model reads it on a later tick, well past the old ten-minute fallback: one Got it, in his words.
    const read: SeatRead = async () => ({ ok: true, detail: "ok", reader: "CLAUDE", text: firstRead({ asks: ["Please send me the Northwind deck summary.", "Then book a call with their CFO."], next: "Wren starts with the deck." }) });
    await env.WP_OS_DB.prepare("UPDATE inbound_message SET received_at = ?1 WHERE subject = 'Northwind'").bind(new Date(Date.now() - 2 * 3_600_000).toISOString()).run();
    expect(await sendUnderstoodReplies(env, new Date(), read)).toBe(1);
    expect(sent.slice(before).filter((m) => /got it/i.test(m.subject)), "her receipt is not emailed").toHaveLength(0);
    const mine = (await heldForOwner(env)).filter((h) => /got it/i.test(h.title) && h.body.includes("Northwind"));
    expect(mine.map((h) => h.kind)).toEqual(["receipt"]);
    expect(mine[0]!.body).toContain('"Please send me the Northwind deck summary."');
  });
});

describe("step 7: the DONE reply answers every ask", () => {
  it("a report missing an ask sends no DONE and re-parks the card; a full report sends one DONE marking all three", async () => {
    const card = await cardFor("Sensori");
    await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL, waiting_until = NULL WHERE id = ?1").bind(card.id).run();
    // The earlier tick's session run for it is put away with it.
    await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'ABANDONED' WHERE work_card_id = ?1 AND status IN ('QUEUED', 'CLAIMED')").bind(card.id).run();
    // The Northwind card is older and still waiting; park it so the sweep claims Sensori.
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE title LIKE '%Northwind%'").run();
    // Every other card in the firm out of the way too, so the claim is this one.
    await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = '2999-01-01T00:00:00.000Z' WHERE id <> ?1").bind(card.id).run();
    const partial = JSON.stringify({ asks: [{ words: ASK_1, status: "DONE", why: "Real company, on thesis; worth a call." }, { words: ASK_2, status: "IN_PROGRESS", why: "Seed found; Series A still being checked." }] });
    const before = sent.length;
    const first = await sweepOnce(env, new Date(), {
      partnerSession: async (e, session) => {
        await e.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = ?1").bind(session.id).run();
        return { finished: true, blocked: false, progressed: false, detail: `Sensori is worth a call.\n${partial}` };
      },
    });
    expect(first.card?.id, first.summary).toBe(card.id);
    expect(sent.slice(before).filter((m) => /^done|done —/i.test(m.subject)), "no DONE while an ask has no status").toHaveLength(0);
    const parked = await cardFor("Sensori");
    expect(parked.state).toBe("IN_PROGRESS");
    expect(parked.next_action).toContain(ASK_3);

    // His words are on file, so the runner's own "DONE" is not the mark: only a read that saw his email gives it (1 Jan 2027).
    const own = () => env.WP_OS_DB.prepare("SELECT status FROM partner_ask WHERE work_card_id = ?1 AND words = ?2").bind(card.id, ASK_1).first<{ status: string | null }>();
    expect((await own())!.status).toBeNull();
    // That read's verdict, stood in: this file has no model to give it (tests/doneMarksEveryBuild.test.ts covers the read).
    await env.WP_OS_DB.prepare("UPDATE partner_ask SET status = 'DONE', why = 'Real company, on thesis; worth a call.' WHERE work_card_id = ?1 AND words = ?2").bind(card.id, ASK_1).run();

    const full = JSON.stringify({ asks: [{ words: ASK_3, status: "NOT_DONE", why: "Scooter asked to hold intros this week." }] });
    const second = await sweepOnce(env, new Date(), {
      partnerSession: async (e, session) => {
        await e.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = ?1").bind(session.id).run();
        return { finished: true, blocked: false, progressed: false, detail: `Intro held.\n${full}` };
      },
    });
    expect(second.outcome).toBe("DONE");
    const done = sent.slice(before).filter((m) => /done/i.test(m.subject));
    expect(done).toHaveLength(1);
    expect(done[0]!.to).toBe("sequoia@westpeek.ventures");
    expect(done[0]!.text).toContain(`Done: "${ASK_1}"`);
    expect(done[0]!.text).toContain(`In progress: "${ASK_2}"`);
    expect(done[0]!.text).toContain(`Not done: "${ASK_3}" — Scooter asked to hold intros this week.`);
  });
});


describe("an email the door handed straight on (27 Nov 2026, wc_69c64f5e → wc_9f7312e4)", () => {
  it("is read on the card it was handed to: no second Got it from the closed card, and its asks reach that card's brief", async () => {
    // Every earlier card out of the half-hour window's way.
    await env.WP_OS_DB.prepare("UPDATE inbound_message SET received_at = '2000-01-01T00:00:00.000Z'").run();
    await deliver("Community redesign", "Porter, please renumber Kimberly to Episode 6. Also add Ila's episode page.");
    const chief = await cardFor("Community redesign");
    const m = (await env.WP_OS_DB.prepare("SELECT id, received_at FROM inbound_message WHERE work_card_id = ?1").bind(chief.id).first<{ id: string; received_at: string }>())!;
    // The door: Walker's card closes on the hand-off; Porter's card is opened from it and sends its own Got it.
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = ?1").bind(chief.id).run();
    const cols = ((await env.WP_OS_DB.prepare("PRAGMA table_info(work_card)").all<{ name: string }>()).results ?? []).map((c) => c.name);
    const childId = `wc_${crypto.randomUUID()}`;
    const at = new Date(Date.parse(m.received_at) + 1000).toISOString();
    const picked = cols.map((c) => (c === "id" ? "?2" : c === "state" ? "'IN_PROGRESS'" : c === "assigned_from_card_id" ? "?1" : c === "created_at" || c === "updated_at" ? "?3" : c === "waiting_until" ? "NULL" : c));
    await env.WP_OS_DB.prepare(`INSERT INTO work_card (${cols.join(", ")}) SELECT ${picked.join(", ")} FROM work_card WHERE id = ?1`).bind(chief.id, childId, at).run();
    await env.WP_OS_DB.prepare("INSERT INTO work_card_notice (id, work_card_id, kind, cause, sent_to, message_id, sent, detail, firm_scope, sent_at) VALUES (?1, ?2, 'RECEIVED', '', 'sequoia@westpeek.ventures', NULL, 1, 'the Got it from Porter', 'west_peek', ?3)")
      .bind(`wcn_${crypto.randomUUID()}`, childId, at)
      .run();
    const before = sent.length;
    const read: SeatRead = async () => ({ ok: true, detail: "ok", text: firstRead({ asks: ["renumber Kimberly to Episode 6", "add Ila's episode page"] }) });
    expect(await sendUnderstoodReplies(env, new Date(), read), "Porter already answered: no second Got it").toBe(0);
    expect(sent.slice(before), "nothing goes out from the closed card").toHaveLength(0);
    const u = await env.WP_OS_DB.prepare("SELECT work_card_id FROM partner_understood WHERE inbound_message_id = ?1").bind(m.id).first<{ work_card_id: string }>();
    expect(u?.work_card_id).toBe(childId);
    const asks = ((await env.WP_OS_DB.prepare("SELECT work_card_id FROM partner_ask WHERE inbound_message_id = ?1").bind(m.id).all<{ work_card_id: string }>()).results ?? []);
    expect(asks.length).toBe(2);
    expect(new Set(asks.map((a) => a.work_card_id))).toEqual(new Set([childId]));
    const brief = await briefBlockFor(env, childId);
    expect(brief).toContain("renumber Kimberly to Episode 6");
    expect(brief).toContain("add Ila's episode page");
    expect(brief, "the closed card sent no list of these, so the brief does not claim one did").toContain("no Got it listing these has reached him");
    expect(brief).not.toContain("the Got it told him exactly these");
  });
});

describe("late receipts", () => {
  it.each(["DONE", "CANCELLED"])("settles without a receipt when the card becomes %s during receipt preparation", async (state) => {
    const subject = `Fixture receipt ${state}`;
    const ask = "check the draft";
    await deliver(subject, `Please ${ask}.`);
    const card = await cardFor(subject);
    const actual = await vi.importActual<typeof import("../src/worker/services/requestReply")>("../src/worker/services/requestReply");
    vi.mocked(threadRootFor).mockImplementationOnce(async (e, cardId) => {
      const root = await actual.threadRootFor(e, cardId);
      await e.WP_OS_DB.prepare("UPDATE work_card SET state = ?2 WHERE id = ?1").bind(cardId, state).run();
      return root;
    });
    const read: SeatRead = async () => ({ ok: true, detail: "ok", text: firstRead({ asks: [ask], next: "I will check the draft." }) });
    await sendUnderstoodReplies(env, new Date(), read);
    expect((await cardFor(subject)).state).toBe(state);
    const receipt = await env.WP_OS_DB.prepare("SELECT state, asks FROM partner_understood WHERE work_card_id = ?1").bind(card.id).first();
    expect(receipt).toEqual({ state: "NOT_SENT", asks: 1 });
    expect((await heldForOwner(env)).filter((notice) => notice.body.includes(subject))).toEqual([]);
  });

  it.each([true, false])("keeps both asks without a receipt when the card is done (before the read: %s)", async (doneBeforeRead) => {
    const subject = doneBeforeRead ? "Fixture Harbor" : "Fixture Lantern";
    const asks = ["check the draft", "add the page title"];
    await deliver(subject, `Please ${asks[0]} and ${asks[1]}.`);
    const card = await cardFor(subject);
    const finish = () => env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = ?1").bind(card.id).run();
    if (doneBeforeRead) await finish();
    const read: SeatRead = async () => {
      if (!doneBeforeRead) await finish();
      return { ok: true, detail: "ok", text: firstRead({ asks, next: "I will check the draft first." }) };
    };

    await sendUnderstoodReplies(env, new Date(), read);

    const receipt = await env.WP_OS_DB.prepare("SELECT state, detail FROM partner_understood WHERE work_card_id = ?1").bind(card.id).first();
    expect(receipt).toEqual({ state: "NOT_SENT", detail: "the card is already done" });
    expect((await heldForOwner(env)).filter((notice) => notice.body.includes(subject))).toEqual([]);
    const stored = await env.WP_OS_DB.prepare("SELECT words FROM partner_ask WHERE work_card_id = ?1 ORDER BY seq").bind(card.id).all<{ words: string }>();
    expect(stored.results.map(({ words }) => words)).toEqual(asks);
  });
});

describe("first-read decision", () => {
  it("keeps a structured decision and treats old or malformed reads as absent", () => {
    const words = "Please confirm the plan";
    const decision = { kind: "question", property: null, handOffTo: null, planApproved: false, holds: [], takeBack: null, cc: [], backBy: null };
    expect(parseUnderstood(firstRead({ asks: [words], decision: decision as never }), words).decision).toEqual({ ...decision, deadline: null, handOffAnswer: null });
    // The two fields the one read now carries (review of #574) come through as read.
    const withBoth = { ...decision, deadline: { words: "by Monday noon", local: "2026-11-23T12:00" }, handOffAnswer: "no" };
    expect(parseUnderstood(firstRead({ asks: [words], decision: withBoth as never }), words).decision).toEqual(withBoth);
    expect(parseUnderstood(firstRead({ asks: [words] }), words).decision).toBeNull();
    const malformed = JSON.stringify({ ...JSON.parse(firstRead({ asks: [words] })), decision: { kind: "approve" } });
    expect(parseUnderstood(malformed, words).decision, "a decision missing its fields is not a decision").toBeNull();
  });
});

describe("an ask keeps the heading it stands under (27 Dec 2026)", () => {
  const WORDS = "Remove\n- Approval step\n- Totals line\n\nAdd:\n- Export button for the\n  finance team\n\nThe rest is as we discussed. Rename the page to Budget.";

  it("items under Remove say they are removals, whether the reader kept the heading or not", () => {
    const bare = parseUnderstood(firstRead({ asks: ["Approval step", "Totals line", "Export button", "Rename the page to Budget."] }), WORDS).asks;
    expect(bare).toEqual(["Remove: Approval step", "Remove: Totals line", "Add: Export button", "Rename the page to Budget."]);
    const kept = parseUnderstood(firstRead({ asks: ["Remove: Approval step", "Remove: Totals line"] }), WORDS).asks;
    expect(kept).toEqual(["Remove: Approval step", "Remove: Totals line"]);
    // A heading he never wrote is not put in his mouth, and one item under two headings is two asks.
    expect(parseUnderstood(firstRead({ asks: ["Keep: Totals line"] }), WORDS).asks).toEqual(["Remove: Totals line"]);
    expect(parseUnderstood(firstRead({ asks: ["Site logo"] }), "Remove:\n- Site logo\n\nAdd:\n- Site logo").asks).toEqual(["Remove: Site logo", "Add: Site logo"]);
    // "Changes:" only says a list follows.
    expect(parseUnderstood(firstRead({ asks: ["Bigger logo"] }), "Changes:\n- Bigger logo").asks).toEqual(["Bigger logo"]);
  });

  it("holds with no model too: a numbered list and his own sentences", () => {
    expect(structuredAsks("Remove:\n\n1. Approval step\n2. Totals line\n\nAdd:\n\n1. Export button")!.asks).toEqual(["Remove: Approval step", "Remove: Totals line", "Add: Export button"]);
    expect(sentencesOf(WORDS)).toEqual(expect.arrayContaining(["Remove: Approval step", "Remove: Totals line"]));
    // A one-word item is a whole ask once its heading says what to do with it.
    expect(sentencesOf("Remove:\n- Logo\n- Footer")).toEqual(["Remove: Logo", "Remove: Footer"]);
  });
});

describe("a paragraph outside his numbered list is what the model read it as (1 Jan 2027)", () => {
  // Each sentence takes reading: an instruction with no leading verb, and news that looks like work.
  const wanted = "Make the logo bigger and put the form below the header.";
  const news = "Update from the venue: doors open at six on Friday.";
  const asked = "Can you confirm the date for the launch?";
  const again = "If you only get to one, make it Resize the hero.";
  const swap = "Swap the hero photo for the new one.";
  const beside = "Parking is around the back of the hall.";
  const words = `1. Change the title\n2. Resize the hero\n\n${wanted}\n\n${news}\n\n${asked}\n\n${again}\n\n${swap} ${beside}`;
  const input = { subject: "Site notes", written: words, employeeId: null, firmScope: "west-peek" };

  it("counts his instruction, notes the news, counts a question once and no numbered item twice", async () => {
    const read: SeatRead = async () => ({ ok: true, detail: "ok", text: firstRead({ asks: ["Change the title", "Resize the hero", wanted, asked, swap], questions: [asked] }) });
    const got = await understand(env, { ...input, read });
    expect(got.asks).toEqual(["Change the title", "Resize the hero", wanted, swap, `Your questions: ${asked}`]);
    expect(got.noted).toEqual([news, again, beside]);
    expect(got.via).toBe("MODEL");
  });

  it("with no model answering, those paragraphs are noted, never dropped or guessed at, and the log says so", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const read: SeatRead = async () => ({ ok: false, out: true, detail: "no seat free", text: "" });
      const got = await understand(env, { ...input, read });
      expect(got.asks).toEqual(["Change the title", "Resize the hero", `Your questions: ${asked}`]);
      expect(got.noted).toEqual([wanted, news, again, swap, beside]);
      expect(got.via).toBe("STRUCTURE");
      expect(warn.mock.calls.flat().join(" ")).toContain("any other paragraph outside a numbered list is only noted");
    } finally {
      warn.mockRestore();
    }
  });

  it("no numbered list means no structure read at all", () => {
    expect(structuredAsks(wanted)).toBeNull();
  });
});

describe("a link is not a question (1 Jan 2027)", () => {
  const photos = "Photos for reference: <https://example.test/photos?set=one> [more](https://example.test/photos?set=two)";

  it("keeps a reference link with the notes, its address unchanged", () => {
    expect(structuredAsks(`1. Update the title\n\n${photos}`)).toEqual({ asks: ["Update the title"], noted: [photos] });
    expect(questionsOf(photos)).toEqual([]);
  });

  it("still reads his question beside a link, and a question mark typed straight after an address", () => {
    const beside = "Should we use the first photo from <https://example.test/photos?set=one>?";
    const after = "The one to replace is https://example.test/old-page?";
    expect(questionsOf(beside)).toEqual([beside]);
    expect(questionsOf(after)).toEqual([after]);
    expect(structuredAsks(`1. Update the title\n\n${beside}`)?.asks).toEqual(["Update the title", `Your questions: ${beside}`]);
  });

  const notedUnderAList = (...lines: string[]) => structuredAsks(["1. Update the title", ...lines].join("\n\n"))?.noted;

  it("never drops a short line with a link: \"Photos:\" and the address", () => {
    expect(notedUnderAList("Photos: https://example.test/view?usp=sharing")).toEqual(["Photos: https://example.test/view?usp=sharing"]);
  });

  it("never drops a link on its own, in brackets or not", () => {
    for (const bare of ["https://example.test/view", "<https://example.test/view?usp=sharing>", "www.example.test"]) expect(notedUnderAList(bare)).toEqual([bare]);
  });

  it("keeps a link said with thanks or praise, and keeps it in a read with no list", () => {
    expect(notedUnderAList("Love this one: https://example.test/view")).toEqual(["Love this one: https://example.test/view"]);
    expect(sentencesOf("Photos: https://example.test/view")).toEqual(["Photos: https://example.test/view"]);
  });

  it("cuts no note under a numbered list, the fifth and the link included", () => {
    const notes = ["header", "footer", "team page", "contact page", "sign-up page"].map((p) => `The ${p} stays as it is.`);
    const link = "The sizes are all in https://example.test/sizes";
    expect(notedUnderAList(...notes, link)).toEqual([...notes, link]);
  });

  it("reads no question into a www address, one with no https, or one with brackets", () => {
    for (const address of ["www.example.test/photos?set=one", "example.test/photos?set=one", "https://example.test/a_(b)?set=one"]) {
      expect(questionsOf(`Photos for reference: ${address}`)).toEqual([]);
      const after = `Should we use the ones at ${address}?`;
      expect(questionsOf(after)).toEqual([after]);
    }
  });

  it("keeps a hold that carries a link as a hold", () => {
    const hold = "Don't publish https://example.test/whether?x=1 until I ok it.";
    expect(holdsOf(hold)).toEqual([hold]);
    expect(questionsOf(hold)).toEqual([]);
  });
});

describe("a long list is listed and counted whole (27 Dec 2026)", () => {
  it("fifteen asks: the Got it counts 15, names the last three, and all 15 are on the card", async () => {
    const asks = "abcdefghijklmno".split("").map((c) => `Please update the ${c.repeat(3)} panel wording`);
    await deliver("Fifteen panel notes", `Wren, here is what the tracker needs.\n\n${asks.map((a) => `${a}.`).join("\n\n")}`);
    const read: SeatRead = async () => ({ ok: true, detail: "ok", text: firstRead({ asks }) });
    await sendUnderstoodReplies(env, new Date(), read);
    const got = (await heldForOwner(env)).find((h) => /got it/i.test(h.title) && h.body.includes(asks[0]!));
    expect(got?.body ?? "").toContain("**15** things you asked");
    for (const a of asks.slice(-3)) expect(got?.body ?? "").toContain(a);
    const card = await cardFor("Fifteen panel notes");
    expect((await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM partner_ask WHERE work_card_id = ?1").bind(card.id).first<{ n: number }>())?.n).toBe(15);
  });
});
