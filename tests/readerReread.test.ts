import { firstRead } from "./helpers/aiShapes";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { keyTagOf, lookForSent } from "../src/worker/effects/resendClient";
import { keepDoorRead, PARTNER_READERS, raiseUnacknowledgedMail, sendUnderstoodReplies, understand, type Reader } from "../src/worker/services/partnerUnderstood";
import { readInbound } from "../src/worker/services/inboundRead";
import { ownerAskRefusal, setOwnerAskReader } from "../src/worker/services/ownerAsk";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { systemIdentity } from "../src/worker/services/dealIntake";
import { appendEvent } from "../src/worker/events";
import { claimRun, recordHeartbeat, reportRun } from "../src/worker/ai/subscriptionSeats";

/**
 * An answer nobody could use is not the end of the email: another plan seat is asked, then it is read again with a
 * growing wait, on plan seats only, so a re-read never adds calls on the paid API. Every address and word is made up.
 */

let t: TestDb;
let env: Env;
const store = new Map<string, Uint8Array>();
const sent: Array<{ to: string; subject: string }> = [];
const apiCalls: string[] = [];
/** A pretend Resend: it keeps what was posted, with its tags, and answers the list and the single-email reads. */
const provider: Array<{ id: string; to: string[]; created_at: string; tags?: Array<{ name: string; value: string }> }> = [];
let providerDown: "no" | "reads" | "sends" = "no";
const SCOOTER = "scooter@westpeek.ventures";
const WORDS = "Approved. Land it now.";
const CANNOT = firstRead({ could_read: false, none: true });
const CAN = firstRead({ decision: { kind: "approve" }, next: "Landing it now." });

