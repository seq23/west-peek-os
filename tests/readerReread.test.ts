import { firstRead } from "./helpers/aiShapes";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { FIRST_READERS, keepDoorRead, sendUnderstoodReplies, understand, type Reader } from "../src/worker/services/partnerUnderstood";
import { readInbound } from "../src/worker/services/inboundRead";
import { ownerAskRefusal, setOwnerAskReader } from "../src/worker/services/ownerAsk";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { systemIdentity } from "../src/worker/services/dealIntake";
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
const SCOOTER = "scooter@westpeek.ventures";
const WORDS = "Approved. Land it now.";
const CANNOT = firstRead({ could_read: false, none: true });
const CAN = firstRead({ decision: { kind: "approve" }, next: "Landing it now." });

beforeAll(async () => {
  t = await createTestDb();
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url instanceof Request ? url.url : url);
    if (u.includes("api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string };
      sent.push({ to: body.to[0]!, subject: body.subject });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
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

async function partnerEmail(label: string): Promise<string> {
  const card = await createWorkCardInternal(env, systemIdentity(), { title: `Porter: preview ${label}`, description: "x", owner_type: "AI", owner_id: "aie_porter", priority: "NORMAL", firm_scope: "west-peek", next_action: "x" });
  await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = ?2 WHERE id = ?1").bind(card.id, SCOOTER).run();
  const key = `inbound-email/2026-12-28/reread-${label}.eml`;
  store.set(key, new TextEncoder().encode([`From: Scooter Taylor <${SCOOTER}>`, "Subject: Re: Porter: preview", "", WORDS].join("\r\n")));
  const inm = `inm_reread_${label}`;
  await env.WP_OS_DB.prepare(
    `INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, subject, received_at, bytes, mail_authority_json, firm_scope, work_card_id)
     VALUES (?1, ?2, ?3, ?4, 'os@joinwestpeek.com', 'Re: Porter: preview', ?5, 100, ?6, 'west-peek', ?7)`,
  ).bind(inm, `reread-${label}@mail.test`, key, `Scooter Taylor <${SCOOTER}>`, new Date(Date.now() - 1_000).toISOString(), JSON.stringify({ passed: true, partner: SCOOTER }), card.id).run();
  return inm;
}

const row = (inm: string) => env.WP_OS_DB.prepare("SELECT state, detail, brief_json FROM partner_understood WHERE inbound_message_id = ?1").bind(inm).first<{ state: string; detail: string | null; brief_json: string | null }>();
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
    expect((await row(inm))!.detail).toMatch(/^WAITING_FOR_READER: next=\S+ n=1; /);
    expect((await row(inm))!.brief_json, "nothing is applied from an email no model read").toBeNull();

    await at(0.5);
    expect(asked.length, "not read again before its time").toBe(1);

    await at(2);
    expect(asked.slice(1), "a re-read is pinned to a plan seat").toEqual(["claude_code"]);
    expect((await row(inm))!.detail).toMatch(/n=2; /);

    await at(3);
    expect(asked.length, "the second wait is longer").toBe(2);

    answer = "out";
    await at(10);
    expect((await row(inm))!.detail, "an outage does not reset the count").toMatch(/n=2; /);
    expect(gotIts(), "no Got it for an email nobody read").toBe(before);

    answer = "can";
    await at(20);
    expect(asked[asked.length - 1], "still pinned after the outage").toBe("claude_code");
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
    await env.WP_OS_DB.prepare("UPDATE partner_understood SET detail = ?2 WHERE inbound_message_id = ?1").bind(inm, `WAITING_FOR_READER: next=${now.toISOString()} n=20; x`).run();
    const later = new Date(now.getTime() + 60_000);
    await sendUnderstoodReplies(env, later, [reader]);
    const detail = (await row(inm))!.detail!;
    expect(detail).toMatch(/n=21; /);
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
  const understood = (e: Env, extra: { seatsOnly?: boolean } = {}) => understand(e, { subject: "Re: preview", written: WORDS, read: FIRST_READERS, employeeId: null, firmScope: "west-peek", from: SCOOTER, ...extra });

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
    const first = vi.spyOn(FIRST_READERS[0]! as { read: Reader["read"] }, "read").mockResolvedValue(out);
    const second = vi.spyOn(FIRST_READERS[1]! as { read: Reader["read"] }, "read").mockResolvedValue(out);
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
