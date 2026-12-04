import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import type { Reader } from "../src/worker/services/partnerUnderstood";
import { runLpReplyDesk, nameLeftIn, type LpMailbox } from "../src/worker/services/lpReplies";
import { computeNextRun } from "../src/worker/services/jobs";
import { getGmailThreadRaw, listGmailIds } from "../src/worker/effects/googleClient";
import { nameInitials } from "../src/worker/ai/committedLps";
import { deskModeOf, peopleToMask, settleRead } from "../src/shared/fund/lpReplies";

/*
 * Wesley's LP reply desk (4 Dec 2026). Every person here is invented ("Dana Quellmoor", reyesquell.example); no real
 * LP name or address belongs in this public repo.
 */

let t: TestDb;
let env: Env;
beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, {}) as Env;
});
afterAll(async () => { await disposeTestDb(t); });
beforeEach(async () => {
  await env.WP_OS_DB.prepare("DELETE FROM lp_reply_receipt").run();
  await env.WP_OS_DB.prepare("DELETE FROM lp_reply_thread").run();
});

const OWN = "sequoia@westpeek.ventures";
const raw = (from: string, body: string, subject = "Re: West Peek Ventures Fund I") =>
  `From: ${from}\r\nTo: ${OWN}\r\nSubject: ${subject}\r\nMessage-ID: <${Math.random().toString(36).slice(2)}@x>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`;

const OUTREACH = { id: "m0", raw: raw(`Sequoia Taylor <${OWN}>`, "Would Fund I be a fit for your emerging-manager program?", "West Peek Ventures Fund I"), internalDate: "1764000000000" };
const DANA = "Dana Rae Quellmoor <dana.quellmoor@reyesquell.example>";
const REPLY = { id: "m1", raw: raw(DANA, "Thanks Sequoia, happy to talk next week. Dana Rae Quellmoor, DRQ Partners"), internalDate: "1764100000000" };

function mailbox(threads: Record<string, Array<{ id: string; raw: string; internalDate: string }>>, listed?: Array<{ id: string; threadId: string }>): LpMailbox & { listCalls: number } {
  const box = {
    listCalls: 0,
    async list() {
      box.listCalls += 1;
      return listed ?? Object.entries(threads).flatMap(([threadId, ms]) => ms.filter((m) => !m.raw.startsWith(`From: Sequoia`)).map((m) => ({ id: m.id, threadId }))).reverse();
    },
    async thread(id: string) { return threads[id] ?? []; },
  };
  return box;
}

const answer = (o: Partial<{ disposition: string; side: string; resumeOn: string | null; excerpt: string }> = {}) =>
  JSON.stringify({ disposition: "call", side: "unknown", resumeOn: null, excerpt: "", ...o });

function recorder(name: string, reply: (prompt: string) => string): Reader & { prompts: string[] } {
  const r = { name, prompts: [] as string[], read: async (_e: Env, input: { prompt: string }) => { r.prompts.push(input.prompt); return { ok: true, text: reply(input.prompt), detail: "ok", reader: name }; } };
  return r;
}

