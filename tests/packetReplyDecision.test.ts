import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { applyReplyDecision, tokenForPacket } from "../src/worker/services/packetReplyDecision";
import { expiryFor, howToAnswer, mintToken, newTextOf, readReply, tagFor, TOKEN_LENGTH } from "../src/shared/events/packetDecisionToken";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";
import { handleInboundEmail } from "../src/worker/effects/inboundEmail";
import { INTAKE_MAILBOX } from "../src/shared/intake/emailTriggers";
import { inboundRead } from "./helpers/aiShapes";
import type { Reader } from "../src/worker/services/partnerUnderstood";

vi.mock("../src/worker/services/inboundRead", async (orig) => (await import("./helpers/standInModel")).withStandIn(await orig()));

/**
 * DECIDING A PACKET BY REPLYING — the threat model, proved.
 *
 * Operator: "you can have Parker give us a special #hashtag to use and anything after that is the
 * reason?" — answered with a token minted PER PACKET, because the rule the whole inbound design
 * turns on is that "a hashtag is a public word … it may route but must never authorise."
 *
 * The cases below are the threat model one per test: a guessed code, a leaked code, a forged
 * sender, a replayed thread, an expired month, and — the one that matters most in practice — a
 * reply that cannot be read confidently, which must become a capture rather than a guess. A
 * misread that declines the wrong month costs a month; a human glancing at an email costs ten
 * seconds.
 */

let t: TestDb;
let env: Env;

const SEQUOIA = "sequoia@westpeek.ventures";
const PARTNER_FROM = `Sequoia Taylor <${SEQUOIA}>`;
/** The real header shape Google Workspace produces for the partners' own mail. */
const genuineFrom = (address: string): string =>
  `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=westpeek-ventures.20251104.gappssmtp.com header.s=20251104; ` +
  `dmarc=none header.from=${address.split("@")[1]} policy.dmarc=none; ` +
  `spf=pass (${TRUSTED_AUTHSERV_ID}: domain of ${address} designates 2607:f8b0:4864:20::f2e as permitted sender) smtp.mailfrom=${address}; arc=none`;
const PASSES = genuineFrom(SEQUOIA);
const FAILS = `${TRUSTED_AUTHSERV_ID}; spf=fail; dkim=fail; dmarc=fail`;

/*
 * A LIVE PACKET IS THIS MONTH'S (1 Dec 2026): the suite hard-coded "2026-11", and at midnight UTC on 1 Dec every
 * token it minted had expired with its month, so every "decides it" test refused. Only the expiry tests name fixed months.
 */
const LIVE_MONTH = new Date().toISOString().slice(0, 7);

async function packet(month = LIVE_MONTH, id = `rpk_${crypto.randomUUID()}`): Promise<string> {
  await env.WP_OS_DB.prepare(
    `INSERT INTO evt_room_packet (id, title, theme, status, proposed_for_month, format, target_min, target_max, firm_scope, origin, kind, created_by)
     VALUES (?1, ?2, 'Community', 'PROPOSED', ?3, 'WORKSHOP', 20, 60, 'west-peek', 'PARKER', 'WORKSHOP', 'aie_parker')`,
  ).bind(id, `Packet ${id}`, month).run();
  return id;
}

const status = async (id: string): Promise<string> =>
  (await env.WP_OS_DB.prepare("SELECT status FROM evt_room_packet WHERE id = ?1").bind(id).first<{ status: string }>())!.status;

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  // Sequoia has to be a person in the OS for a decision to record who made it.
  await env.WP_OS_DB.prepare(
    "INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES ('fu_sequoia_taylor', ?1, 'Sequoia Taylor', 'ACTIVE')",
  ).bind(SEQUOIA).run();
});

afterAll(async () => {
  await disposeTestDb(t);
});