beforeAll(async () => {
  t = await createTestDb();
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url instanceof Request ? url.url : url);
    if (u.includes("api.resend.com")) {
      if ((init?.method ?? "GET") === "GET") {
        if (providerDown === "reads") return new Response("{}", { status: 500 });
        const id = /\/emails\/([^/?]+)$/.exec(u)?.[1];
        if (id) return new Response(JSON.stringify(provider.find((m) => m.id === id) ?? {}), { status: 200 });
        const seed = { id: "re_seed", to: [SCOOTER], created_at: "2020-01-01 00:00:00+00" };
        return new Response(JSON.stringify({ data: [...provider].reverse().concat(seed), has_more: false }), { status: 200 });
      }
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; tags?: Array<{ name: string; value: string }> };
      sent.push({ to: body.to[0]!, subject: body.subject });
      if (providerDown === "sends") return new Response("{}", { status: 500 });
      const id = `re_${sent.length}`;
      provider.push({ id, to: body.to, created_at: new Date().toISOString(), tags: body.tags });
      return new Response(JSON.stringify({ id }), { status: 200 });
    }
    if (u.includes("api.anthropic.com")) {
      apiCalls.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ model: "claude-sonnet-5", content: [{ type: "text", text: CAN }], usage: { input_tokens: 10, output_tokens: 10 }, stop_reason: "end_turn" }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${u}`);
  });
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
    WP_OS_DOCUMENTS: {
      put: async (key: string, body: Uint8Array | string) => { store.set(key, typeof body === "string" ? new TextEncoder().encode(body) : body); return { key }; },
      get: async (key: string) => { const b = store.get(key); return b ? { text: async () => new TextDecoder().decode(b), arrayBuffer: async () => b.slice().buffer } : null; },
    } as never,
  } as Partial<Env>);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

async function partnerEmail(label: string, words = WORDS, cardId?: string): Promise<string> {
  const card = cardId ? { id: cardId } : await createWorkCardInternal(env, systemIdentity(), { title: `Porter: preview ${label}`, description: "x", owner_type: "AI", owner_id: "aie_porter", priority: "NORMAL", firm_scope: "west-peek", next_action: "x" });
  await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = ?2 WHERE id = ?1").bind(card.id, SCOOTER).run();
  const key = `inbound-email/2026-12-28/reread-${label}.eml`;
  store.set(key, new TextEncoder().encode([`From: Scooter Taylor <${SCOOTER}>`, "Subject: Re: Porter: preview", "", words].join("\r\n")));
  const inm = `inm_reread_${label}`;
  await env.WP_OS_DB.prepare(
    `INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, subject, received_at, bytes, mail_authority_json, firm_scope, work_card_id)
     VALUES (?1, ?2, ?3, ?4, 'os@joinwestpeek.com', 'Re: Porter: preview', ?5, 100, ?6, 'west-peek', ?7)`,
  ).bind(inm, `reread-${label}@mail.test`, key, `Scooter Taylor <${SCOOTER}>`, new Date(Date.now() - 1_000).toISOString(), JSON.stringify({ passed: true, partner: SCOOTER }), card.id).run();
  return inm;
}

const row = (inm: string) => env.WP_OS_DB.prepare("SELECT state, detail, brief_json FROM partner_understood WHERE inbound_message_id = ?1").bind(inm).first<{ state: string; detail: string | null; brief_json: string | null }>();
const told = async (inm: string, title: string) => (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM notification WHERE object_id = ?1 AND title LIKE ?2 AND dedupe_key NOT LIKE '%_theirs:%'").bind(inm, title).first<{ n: number }>())!.n;
const gotIts = () => sent.filter((m) => m.to === SCOOTER && /got it/i.test(m.subject)).length;

describe("an answer nobody could use is read again, with a growing wait, on plan seats only", () => {
  // A read kept at the door by the Worker before this change carries no could_read; one saying false is no read either.
  const { could_read: _gone, ...old } = JSON.parse(CAN) as Record<string, unknown>;
  it.each([
    ["olddoor", old],
    ["falsedoor", { ...old, could_read: false }],
  ])("never counts a door read that does not say it read the email as a reading or as a refusal (%s)", async (key, door) => {
    const inm = await partnerEmail(key);
    const card = await env.WP_OS_DB.prepare("SELECT work_card_id AS id FROM inbound_message WHERE id = ?1").bind(inm).first<{ id: string }>();
    await keepDoorRead(env, { inboundId: inm, cardId: card!.id, read: { words: WORDS, text: JSON.stringify(door), reader: "CLAUDE", runId: null } });
    const before = gotIts();
    const out: Reader = { name: "FIRST_READ", read: async () => ({ ok: false, text: "", detail: "usage spent", out: true }) };
    await sendUnderstoodReplies(env, new Date(), [out]);
    const kept = (await row(inm))!;
    expect(kept.detail, "every reader was out, so it is read on the next tick with no wait").not.toMatch(/next=/);
    expect(kept.brief_json).toBeNull();
    expect(gotIts()).toBe(before);
    await env.WP_OS_DB.prepare("UPDATE partner_understood SET state = 'NOT_SENT' WHERE inbound_message_id = ?1").bind(inm).run();
  });

  it("waits, asks again later on a plan seat, keeps the count through an outage, and closes only on a real reading", async () => {
    const inm = await partnerEmail("backoff");
    let answer: "cannot" | "out" | "can" = "cannot";
    const asked: Array<string | undefined> = [];
    const reader: Reader = {
      name: "FIRST_READ",
      read: async (_env, input) => {
        asked.push(input.pinSeat);
        if (answer === "out") return { ok: false, text: "", detail: "usage spent", out: true };
        return { ok: true, text: answer === "can" ? CAN : CANNOT, detail: "ok", reader: "CLAUDE" };
      },
    };
    const start = Date.now();
    const at = (minutes: number) => sendUnderstoodReplies(env, new Date(start + minutes * 60_000), [reader]);
    const before = gotIts();

    await at(0);
    expect(asked, "the first read may take any lane").toEqual([undefined]);
    expect((await row(inm))!.detail).toMatch(/^WAITING_FOR_READER: next=\S+ n=1 e=0 /);
    expect((await row(inm))!.brief_json, "nothing is applied from an email no model read").toBeNull();

    await at(0.5);
    expect(asked.length, "not read again before its time").toBe(1);

    await at(2);
    expect(asked.slice(1), "a re-read is pinned to a plan seat").toEqual(["claude_code"]);
    expect((await row(inm))!.detail).toMatch(/n=2 e=0 /);

    await at(3);
    expect(asked.length, "the second wait is longer").toBe(2);

    answer = "out";
    await at(10);
    expect((await row(inm))!.detail, "an outage does not reset the count").toMatch(/n=2 e=0 /);
    expect(gotIts(), "no Got it for an email nobody read").toBe(before);

    answer = "can";
    await at(20);
    expect(asked[asked.length - 1], "after an outage the normal ladder is open again, the allowed API step included").toBeUndefined();
    expect((await row(inm))!.state).toBe("SENT");
    expect(gotIts()).toBe(before + 1);

    await at(30);
    expect(gotIts(), "one email is answered once").toBe(before + 1);
  });

  it("never waits more than an hour, however many answers nobody could use", async () => {
    const inm = await partnerEmail("cap");
    const reader: Reader = { name: "FIRST_READ", read: async () => ({ ok: true, text: CANNOT, detail: "ok", reader: "CLAUDE" }) };
    const now = new Date();
    await sendUnderstoodReplies(env, now, [reader]);
    await env.WP_OS_DB.prepare("UPDATE partner_understood SET detail = ?2 WHERE inbound_message_id = ?1").bind(inm, `WAITING_FOR_READER: next=${now.toISOString()} n=20 e=0 pin=1 did=0; x`).run();
    const later = new Date(now.getTime() + 60_000);
    await sendUnderstoodReplies(env, later, [reader]);
    const detail = (await row(inm))!.detail!;
    expect(detail).toMatch(/n=21 e=0 /);
    expect(Date.parse(detail.match(/next=(\S+)/)![1]!) - later.getTime()).toBe(60 * 60_000);
    await env.WP_OS_DB.prepare("UPDATE partner_understood SET state = 'NOT_SENT' WHERE inbound_message_id = ?1").bind(inm).run();
  });
});

describe("the other plan seat, through the real router", () => {
  beforeAll(async () => {
    await t.db
      .prepare(
        `INSERT INTO budget_policy (id, firm_scope, cost_mode, privacy_mode, daily_cap_usd, per_run_cap_usd, honours_pins, prefers_frontier, spend_lever, defer_non_critical, set_by)
         VALUES ('bp_reread', 'west-peek', 'NORMAL', 'FRONTIER', 500, 500, 1, 0, 'MODERATE', 0, 'fu_sequoia_taylor')`,
      )
      .run();
  });

  const awake = async () => {
    await t.db.prepare("UPDATE subscription_seat_device SET exhausted_until = NULL, exhausted_reason = NULL").run();
    for (const seat of ["claude_code", "codex"] as const) await recordHeartbeat(env, { seat, deviceId: "mac-test", hostname: "test-mac", capabilities: [] });
  };
  const live = () => makeTestEnv(t.db, { WP_ANTHROPIC_API_KEY: "ant-key" } as Partial<Env>);
  const understood = (e: Env, extra: { seatsOnly?: boolean } = {}) => understand(e, { subject: "Re: preview", written: WORDS, read: PARTNER_READERS, employeeId: null, firmScope: "west-peek", from: SCOOTER, ...extra });

  it("asks Codex when the Claude seat answers that it could not read, and never pays for it", async () => {
    await awake();
    const e = live();
    const seats: string[] = [];
    let waiting = true;
    const mac = (async () => {
      while (waiting) {
        const run = await claimRun(e, "mac-test", ["claude_code", "codex"], new Date(), ["ANSWER"]);
        if (!run) { await new Promise((r) => setTimeout(r, 20)); continue; }
        seats.push(run.seat);
        await reportRun(e, { runId: run.id, deviceId: "mac-test", outputText: run.seat === "codex" ? CAN : CANNOT });
      }
    })();
    const before = apiCalls.length;
    try {
      const out = await understood(e);
      expect(seats).toEqual(["claude_code", "codex"]);
      expect(out).toMatchObject({ readerFailed: false, via: "MODEL", brief: { decision: { kind: "approve" } } });
      expect(apiCalls.length).toBe(before);
    } finally {
      waiting = false;
      await mac;
    }
  }, 20_000);

  it("a re-read with both seats spent asks nobody, while a first read may still use the capped API", async () => {
    await awake();
    await t.db.prepare("UPDATE subscription_seat_device SET exhausted_until = '2999-01-01T00:00:00.000Z', exhausted_reason = 'usage limit reached'").run();
    const before = apiCalls.length;
    const again = await understood(live(), { seatsOnly: true });
    expect(again.readerFailed || again.via !== "MODEL").toBe(true);
    expect(apiCalls.length, "a re-read never reaches the paid API").toBe(before);
    await understood(live());
    expect(apiCalls.length, "the same email read the first time does").toBeGreaterThan(before);
  }, 20_000);
});

describe("the second opinion belongs to the partner-reply readers only", () => {
  const spies = () => {
    const out = { ok: false, text: "", detail: "usage spent", out: true };
    const first = vi.spyOn(PARTNER_READERS[0]! as { read: Reader["read"] }, "read").mockResolvedValue(out);
    const second = vi.spyOn(PARTNER_READERS[1]! as { read: Reader["read"] }, "read").mockResolvedValue(out);
    return { first, second, restore: () => { first.mockRestore(); second.mockRestore(); } };
  };

  it("the read of any inbound email does not call it", async () => {
    const s = spies();
    try {
      await readInbound(env, { context: "a form reply", from: "someone@example.test", subject: "hi", words: "Thanks.", firmScope: "west-peek", employeeId: null });
      expect(s.first).toHaveBeenCalled();
      expect(s.second).not.toHaveBeenCalled();
    } finally { s.restore(); }
  });

  it("the question-for-the-owner read does not call it", async () => {
    const s = spies();
    // tests/setup/askReading.ts swaps this reader for a stub; the real ladder is what is under test.
    setOwnerAskReader(null);
    try {
      await ownerAskRefusal(env, { words: "Which colour should the button be?" }, { chief: "aie_wren", objectType: "work_card", objectId: "wc_reread" });
      expect(s.first).toHaveBeenCalled();
      expect(s.second).not.toHaveBeenCalled();
    } finally { s.restore(); setOwnerAskReader(async () => "not_an_ask"); }
  });
});

describe("a read that stops or throws half way is read again, and only once", () => {
  const answering = (text: () => string) => {
    let calls = 0;
    const reader: Reader = {
      name: "FIRST_READ",
      read: async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 30));
        return { ok: true, text: text(), detail: "ok", reader: "CLAUDE" };
      },
    };
    return { reader, calls: () => calls };
  };
  /** A sweep whose Worker stops inside the model call: started, never awaited, never finishes. */
  const stopsInTheRead = async (at: Date) => {
    let reached!: () => void;
    const inside = new Promise<void>((r) => { reached = r; });
    void sendUnderstoodReplies(env, at, [{ name: "FIRST_READ", read: () => { reached(); return new Promise<never>(() => {}); } }]);
    await inside;
  };
  const after = (start: number, minutes: number) => new Date(start + minutes * 60_000);

  it("a stop after the first claim: the lease runs out and the next sweep reads it", async () => {
    const inm = await partnerEmail("stopfirst");
    const start = Date.now();
    const before = gotIts();
    await stopsInTheRead(after(start, 0));
    const next = answering(() => CAN);
    await sendUnderstoodReplies(env, after(start, 10), [next.reader]);
    expect(next.calls(), "another sweep's read is left alone while its lease runs").toBe(0);
    await sendUnderstoodReplies(env, after(start, 21), [next.reader]);
    expect(next.calls()).toBe(1);
    expect((await row(inm))!.state).toBe("SENT");
    expect(gotIts()).toBe(before + 1);
  });

  it("a stop after a retake: the lease runs out and the next sweep reads it", async () => {
    const inm = await partnerEmail("stopretake");
    const start = Date.now();
    const before = gotIts();
    await sendUnderstoodReplies(env, after(start, 0), [answering(() => CANNOT).reader]);
    await stopsInTheRead(after(start, 2));
    const next = answering(() => CAN);
    await sendUnderstoodReplies(env, after(start, 10), [next.reader]);
    expect(next.calls()).toBe(0);
    await sendUnderstoodReplies(env, after(start, 23), [next.reader]);
    expect(next.calls()).toBe(1);
    expect((await row(inm))!.state).toBe("SENT");
    expect(gotIts()).toBe(before + 1);
  });

  it("two sweeps at once read it once, on the first claim and on a retake", async () => {
    const inm = await partnerEmail("twice");
    const start = Date.now();
    const before = gotIts();
    let answer = CANNOT;
    const one = answering(() => answer);
    const both = (minutes: number) => Promise.all([0, 1].map(() => sendUnderstoodReplies(env, after(start, minutes), [one.reader])));
    await both(0);
    expect(one.calls(), "the first claim").toBe(1);
    answer = CAN;
    await both(2);
    expect(one.calls(), "the retake").toBe(2);
    expect((await row(inm))!.state).toBe("SENT");
    expect(gotIts()).toBe(before + 1);
  });

  it("an email waiting its turn never takes the place of one that is due", async () => {
    await env.WP_OS_DB.prepare("UPDATE partner_understood SET state = 'NOT_SENT' WHERE state = 'CLAIMED'").run();
    const start = Date.now();
    const emails = [await partnerEmail("notdue1"), await partnerEmail("notdue2"), await partnerEmail("due")];
    const declining = answering(() => CANNOT);
    await sendUnderstoodReplies(env, after(start, 0), [declining.reader]);
    await sendUnderstoodReplies(env, after(start, 0), [declining.reader]);
    expect(declining.calls(), "all three are waiting").toBe(3);
    for (const early of emails.slice(0, 2)) {
      await env.WP_OS_DB.prepare("UPDATE partner_understood SET detail = ?2 WHERE inbound_message_id = ?1").bind(early, (await row(early))!.detail!.replace(/next=\S+?;?(?= )/, "next=2999-01-01T00:00:00.000Z")).run();
    }
    const next = answering(() => CAN);
    await sendUnderstoodReplies(env, after(start, 5), [next.reader]);
    expect(next.calls()).toBe(1);
    expect((await row(emails[2]!))!.state).toBe("SENT");
  });

  it("a throw is not an answer: it backs off and is retried, and nothing is done twice", async () => {
    const words = "Please fix the footer. Add a map too.";
    const inm = await partnerEmail("throws", words);
    const card = (await env.WP_OS_DB.prepare("SELECT work_card_id AS id FROM inbound_message WHERE id = ?1").bind(inm).first<{ id: string }>())!.id;
    await env.WP_OS_DB.prepare(
      "INSERT INTO work_steer (id, card_kind, from_card_id, said_by, body, thread_token, firm_scope, message_id) VALUES ('wst_reread_throws', 'GENERAL', ?1, ?2, ?3, NULL, 'west-peek', 'reread-throws@mail.test')",
    ).bind(card, SCOOTER, words).run();
    const two = firstRead({ asks: ["Please fix the footer.", "Add a map too."], decision: { kind: "approve", cc: ["sequoia@westpeek.ventures"] } });
    const one = answering(() => two);
    const start = Date.now();
    const before = gotIts();
    const asks = async () => (await env.WP_OS_DB.prepare("SELECT seq FROM partner_ask WHERE inbound_message_id = ?1 ORDER BY seq").bind(inm).all<{ seq: number }>()).results!.map((a) => a.seq);
    const logged = async () => (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND json_extract(payload_json, '$.what') = 'the cc'").bind(card).first<{ n: number }>())!.n;

    await env.WP_OS_DB.prepare("CREATE TRIGGER reread_throws BEFORE INSERT ON partner_ask WHEN NEW.seq = 2 BEGIN SELECT RAISE(ABORT, 'database went away'); END").run();
    try {
      await sendUnderstoodReplies(env, after(start, 0), [one.reader]);
    } finally {
      await env.WP_OS_DB.prepare("DROP TRIGGER reread_throws").run();
    }
    const held = (await env.WP_OS_DB.prepare("SELECT state, detail FROM partner_understood WHERE inbound_message_id = ?1").bind(inm).first<{ state: string; detail: string }>())!;
    expect(held.state, "a throw never settles it").toBe("CLAIMED");
    expect(held.detail).toMatch(/^WAITING_FOR_READER: next=\S+ n=0 e=1 .*failed: .*database went away/);
    expect(await logged()).toBe(1);

    await sendUnderstoodReplies(env, after(start, 0.5), [one.reader]);
    expect(one.calls(), "not before its wait is over").toBe(1);
    await sendUnderstoodReplies(env, after(start, 2), [one.reader]);
    expect((await row(inm))!.state).toBe("SENT");
    expect(await asks(), "each ask is kept once").toEqual([1, 2]);
    expect(await logged(), "what it did the first time is not done again").toBe(1);
    expect(gotIts()).toBe(before + 1);
  });

  it("a stop before the Got it reaches the provider is raised once after the lease as not gone, and never sent again", async () => {
    const inm = await partnerEmail("stopsend");
    const start = Date.now();
    const raised = () => told(inm, "%did not go");
    let onWire!: () => void;
    const reached = new Promise<void>((r) => { onWire = r; });
    const usual = globalThis.fetch;
    vi.stubGlobal("fetch", async () => { onWire(); return new Promise<never>(() => {}); });
    try {
      void sendUnderstoodReplies(env, after(start, 0), [answering(() => CAN).reader]);
      await reached;
    } finally { vi.stubGlobal("fetch", usual); }
    await raiseUnacknowledgedMail(env, after(start, 10));
    expect(await raised(), "a send still within its lease is left alone").toBe(0);
    await raiseUnacknowledgedMail(env, after(start, 21));
    await raiseUnacknowledgedMail(env, after(start, 22));
    expect(await raised()).toBe(1);
    expect((await row(inm))!.state).toBe("NOT_SENT");
    const before = gotIts();
    const next = answering(() => CAN);
    await sendUnderstoodReplies(env, after(start, 25), [next.reader]);
    expect(next.calls()).toBe(0);
    expect(gotIts()).toBe(before);
  });

  it("a throw once the Got it is on the wire never sends a second one", async () => {
    const inm = await partnerEmail("sending");
    const start = Date.now();
    const before = gotIts();
    const one = answering(() => CAN);
    await env.WP_OS_DB.prepare("CREATE TRIGGER reread_notice BEFORE INSERT ON work_card_notice BEGIN SELECT RAISE(ABORT, 'database went away'); END").run();
    try {
      await sendUnderstoodReplies(env, after(start, 0), [one.reader]);
    } finally {
      await env.WP_OS_DB.prepare("DROP TRIGGER reread_notice").run();
    }
    expect((await row(inm))!.state, "a throw after the send has not told us it did not go").toBe("CLAIMED");
    await sendUnderstoodReplies(env, after(start, 2), [one.reader]);
    await sendUnderstoodReplies(env, after(start, 25), [one.reader]);
    await raiseUnacknowledgedMail(env, after(start, 25));
    expect(gotIts()).toBe(before + 1);
    expect((await row(inm))!.state, "the provider has it").toBe("SENT");
    expect(await told(inm, "%"), "nothing to tell her").toBe(0);
    const notice = await env.WP_OS_DB.prepare("SELECT sent FROM work_card_notice WHERE cause = ?1").bind(`understood:${inm}`).first<{ sent: number }>();
    expect(notice?.sent).toBe(1);
  });

  it("a send the provider answers with an error is not marked not sent, and never sent again", async () => {
    const inm = await partnerEmail("unsure");
    const start = Date.now();
    const before = gotIts();
    providerDown = "sends";
    try {
      await sendUnderstoodReplies(env, after(start, 0), [answering(() => CAN).reader]);
    } finally { providerDown = "no"; }
    expect(gotIts()).toBe(before + 1);
    expect((await row(inm))!.state).toBe("CLAIMED");
    await sendUnderstoodReplies(env, after(start, 25), [answering(() => CAN).reader]);
    expect(gotIts()).toBe(before + 1);
  });
});

describe("a Got it that was started and never reported back", () => {
  const after = (start: number, minutes: number) => new Date(start + minutes * 60_000);
  async function stuckRow(label: string): Promise<string> {
    const card = await env.WP_OS_DB.prepare("SELECT work_card_id AS id FROM inbound_message WHERE work_card_id IS NOT NULL LIMIT 1").first<{ id: string }>();
    const inm = await partnerEmail(label, WORDS, card?.id);
    await env.WP_OS_DB.prepare(
      `INSERT INTO partner_understood (inbound_message_id, work_card_id, partner_email, state, detail, firm_scope, created_at)
       SELECT id, work_card_id, ?2, 'CLAIMED', ?3, firm_scope, ?4 FROM inbound_message WHERE id = ?1`,
    ).bind(inm, SCOOTER, `sending the Got it since ${new Date(Date.now() - 30 * 60_000).toISOString()} (keyed)`, new Date().toISOString()).run();
    return inm;
  }

  // Unreadable on purpose: the rows stay open, so only the told filter can move the list on.
  it("every one is reported when there are more than ten", async () => {
    const all: string[] = [];
    for (let i = 0; i < 12; i++) all.push(await stuckRow(`many${i}`));
    providerDown = "reads";
    try {
      await raiseUnacknowledgedMail(env, after(Date.now(), 60));
      await raiseUnacknowledgedMail(env, after(Date.now(), 60));
    } finally { providerDown = "no"; }
    const counts = [];
    for (const inm of all) counts.push(await told(inm, "%never reported back"));
    expect(counts).toEqual(all.map(() => 1));
  });

  it("one whose email arrived more than seven days ago is still reported", async () => {
    const inm = await stuckRow("old");
    await env.WP_OS_DB.prepare("UPDATE inbound_message SET received_at = ?2 WHERE id = ?1").bind(inm, new Date(Date.now() - 30 * 86_400_000).toISOString()).run();
    providerDown = "reads";
    try {
      await raiseUnacknowledgedMail(env, after(Date.now(), 60));
    } finally { providerDown = "no"; }
    expect(await told(inm, "%never reported back")).toBe(1);
  });

  const toEach = async (inm: string) => (await env.WP_OS_DB.prepare("SELECT firm_user_id AS u, COUNT(*) AS n FROM notification WHERE object_id = ?1 AND dedupe_key LIKE 'partner_email_got_it_stuck%' GROUP BY firm_user_id ORDER BY firm_user_id").bind(inm).all<{ u: string; n: number }>()).results;

  it("the partner whose email it was is told, once, and so is she", async () => {
    const inm = await stuckRow("histoo");
    providerDown = "reads";
    try {
      await raiseUnacknowledgedMail(env, after(Date.now(), 60));
      await raiseUnacknowledgedMail(env, after(Date.now(), 60));
    } finally { providerDown = "no"; }
    expect(await toEach(inm)).toEqual([{ u: "fu_scooter_taylor", n: 1 }, { u: "fu_sequoia_taylor", n: 1 }]);
  });

  it("while his notice cannot be written it stays open, and the next sweep tells him", async () => {
    const inm = await stuckRow("hisdown");
    const run = (sql: string) => env.WP_OS_DB.prepare(sql).run();
    await run("CREATE TRIGGER his_down BEFORE INSERT ON notification WHEN NEW.dedupe_key LIKE 'partner_email_got_it_stuck_theirs:%' BEGIN SELECT RAISE(ABORT, 'down'); END");
    try {
      await raiseUnacknowledgedMail(env, new Date());
      expect((await row(inm))!.state, "he has not been told, so nothing marked").toBe("CLAIMED");
      expect(await toEach(inm)).toEqual([{ u: "fu_sequoia_taylor", n: 1 }]);
    } finally { await run("DROP TRIGGER his_down"); }
    await raiseUnacknowledgedMail(env, new Date());
    expect(await toEach(inm)).toEqual([{ u: "fu_scooter_taylor", n: 1 }, { u: "fu_sequoia_taylor", n: 1 }]);
    expect((await row(inm))!.state).toBe("NOT_SENT");
  });

  it("is not marked not sent while the notice cannot be written", async () => {
    const inm = await stuckRow("nonotice");
    const run = (sql: string) => env.WP_OS_DB.prepare(sql).run();
    await run("CREATE TRIGGER notice_down BEFORE INSERT ON notification WHEN NEW.dedupe_key LIKE 'partner_email_got_it_stuck:%' BEGIN SELECT RAISE(ABORT, 'down'); END");
    try {
      await raiseUnacknowledgedMail(env, new Date());
      expect((await row(inm))!.state, "nobody told, so nothing marked").toBe("CLAIMED");
    } finally { await run("DROP TRIGGER notice_down"); }
    await raiseUnacknowledgedMail(env, new Date());
    expect(await told(inm, "%most likely did not go")).toBe(1);
    expect((await row(inm))!.state).toBe("NOT_SENT");
  });

  it("a provider that cannot be read leaves it open and says nobody knows", async () => {
    const inm = await stuckRow("unreadable");
    const before = gotIts();
    providerDown = "reads";
    try {
      await raiseUnacknowledgedMail(env, after(Date.now(), 60));
    } finally { providerDown = "no"; }
    expect(await told(inm, "%never reported back")).toBe(1);
    expect((await row(inm))!.state).toBe("CLAIMED");
    expect(gotIts()).toBe(before);
  });

  it("one unreadable answer is asked about again before anyone is told", async () => {
    const inm = await stuckRow("blip");
    providerDown = "reads";
    try {
      await raiseUnacknowledgedMail(env, new Date());
    } finally { providerDown = "no"; }
    expect(await told(inm, "%never reported back")).toBe(0);
    expect((await row(inm))!.state).toBe("CLAIMED");
    await raiseUnacknowledgedMail(env, new Date());
    expect(await told(inm, "%most likely did not go")).toBe(1);
    expect((await row(inm))!.state).toBe("NOT_SENT");
  });

  const settledElsewhere = (inm: string) => env.WP_OS_DB.prepare("UPDATE partner_understood SET state = 'SENT' WHERE inbound_message_id = ?1").bind(inm).run();

  it("one settled while the provider was being asked is not reported", async () => {
    const inm = await stuckRow("midlook");
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes("api.resend.com")) await settledElsewhere(inm);
      return real(url, init);
    });
    try {
      await raiseUnacknowledgedMail(env, new Date());
    } finally { vi.stubGlobal("fetch", real); }
    expect(await told(inm, "%most likely did not go")).toBe(0);
    expect((await row(inm))!.state).toBe("SENT");
  });

  it("one recorded sent while the notice is written is never turned back", async () => {
    const inm = await stuckRow("lateconfirm");
    const run = (sql: string) => env.WP_OS_DB.prepare(sql).run();
    await run(`CREATE TRIGGER confirmed_late AFTER INSERT ON notification WHEN NEW.dedupe_key = 'partner_email_got_it_stuck:${inm}' BEGIN UPDATE partner_understood SET state = 'SENT' WHERE inbound_message_id = '${inm}'; END`);
    try {
      await raiseUnacknowledgedMail(env, new Date());
    } finally { await run("DROP TRIGGER confirmed_late"); }
    expect(await told(inm, "%most likely did not go")).toBe(1);
    expect((await row(inm))!.state).toBe("SENT");
  });
});

describe("asking the mail provider whether a send went", () => {
  const KEY = "got_it:asked";
  const at = new Date("2026-12-29T12:00:00Z");
  const theirsAndOthers = async (theirs: number, others: number, tagged: boolean, first: number[] = [], olderMail = true) => {
    const tags = [{ name: "key", value: await keyTagOf(KEY) }];
    const mail = (id: string, to: string) => ({ id, to: [to], created_at: at.toISOString() });
    const list = [
      ...Array.from({ length: others }, (_, i) => mail(`other${i}`, `reader${i}@example.com`)),
      ...Array.from({ length: theirs }, (_, i) => mail(`theirs${i}`, SCOOTER)),
      ...(olderMail ? [{ id: "seed", to: [SCOOTER], created_at: "2020-01-01 00:00:00+00" }] : []),
    ];
    const fake = (async (url: string) => {
      const status = first.shift();
      if (status) return new Response("{}", { status, headers: { "retry-after": "0" } });
      const id = /\/emails\/([^/?]+)$/.exec(url)?.[1];
      return new Response(JSON.stringify(id ? { tags: tagged && id === `theirs${theirs - 1}` ? tags : [] } : { data: list, has_more: false }));
    }) as typeof fetch;
    return lookForSent(env, { idempotencyKey: KEY, to: SCOOTER, from: at.toISOString(), until: new Date(at.getTime() + 60_000).toISOString() }, fake);
  };

  it("answers through a burst of mail to other people", async () => {
    expect(await theirsAndOthers(1, 60, true)).toBe("found");
    expect(await theirsAndOthers(1, 60, false)).toBe("not_found");
  });

  it("reads up to forty of the addressee's own, and past that says unknown", async () => {
    expect(await theirsAndOthers(40, 0, true)).toBe("found");
    expect(await theirsAndOthers(41, 0, true)).toBe("unknown");
  });

  it("confirms a send when the list ends inside those minutes, and without the tag says unknown", async () => {
    expect(await theirsAndOthers(1, 0, true, [], false)).toBe("found");
    expect(await theirsAndOthers(1, 0, false, [], false)).toBe("unknown");
  });

  it("a list that runs oldest first proves nothing", async () => {
    const data = ["2020-01-01 00:00:00+00", "2020-01-02 00:00:00+00"].map((created_at, i) => ({ id: `old${i}`, to: [SCOOTER], created_at }));
    const fake = (async () => new Response(JSON.stringify({ data, has_more: false }))) as typeof fetch;
    expect(await lookForSent(env, { idempotencyKey: KEY, to: SCOOTER, from: at.toISOString(), until: new Date(at.getTime() + 60_000).toISOString() }, fake)).toBe("unknown");
  });

  it("waits once when told to slow down", async () => {
    expect(await theirsAndOthers(1, 0, true, [429])).toBe("found");
    expect(await theirsAndOthers(1, 0, true, [429, 429])).toBe("unknown");
  });
});

describe("the other capped warnings report past their ten", () => {
  const run = (sql: string, ...values: unknown[]) => env.WP_OS_DB.prepare(sql).bind(...values).run();
  const twice = async (now = new Date()) => {
    await raiseUnacknowledgedMail(env, now);
    await raiseUnacknowledgedMail(env, now);
  };
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const twelve = <T>(make: (i: number) => Promise<T>) => Array.from({ length: 12 }, (_, i) => i).reduce<Promise<T[]>>(async (all, i) => [...(await all), await make(i)], Promise.resolve([]));
  const reported = async (ids: string[], prefix: string) => {
    const counts = [];
    for (const id of ids) {
      counts.push((await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM notification WHERE dedupe_key = ?1").bind(prefix + id).first<{ n: number }>())!.n);
    }
    return counts;
  };
  const once = Array.from({ length: 12 }, () => 1);
  const card = async () => (await env.WP_OS_DB.prepare("SELECT work_card_id AS id FROM inbound_message WHERE work_card_id IS NOT NULL LIMIT 1").first<{ id: string }>())!.id;

  it("emails the door dropped", async () => {
    const ids = await twelve(async (i) => {
      const id = `<died${i}@test>`;
      await run("INSERT INTO inbound_email_seen (message_id, firm_scope, handled, attempts, seen_at) VALUES (?1, 'west-peek', 0, 1, ?2)", id, ago(30));
      return id;
    });
    await twice();
    expect(await reported(ids, "inbound_email_door_died:")).toEqual(once);
  });

  it("partner emails with no Got it", async () => {
    const cardId = await card();
    const ids = await twelve((i) => partnerEmail(`nogotit${i}`, WORDS, cardId));
    for (const id of ids) await run("UPDATE inbound_message SET received_at = ?2 WHERE id = ?1", id, ago(30));
    await twice();
    expect(await reported(ids, "partner_email_no_got_it:")).toEqual(once);
  });

  it("partner emails no model has read", async () => {
    const cardId = await card();
    const ids = await twelve((i) => partnerEmail(`noread${i}`, WORDS, cardId));
    for (const id of ids) {
      await run("UPDATE inbound_message SET received_at = ?2 WHERE id = ?1", id, ago(30));
      await run(
        `INSERT INTO partner_understood (inbound_message_id, work_card_id, partner_email, state, detail, firm_scope, created_at)
         SELECT id, work_card_id, ?2, 'CLAIMED', 'WAITING_FOR_READER', firm_scope, ?3 FROM inbound_message WHERE id = ?1`,
        id, SCOOTER, ago(30),
      );
    }
    await twice();
    expect(await reported(ids, "partner_email_no_model_read:")).toEqual(once);
  });

  it("handed-off emails the Mac has not finished", async () => {
    const cardId = await card();
    await run("UPDATE work_card SET state = 'IN_PROGRESS' WHERE id = ?1", cardId);
    const ids = await twelve(async (i) => {
      const id = `<slow${i}@test>`;
      await appendEvent(env, {
        eventType: "inbound_email.handed_off", actorType: "system", actorId: "inbound_email", objectType: "inbound_email",
        objectId: id, firmScope: "west-peek", payload: { session_card: cardId },
      });
      return id;
    });
    await twice(new Date(Date.now() + 10 * 60_000));
    expect(await reported(ids, "inbound_email_mac_slow:")).toEqual(once);
  });
});