describe("before any model reads a thread, every outside person in it is masked", () => {
  it("the reader never sees the sender's name, words of it, initials, address, local part or own domain", async () => {
    const seat = recorder("SEAT", (p) => answer({ excerpt: /\[Investor [A-Z]+\]/.test(p) ? "happy to talk next week" : "" }));
    const out = await runLpReplyDesk(env, { now: new Date(), payloadJson: '{"mode":"SHADOW"}', mailbox: mailbox({ th1: [OUTREACH, REPLY] }), readers: [seat] });
    expect(out.ok).toBe(true);
    expect(seat.prompts).toHaveLength(1);
    const p = seat.prompts[0]!;
    for (const leak of ["Dana", "Quellmoor", "dana.quellmoor", "reyesquell", "DRQ", "Rae"]) expect(p, leak).not.toMatch(new RegExp(leak, "i"));
    expect(p).toContain("[Investor");
    expect(p).toContain("happy to talk next week");
    const row = await env.WP_OS_DB.prepare("SELECT address, disposition, excerpt FROM lp_reply_receipt WHERE message_id = 'm1'").first<{ address: string; disposition: string; excerpt: string }>();
    expect(row).toEqual({ address: "dana.quellmoor@reyesquell.example", disposition: "call", excerpt: "happy to talk next week" });
  });

  it("a committed LP's name in the words is masked too, and its sender reaches the seat only", async () => {
    await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO lp_record (id, legal_name, lp_type, status, created_by) VALUES ('lpr_desk', 'Brindlewood Test Trust', 'INSTITUTION', 'COMMITTED', 'test')").run();
    const reply = { id: "m9", raw: raw("Office <office@brindlewood.example>", "Brindlewood Test Trust would like the deck."), internalDate: "1764100000000" };
    const gemini = recorder("GEMINI", () => answer({ disposition: "warm" }));
    const seat = recorder("SEAT", () => answer({ disposition: "warm" }));
    await runLpReplyDesk(env, { now: new Date(), payloadJson: null, mailbox: mailbox({ th9: [OUTREACH, reply] }), readers: [gemini, seat] });
    expect(gemini.prompts).toHaveLength(0);
    expect(seat.prompts).toHaveLength(1);
    expect(seat.prompts[0]).not.toContain("Brindlewood");
    await env.WP_OS_DB.prepare("DELETE FROM lp_record WHERE id = 'lpr_desk'").run();
  });

  it("names come from the thread's own headers: words, initials of 3+, address parts, a non-webmail domain", () => {
    const names = peopleToMask([DANA, "Al Bo <al@gmail.com>", `Sequoia Taylor <${OWN}>`], OWN, nameInitials);
    expect(names).toEqual(expect.arrayContaining(["Dana Rae Quellmoor", "DRQ", "Dana", "Quellmoor", "dana.quellmoor@reyesquell.example", "quellmoor", "reyesquell.example", "reyesquell"]));
    expect(names).not.toContain("gmail.com");
    expect(names).not.toContain("Sequoia");
    expect(nameLeftIn("hello [Investor A]", names)).toBe(false);
    expect(nameLeftIn("from Quellmoor's desk", names)).toBe(true);
  });
});