describe("the token itself", () => {
  it("is minted per packet, once, and re-reading gives the SAME live code", async () => {
    const id = await packet();
    const first = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    const again = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    // A re-sent email must carry the code the first one carried, or the older mail is dead.
    expect(again.token).toBe(first.token);
    expect(first.keepTag).toBe(`#wpkeep-${first.token}`);
    expect(first.noTag).toBe(`#wpno-${first.token}`);
    const rows = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM evt_packet_decision_token WHERE packet_id = ?1").bind(id).first<{ n: number }>();
    expect(rows!.n).toBe(1);
  });

  it("two packets never share a code", async () => {
    const a = await tokenForPacket(env, { id: await packet(), proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    const b = await tokenForPacket(env, { id: await packet(), proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    expect(a.token).not.toBe(b.token);
  });

  it("uses only characters a person can read off a screen and retype", () => {
    for (let i = 0; i < 200; i += 1) {
      const tok = mintToken();
      expect(tok).toHaveLength(TOKEN_LENGTH);
      // No O/0, no I/1/L — the pairs that produce a support ticket rather than a decision.
      expect(tok).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]+$/);
    }
  });

  it("expires with the month the packet is FOR, not with some rolling window", () => {
    expect(expiryFor("2026-11")).toBe("2026-12-01T00:00:00.000Z");
    expect(expiryFor("2026-12")).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("reading a reply, and refusing to guess", () => {
  const TOK = "7Q4K";

  it("reads the answer and takes everything after the tag as the reason", () => {
    const r = readReply(`${tagFor("NO", TOK)} too close to the holidays, try January`);
    expect(r.decision).toBe("DECLINED");
    expect(r.token).toBe(TOK);
    expect(r.reason).toBe("too close to the holidays, try January");
    expect(r.unsure).toBeNull();
  });

  it("a bare tag with no reason is a complete answer", () => {
    const r = readReply(tagFor("KEEP", TOK));
    expect(r.decision).toBe("APPROVED");
    expect(r.reason).toBeNull();
  });

  /**
   * THE CASE THAT BREAKS A NAIVE PARSER, AND IT IS EVERY REPLY.
   *
   * Parker's email spells out BOTH tags with a worked example of each, because nobody should have
   * to remember the scheme. So every reply quotes both `#wpkeep-…` and `#wpno-…` below whatever
   * the partner typed. Scanning the whole body would find two contradictory answers in literally
   * every reply.
   */
  it("reads only the NEW text, ignoring the original quoted below it", () => {
    const body = [
      `${tagFor("NO", TOK)} not this month, the topic is too close to October's`,
      "",
      "On Wed, 1 Oct 2026 at 08:00, Parker <os@westpeek.ventures> wrote:",
      `> To keep it: reply with ${tagFor("KEEP", TOK)} — for example: "${tagFor("KEEP", TOK)} yes, book it".`,
      `> To say no: reply with ${tagFor("NO", TOK)} and your reason.`,
    ].join("\n");
    expect(newTextOf(body)).not.toContain("To keep it");
    const r = readReply(body);
    expect(r.decision).toBe("DECLINED");
    expect(r.reason).toBe("not this month, the topic is too close to October's");
  });

  it("handles the Outlook shape, which carries no 'On … wrote:' marker at all", () => {
    const body = [
      `${tagFor("KEEP", TOK)} yes`,
      "",
      "From: Parker <os@westpeek.ventures>",
      "Sent: Thursday, 1 October 2026 08:00",
      `Subject: your November Workshop`,
      `To say no: ${tagFor("NO", TOK)}`,
    ].join("\n");
    expect(readReply(body).decision).toBe("APPROVED");
  });

  it("UNSURE, NOT A GUESS: two different answers in the new text", () => {
    const r = readReply(`${tagFor("KEEP", TOK)} actually no ${tagFor("NO", TOK)} scrap it`);
    expect(r.decision).toBeNull();
    expect(r.unsure).toMatch(/both keep and no/);
  });

  it("UNSURE, NOT A GUESS: two different packets in one reply", () => {
    const r = readReply(`${tagFor("NO", TOK)} and also ${tagFor("NO", "9ABC")}`);
    expect(r.decision).toBeNull();
    expect(r.unsure).toMatch(/2 different codes/);
  });

  it("UNSURE, NOT A GUESS: the tag without the code", () => {
    const r = readReply("#wpno please, this one is not right");
    expect(r.decision).toBeNull();
    expect(r.unsure).toMatch(/without the code/);
  });

  it("an ordinary email is not a decision and is not an error either", () => {
    const r = readReply("Hi — can you send me last month's packet again? Thanks.");
    expect(r.decision).toBeNull();
    expect(r.unsure).toBeNull();
  });

  it("the email teaches the scheme: both answers worked through, and the code's limits stated", () => {
    const lines = howToAnswer({ token: TOK, what: "Workshop" }).join(" ");
    expect(lines).toContain(tagFor("KEEP", TOK));
    expect(lines).toContain(tagFor("NO", TOK));
    expect(lines).toMatch(/for example/i);
    expect(lines).toMatch(/works once/);
    expect(lines).toMatch(/stops working at the end of the month/);
    // No internal IDs a human has to copy.
    expect(lines).not.toMatch(/rpk_|packet_id|uuid/i);
  });
});

describe("applying a reply — two independent facts are required, and neither is enough", () => {
  it("a token AND an authenticated partner decides it, exactly where the button does", async () => {
    const id = await packet();
    const { token } = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    const out = await applyReplyDecision(env, {
      fromHeader: PARTNER_FROM,
      authenticationResults: PASSES,
      subject: "Re: Parker: your November 2026 Workshop",
      body: `${tagFor("NO", token)} the angle is right but not for November`,
    });
    expect(out.capture, "the reply was refused").toBeNull();
    expect(out.decided).toBe(true);
    expect(out.packetId).toBe(id);
    expect(await status(id)).toBe("DECLINED");

    // THE SAME DOOR: decidePacket's own event and note, not a second decision path's.
    const ev = (await env.WP_OS_DB.prepare(
      "SELECT event_type FROM event_record WHERE object_id = ?1 ORDER BY created_at",
    ).bind(id).all<{ event_type: string }>()).results!.map((r) => r.event_type);
    expect(ev).toContain("room_packet.declined");
    expect(ev).toContain("room_packet.decided_by_email");
    const note = await env.WP_OS_DB.prepare("SELECT decision_note, decided_by FROM evt_room_packet WHERE id = ?1").bind(id).first<{ decision_note: string; decided_by: string }>();
    expect(note!.decision_note).toMatch(/the angle is right but not for November — decided by email from sequoia@westpeek.ventures/);
    expect(note!.decided_by).toBe("fu_sequoia_taylor");
  });

  it("A LEAKED TOKEN ALONE DOES NOTHING — a real code from an unauthenticated sender", async () => {
    const id = await packet();
    const { token } = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    const out = await applyReplyDecision(env, {
      fromHeader: PARTNER_FROM, authenticationResults: FAILS, subject: "Re: your November Workshop",
      body: `${tagFor("NO", token)} cancel it`,
    });
    expect(out.decided).toBe(false);
    expect(out.capture).toMatch(/not accepted as coming from a Managing Partner/);
    expect(await status(id)).toBe("PROPOSED");
    // Unspent: the partner's own code still works afterwards.
    const row = await env.WP_OS_DB.prepare("SELECT used_at FROM evt_packet_decision_token WHERE token = ?1").bind(token).first<{ used_at: string | null }>();
    expect(row!.used_at).toBeNull();
  });

  it("A REAL PARTNER WITHOUT A CODE DOES NOTHING — authority is not the second half on its own", async () => {
    const out = await applyReplyDecision(env, {
      fromHeader: PARTNER_FROM, authenticationResults: PASSES, subject: "Re: November", body: `${tagFor("NO", "ZZZZ")} no thanks`,
    });
    expect(out.decided).toBe(false);
    expect(out.capture).toMatch(/do not recognise/);
    // And it says nothing about how close the guess was: there is nothing to probe against.
    expect(out.capture).not.toMatch(/expired|already used/);
  });

  it("AN AUTHENTICATED NON-PARTNER DOES NOTHING, even holding a real code", async () => {
    const id = await packet();
    const { token } = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    const out = await applyReplyDecision(env, {
      fromHeader: "Contractor <someone@elsewhere.example>",
      authenticationResults: genuineFrom("someone@elsewhere.example"),
      subject: "Re: November", body: `${tagFor("NO", token)} killing this`,
    });
    expect(out.decided).toBe(false);
    expect(await status(id)).toBe("PROPOSED");
  });

  it("SINGLE USE: a replayed thread decides nothing the second time", async () => {
    const id = await packet();
    const { token } = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    const msg = { fromHeader: PARTNER_FROM, authenticationResults: PASSES, subject: "Re: November", body: `${tagFor("KEEP", token)} yes` };
    expect((await applyReplyDecision(env, msg)).decided).toBe(true);
    expect(await status(id)).toBe("APPROVED");
    const replay = await applyReplyDecision(env, msg);
    expect(replay.decided).toBe(false);
    expect(replay.capture).toMatch(/already used/);
    expect(await status(id)).toBe("APPROVED");
  });

  it("EXPIRES WITH ITS MONTH: an old thread cannot decide a later one", async () => {
    const id = await packet("2026-01");
    const { token } = await tokenForPacket(env, { id, proposed_for_month: "2026-01", firm_scope: "west-peek" });
    const out = await applyReplyDecision(env, {
      fromHeader: PARTNER_FROM, authenticationResults: PASSES, subject: "Re: January", body: `${tagFor("NO", token)} no`,
    });
    expect(out.decided).toBe(false);
    expect(out.capture).toMatch(/expired with 2026-01/);
    expect(await status(id)).toBe("PROPOSED");
  });

  /**
   * THE PATH ITEM 7 SINGLES OUT: "Unsure means Porter, never a guess. … Test this path explicitly."
   */
  it("UNSURE GOES TO A HUMAN AND CHANGES NOTHING — even from an authenticated partner", async () => {
    const id = await packet();
    const { token } = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    const out = await applyReplyDecision(env, {
      fromHeader: PARTNER_FROM, authenticationResults: PASSES, subject: "Re: November",
      body: `${tagFor("KEEP", token)} hmm actually ${tagFor("NO", token)} no`,
    });
    expect(out.decided).toBe(false);
    expect(out.attempted).toBe(true);
    expect(out.capture).toMatch(/both keep and no/);
    expect(await status(id)).toBe("PROPOSED");
    const unspent = await env.WP_OS_DB.prepare("SELECT used_at FROM evt_packet_decision_token WHERE token = ?1").bind(token).first<{ used_at: string | null }>();
    expect(unspent!.used_at).toBeNull();
  });

  it("every refusal is on the spine — a check that records nothing when it refuses never ran", async () => {
    const refusals = (await env.WP_OS_DB.prepare(
      "SELECT payload_json FROM event_record WHERE event_type = 'room_packet.reply_decision_refused'",
    ).all<{ payload_json: string }>()).results!;
    // RULE 0: this suite has produced refusals above; zero here means the recording is inert.
    expect(refusals.length).toBeGreaterThan(0);
    for (const r of refusals) {
      const payload = JSON.parse(r.payload_json) as { why: string; spf: string; dmarc: string; partner_authenticated: boolean };
      expect(payload.why.length).toBeGreaterThan(10);
      expect(payload.spf).toBeTruthy();
      expect(payload.dmarc).toBeTruthy();
      expect(typeof payload.partner_authenticated).toBe("boolean");
    }
  });

  it("an ordinary email is left entirely alone for the rest of the inbound ladder", async () => {
    const out = await applyReplyDecision(env, {
      fromHeader: PARTNER_FROM, authenticationResults: PASSES, subject: "#wpdealflow Northwind", body: "Worth a look.",
    });
    expect(out).toEqual({ decided: false, packetId: null, decision: null, capture: null, attempted: false });
  });
});

/**
 * ─── THE WHOLE ROUND TRIP, THROUGH THE MAILBOX THAT IS ACTUALLY READ ───────────────────────────
 *
 * Item 8's real question, and it is not rhetorical: `WP_OS_EMAIL_FROM` is `os@westpeek.ventures`
 * and `INTAKE_MAILBOX` is `os@joinwestpeek.com`. DIFFERENT DOMAINS — so without a Reply-To, hitting
 * Reply on Parker's email reaches a mailbox nothing reads, and the entire scheme is decoration.
 *
 * Reply-To is set at the one door an employee's mail leaves through (`services/execEmail.ts`), and
 * these tests CONFIRM the far end accepts it rather than assuming: a message addressed to
 * `INTAKE_MAILBOX` is driven through `handleInboundEmail` — the real Email Worker entry point — and
 * the packet is decided. Nothing here stubs the reply path.
 */
function deliver(headers: Record<string, string>, body: string): Promise<void> {
  const bytes = new TextEncoder().encode(body);
  return handleInboundEmail(
    { from: headers.from ?? "someone@example.com", to: INTAKE_MAILBOX, headers: new Headers({ ...headers, to: INTAKE_MAILBOX }), raw: new Blob([bytes]).stream(), rawSize: bytes.byteLength },
    env,
  );
}

const porterCards = async (): Promise<Array<{ title: string; description: string }>> =>
  (await env.WP_OS_DB.prepare("SELECT title, description FROM work_card ORDER BY created_at").all<{ title: string; description: string }>()).results ?? [];

describe("a reply arriving at the mailbox the Reply-To points at", () => {
  it("decides the packet, end to end, through the real inbound handler", async () => {
    const id = await packet();
    const { token } = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    await deliver(
      { from: PARTNER_FROM, subject: "Re: Parker: your November 2026 Workshop", "authentication-results": PASSES },
      [
        `#wpkeep-${token} yes, and let's do the 12th`,
        "",
        "On Thu, 1 Oct 2026 at 08:00, Parker <os@westpeek.ventures> wrote:",
        `> To say no: reply with #wpno-${token} and your reason.`,
      ].join("\n"),
    );
    expect(await status(id)).toBe("APPROVED");
    const note = await env.WP_OS_DB.prepare("SELECT decision_note FROM evt_room_packet WHERE id = ?1").bind(id).first<{ decision_note: string }>();
    expect(note!.decision_note).toMatch(/yes, and let's do the 12th/);
  });

  it("A REPLY IT COULD NOT READ LANDS ON A PERSON'S DESK AND DECIDES NOTHING", async () => {
    const id = await packet();
    const { token } = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    const before = (await porterCards()).length;
    await deliver(
      { from: PARTNER_FROM, subject: "Re: your November Workshop", "authentication-results": PASSES },
      `#wpkeep-${token} actually no, #wpno-${token}`,
    );
    expect(await status(id)).toBe("PROPOSED");
    const cards = await porterCards();
    expect(cards.length).toBe(before + 1);
    const card = cards.find((c) => /A reply I could not act on/.test(c.title))!;
    expect(card, "no capture card was opened for a reply that could not be read").toBeTruthy();
    // It says what happened in plain words, and that nothing was decided.
    expect(card.description).toMatch(/both keep and no/);
    expect(card.description).toMatch(/Nothing was kept and nothing was dismissed/);
  });

  it("a reply from an unauthenticated sender holding a real code also reaches a person", async () => {
    const id = await packet();
    const { token } = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    await deliver(
      { from: PARTNER_FROM, subject: "Re: the November Room packet", "authentication-results": FAILS },
      `#wpno-${token} cancel it`,
    );
    expect(await status(id)).toBe("PROPOSED");
    const cards = await porterCards();
    expect(cards.some((c) => /not accepted as coming from a Managing Partner/.test(c.description)), JSON.stringify(cards.map((c) => c.description.slice(0, 120)))).toBe(true);
  });

  it("an ordinary tagged email still routes the way it always did", async () => {
    // A decision reply must not swallow the rest of the inbound ladder.
    await deliver(
      { from: "founder@northwind.example", subject: "#wpdealflow Northwind Robotics", "authentication-results": FAILS },
      "Seed round, happy to share the deck.",
    );
    const events = (await env.WP_OS_DB.prepare(
      "SELECT payload_json FROM event_record WHERE event_type IN ('inbound_email.received','inbound_email.unrouted') ORDER BY created_at DESC LIMIT 1",
    ).first<{ payload_json: string }>())!;
    expect(JSON.parse(events.payload_json).triggers).toContain("#wpdealflow");
  });
});

/**
 * ─── HER PLAIN "APPROVE ALL" ON PARKER'S THREAD, AND THE REAL MIME SHAPE (4 Dec 2026) ──────────────
 *
 * She replied "Approve all" to the January Room email and "Keep it - approve all" to the Workshop email. Both packets
 * stayed PROPOSED: the door was handed raw MIME (its quote-cutter stopped at the "From:" header, so no reply was ever
 * read; the round-trip test above passed only because its "message" had no headers), and a reply without the code
 * was never read as an answer. These tests deliver a real MIME message, and read plain words by the model.
 */
const says = (answer: string): Reader[] => [{ name: "SEAT", read: async () => ({ ok: true, text: inboundRead({ answer }), detail: "ok", reader: "CLAUDE" }) }];

function mime(subject: string, text: string): string {
  return [
    `From: ${PARTNER_FROM}`,
    `To: ${INTAKE_MAILBOX}`,
    `Subject: ${subject}`,
    "Message-ID: <reply-" + crypto.randomUUID() + "@westpeek.ventures>",
    "In-Reply-To: <010001a2414c5fdf@email.amazonses.com>",
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="utf-8"',
    "Content-Transfer-Encoding: 7bit",
    "",
    text,
  ].join("\r\n");
}

const parkerQuote = (token: string): string[] => [
  "On Dec 4, 2026, at 7:44 AM, Parker · West Peek <parker@joinwestpeek.com> wrote:",
  ">",
  "> How to answer this email",
  `> To keep it: reply with \`#wpkeep-${token}\` — for example: "#wpkeep-${token} yes, book it for the 12th".`,
  `> To say no: reply with \`#wpno-${token}\` and your reason.`,
];

describe("a real MIME reply on Parker's thread", () => {
  it("a coded reply in a real MIME message decides the packet (the door used to read the headers)", async () => {
    const id = await packet();
    const { token } = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    const subject = "Re: ACTION REQUIRED: Parker: your January 2027 Room";
    await deliver({ from: PARTNER_FROM, subject, "authentication-results": PASSES }, mime(subject, [`#wpkeep-${token} book it`, "", ...parkerQuote(token)].join("\r\n")));
    expect(await status(id)).toBe("APPROVED");
  });

  it("her plain 'Approve all' with no code keeps the one packet the quoted email is for", async () => {
    const id = await packet();
    const { token } = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    const subject = "Re: ACTION REQUIRED: Parker: your January 2027 Room";
    await deliver({ from: PARTNER_FROM, subject, "authentication-results": PASSES }, mime(subject, ["Approve all", "", "Sequoia Taylor", "General Partner", "", ...parkerQuote(token)].join("\r\n")));
    expect(await status(id)).toBe("APPROVED");
    const used = await env.WP_OS_DB.prepare("SELECT used_decision FROM evt_packet_decision_token WHERE token = ?1").bind(token).first<{ used_decision: string }>();
    expect(used!.used_decision).toBe("APPROVED");
  });

  const plain = (token: string, words: string): string => [words, "", ...parkerQuote(token)].join("\n");

  it("a plain no declines it, with her words kept as the reason", async () => {
    const id = await packet();
    const { token } = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    const out = await applyReplyDecision(env, { fromHeader: PARTNER_FROM, authenticationResults: PASSES, subject: "Re: Room", body: plain(token, "No, too close to the holidays") }, { readers: says("no") });
    expect(out.decided).toBe(true);
    expect(await status(id)).toBe("DECLINED");
  });

  it("words the model cannot call a yes or a no decide nothing and route as an ordinary reply", async () => {
    const id = await packet();
    const { token } = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    for (const answer of ["unsure", "not_an_answer"]) {
      const out = await applyReplyDecision(env, { fromHeader: PARTNER_FROM, authenticationResults: PASSES, subject: "Re: Room", body: plain(token, "Can we move the venue to Brooklyn?") }, { readers: says(answer) });
      expect(out).toMatchObject({ decided: false, attempted: false, capture: null });
    }
    expect(await status(id)).toBe("PROPOSED");
  });

  it("no model answering decides nothing (never a word list)", async () => {
    const id = await packet();
    const { token } = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    const out = await applyReplyDecision(env, { fromHeader: PARTNER_FROM, authenticationResults: PASSES, subject: "Re: Room", body: plain(token, "Approve all") }, { readers: [] });
    expect(out.decided).toBe(false);
    expect(await status(id)).toBe("PROPOSED");
  });

  it("a plain yes from a sender who did not authenticate decides nothing", async () => {
    const id = await packet();
    const { token } = await tokenForPacket(env, { id, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" });
    const out = await applyReplyDecision(env, { fromHeader: PARTNER_FROM, authenticationResults: FAILS, subject: "Re: Room", body: plain(token, "Approve all") }, { readers: says("yes") });
    expect(out.decided).toBe(false);
    expect(await status(id)).toBe("PROPOSED");
  });

  it("a plain yes under a quote that carries two packets' codes decides neither", async () => {
    const a = await packet();
    const b = await packet();
    const ta = (await tokenForPacket(env, { id: a, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" })).token;
    const tb = (await tokenForPacket(env, { id: b, proposed_for_month: LIVE_MONTH, firm_scope: "west-peek" })).token;
    const body = ["Approve all", "", ...parkerQuote(ta), ">", ...parkerQuote(tb).map((l) => `> ${l}`)].join("\n");
    const out = await applyReplyDecision(env, { fromHeader: PARTNER_FROM, authenticationResults: PASSES, subject: "Re: Room", body }, { readers: says("yes") });
    expect(out.decided).toBe(false);
    expect(await status(a)).toBe("PROPOSED");
    expect(await status(b)).toBe("PROPOSED");
  });
});