describe("one conversation is on the desk once, and a message is read once", () => {
  it("two interested replies in one thread make one desk row; a second run reads nothing again", async () => {
    const again = { id: "m2", raw: raw(DANA, "Also, Tuesday works."), internalDate: "1764200000000" };
    const seat = recorder("SEAT", () => answer());
    const box = mailbox({ th1: [OUTREACH, REPLY, again] });
    const first = await runLpReplyDesk(env, { now: new Date(), payloadJson: null, mailbox: box, readers: [seat] });
    expect(first.counts.read).toBe(2);
    expect(first.counts.newInterested).toBe(1);
    const rows = await env.WP_OS_DB.prepare("SELECT thread_id, last_message_id, draft_state FROM lp_reply_thread").all();
    expect(rows.results).toEqual([{ thread_id: "th1", last_message_id: "m2", draft_state: "NONE" }]);
    const second = await runLpReplyDesk(env, { now: new Date(), payloadJson: null, mailbox: box, readers: [seat] });
    expect(seat.prompts).toHaveLength(2);
    expect(second.counts).toMatchObject({ alreadyRead: 2, read: 0, interested: 1, newInterested: 0 });
  });

  it("a decline is kept as a receipt without its words and never reaches the desk", async () => {
    const seat = recorder("SEAT", () => answer({ disposition: "declined", excerpt: "happy to talk next week" }));
    await runLpReplyDesk(env, { now: new Date(), payloadJson: null, mailbox: mailbox({ th1: [OUTREACH, REPLY] }), readers: [seat] });
    expect(await env.WP_OS_DB.prepare("SELECT excerpt FROM lp_reply_receipt WHERE message_id = 'm1'").first()).toEqual({ excerpt: "" });
    expect((await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM lp_reply_thread").first<{ n: number }>())!.n).toBe(0);
  });
});

describe("an outage ends unsure, never as a clean run", () => {
  it("her mailbox unreadable: a named stop, nothing read, nothing stored", async () => {
    const seat = recorder("SEAT", () => answer());
    const box: LpMailbox = { list: async () => { throw new Error("google_unauthorised"); }, thread: async () => [] };
    const out = await runLpReplyDesk(env, { now: new Date(), payloadJson: null, mailbox: box, readers: [seat] });
    expect(out.ok).toBe(false);
    expect(out.stop).toMatch(/LP_MAILBOX_UNREADABLE/);
    expect(seat.prompts).toHaveLength(0);
  });

  it("no reader answers (or answers nonsense): the message stays unread, no receipt, a named stop", async () => {
    const out1: Reader = { name: "SEAT", read: async () => ({ ok: false, text: "", detail: "usage limit", out: true }) };
    const junk: Reader = { name: "GEMINI", read: async () => ({ ok: true, text: "sure, they sound keen", detail: "ok" }) };
    const out = await runLpReplyDesk(env, { now: new Date(), payloadJson: null, mailbox: mailbox({ th1: [OUTREACH, REPLY] }), readers: [junk, out1] });
    expect(out.ok).toBe(false);
    expect(out.stop).toMatch(/LP_REPLY_UNREAD.*1 message/);
    expect((await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM lp_reply_receipt").first<{ n: number }>())!.n).toBe(0);
  });

  it("a thread Gmail will not hand back stays unread", async () => {
    const seat = recorder("SEAT", () => answer());
    const box: LpMailbox = { list: async () => [{ id: "m1", threadId: "th1" }], thread: async () => { throw new Error("HTTP 500"); } };
    const out = await runLpReplyDesk(env, { now: new Date(), payloadJson: null, mailbox: box, readers: [seat] });
    expect(out.counts).toMatchObject({ read: 0, unread: 1 });
    expect(out.ok).toBe(false);
  });

  it("past the run's cap the rest wait for the next run, by name", async () => {
    const other = { id: "m5", raw: raw("Lee Varn <lee@varnholt.example>", "Interested, send the deck."), internalDate: "1764300000000" };
    const seat = recorder("SEAT", () => answer({ disposition: "warm" }));
    const out = await runLpReplyDesk(env, { now: new Date(), payloadJson: null, mailbox: mailbox({ th1: [OUTREACH, REPLY], th5: [other] }), readers: [seat], readsPerRun: 1 });
    expect(out.counts).toMatchObject({ read: 1, unread: 1 });
    expect(out.stop).toMatch(/cap of 1/);
  });

  it("the run's summary carries counts only, never a name, address or quote", async () => {
    const seat = recorder("SEAT", () => answer({ excerpt: "happy to talk next week" }));
    const out = await runLpReplyDesk(env, { now: new Date(), payloadJson: null, mailbox: mailbox({ th1: [OUTREACH, REPLY] }), readers: [seat] });
    for (const leak of ["Dana", "Quellmoor", "reyesquell", "happy to talk"]) expect(out.summary).not.toContain(leak);
    expect(out.summary).toMatch(/1 read now \(call 1\).*1 interested thread/);
  });
});

describe("nothing is sent and nothing is written to her mailbox", () => {
  const SRC = ["../src/worker/services/lpReplies.ts", "../src/shared/fund/lpReplies.ts"].map((p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8")).join("\n");
  it("the desk's code holds no Gmail write: no send, no draft, no modify, no POST, no outbound email door", () => {
    for (const write of [/\/send\b/, /\/drafts\b/, /drafts\./, /\/modify\b/, /\/trash\b/, /method:\s*["']POST/, /gmail\.(compose|send|modify)/, /sendGmail|sendEmail|executeExternalEffect|sendOrPreview|emailTransport/]) {
      expect(SRC, String(write)).not.toMatch(write);
    }
  });
  it("the mailbox helpers it uses only GET", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET" });
      if (url.includes("/threads/")) return new Response(JSON.stringify({ messages: [{ id: "a" }] }));
      if (url.includes("format=raw")) return new Response(JSON.stringify({ raw: btoa("From: x@y.example\r\n\r\nhi"), internalDate: "1" }));
      return new Response(JSON.stringify({ messages: [{ id: "a", threadId: "t" }] }));
    }) as typeof fetch;
    await listGmailIds("tok", "q", 10, fake);
    await getGmailThreadRaw("tok", "t", fake);
    expect(calls.length).toBe(3);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });
  it("a thread with a hole in it is not read on half the words", async () => {
    const fake = (async (url: string) => url.includes("/threads/") ? new Response(JSON.stringify({ messages: [{ id: "a" }] })) : new Response("", { status: 500 })) as typeof fetch;
    await expect(getGmailThreadRaw("tok", "t", fake)).rejects.toThrow(/refused a message/);
  });
});

describe("the read's edges", () => {
  it("resumeOn only on 'later' and only a real date; an excerpt not in their words becomes empty", () => {
    expect(settleRead({ disposition: "warm", side: "unknown", resumeOn: "2027-01-05", excerpt: "" }, "x")).toBeNull();
    expect(settleRead({ disposition: "later", side: "unknown", resumeOn: "2027-02-30", excerpt: "" }, "x")).toBeNull();
    expect(settleRead({ disposition: "later", side: "unknown", resumeOn: "2027-02-28", excerpt: "" }, "x")?.resumeOn).toBe("2027-02-28");
    expect(settleRead({ disposition: "call", side: "unknown", resumeOn: null, excerpt: "we are in for $5M" }, "Happy to talk.")?.excerpt).toBe("");
  });
  it("an unreadable or missing mode is SHADOW; only an exact LIVE is live", () => {
    expect(deskModeOf(null)).toBe("SHADOW");
    expect(deskModeOf("{not json")).toBe("SHADOW");
    expect(deskModeOf('{"mode":"live"}')).toBe("SHADOW");
    expect(deskModeOf('{"mode":"LIVE"}')).toBe("LIVE");
  });
});

describe("the schedule", () => {
  it("is seeded ACTIVE for Wesley at 05:45 on her clock, in SHADOW", async () => {
    const row = await env.WP_OS_DB.prepare("SELECT status, schedule_kind, daily_at_utc, daily_at_tz, target_id, payload_json, data_class FROM scheduled_job WHERE job_key = 'lp_replies_daily'").first();
    expect(row).toEqual({ status: "ACTIVE", schedule_kind: "DAILY_AT", daily_at_utc: "05:45", daily_at_tz: "America/Chicago", target_id: "aie_wesley", payload_json: '{"mode":"SHADOW"}', data_class: "LP_PRIVATE" });
  });
  it("05:45 Central is 11:45Z in winter and 10:45Z in summer, across both clock changes", () => {
    const job = { schedule_kind: "DAILY_AT" as const, interval_minutes: null, daily_at_utc: "05:45", daily_at_tz: "America/Chicago" };
    expect(computeNextRun(job, new Date("2026-12-04T12:00:00Z"))).toBe("2026-12-05T11:45:00.000Z");
    expect(computeNextRun(job, new Date("2027-03-13T12:00:00Z"))).toBe("2027-03-14T10:45:00.000Z");
    expect(computeNextRun(job, new Date("2027-11-06T12:00:00Z"))).toBe("2027-11-07T11:45:00.000Z");
  });
  it("the dispatcher runs it before the kind switch", () => {
    const jobs = readFileSync(fileURLToPath(new URL("../src/worker/services/jobs.ts", import.meta.url)), "utf8");
    expect(jobs).toMatch(/job\.job_key === "lp_replies_daily"[\s\S]{0,300}runLpReplyDesk/);
  });
});

