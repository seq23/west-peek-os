import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { handleInboundEmail } from "../src/worker/effects/inboundEmail";
import { firmMachineMailNeedsNoCard, isFirmSelfTest } from "../src/shared/intake/firmSelfTest";
import type { Reader } from "../src/worker/services/partnerUnderstood";

/**
 * 6 Nov 2026: "Form key check (ignore)" from hello@joinwestpeek.com opened an "Unclear email" card for Porter
 * (wc_aa2d2450…) that spent three attempts and four Mac seat runs. The firm's own signed "(ignore)" send opens
 * nothing; a stranger's, an unsigned one, or one without the mark still goes through the door as before.
 */
let t: TestDb;
let env: Env;
const FIRM_AUTH = "mx.cloudflare.net; spf=pass smtp.mailfrom=bounce.joinwestpeek.com; dkim=pass header.d=joinwestpeek.com; dmarc=pass header.from=joinwestpeek.com";

function fakeBucket() {
  const store = new Map<string, Uint8Array>();
  return {
    put: async (key: string, body: ArrayBuffer | Uint8Array | string) => {
      store.set(key, typeof body === "string" ? new TextEncoder().encode(body) : body instanceof Uint8Array ? body : new Uint8Array(body));
      return { key };
    },
    get: async (key: string) => {
      const b = store.get(key);
      return b ? { arrayBuffer: async () => b.buffer, text: async () => new TextDecoder().decode(b) } : null;
    },
  };
}

let seq = 0;
async function send(from: string, subject: string, auth: string, body = "New West Peek forms key works. Ignore.", readers?: readonly Reader[]): Promise<void> {
  const messageId = `<selftest-${Date.now()}-${++seq}@email.amazonses.com>`;
  const raw = [`From: West Peek <${from}>`, "To: os@joinwestpeek.com", `Subject: ${subject}`, `Message-ID: ${messageId}`, `Authentication-Results: ${auth}`, "", body].join("\r\n");
  const bytes = new TextEncoder().encode(raw);
  const headers = new Headers({ from: `West Peek <${from}>`, to: "os@joinwestpeek.com", subject, "message-id": messageId, "authentication-results": auth });
  await handleInboundEmail({ from: "0100-bounce@amazonses.com", to: "os@joinwestpeek.com", headers, raw: new Blob([bytes]).stream(), rawSize: bytes.byteLength }, env, readers ? { readers } : {});
}
async function cardsTitled(subject: string): Promise<number> {
  const r = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card WHERE title LIKE ?1").bind(`%${subject}%`).first<{ n: number }>();
  return Number(r?.n ?? 0);
}

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_DOCUMENTS: fakeBucket() as never } as Partial<Env>);
});
afterAll(async () => {
  await disposeTestDb(t);
});

describe("the firm's own (ignore) test send", () => {
  it("opens no card, and the arrival is kept and recorded", async () => {
    await send("hello@joinwestpeek.com", "Form key check (ignore)", FIRM_AUTH);
    expect(await cardsTitled("Form key check")).toBe(0);
    const ev = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'inbound_email.self_test'").first<{ n: number }>();
    expect(Number(ev?.n)).toBe(1);
    const kept = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM inbound_message WHERE subject = 'Form key check (ignore)'").first<{ n: number }>();
    expect(Number(kept?.n)).toBe(1);
  });

  // #360: the forms-mailer's daily signed form check, 12 "Unclear email" cards from 6 Nov to 13 Nov 2026.
  it("the daily [probe] form check opens no card, and is kept and recorded the same way", async () => {
    const before = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'inbound_email.self_test'").first<{ n: number }>();
    await send("hello@joinwestpeek.com", "[probe] New enquiry from a form check", FIRM_AUTH, "Automatic daily check. Ignore.");
    expect(await cardsTitled("New enquiry from a form check")).toBe(0);
    const after = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'inbound_email.self_test'").first<{ n: number }>();
    expect(Number(after?.n) - Number(before?.n)).toBe(1);
    const kept = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM inbound_message WHERE subject = '[probe] New enquiry from a form check'").first<{ n: number }>();
    expect(Number(kept?.n)).toBe(1);
  });

  it("a [probe] subject from a stranger, or forged, still reaches Porter", async () => {
    await send("someone@example.com", "[probe] New enquiry from outside", "mx.cloudflare.net; spf=pass smtp.mailfrom=example.com; dkim=pass header.d=example.com; dmarc=pass");
    expect(await cardsTitled("New enquiry from outside")).toBeGreaterThan(0);
    await send("hello@joinwestpeek.com", "[probe] New enquiry from a forger", "mx.cloudflare.net; spf=fail; dkim=none; dmarc=fail");
    expect(await cardsTitled("New enquiry from a forger")).toBeGreaterThan(0);
    await send("hello@joinwestpeek.com", "New enquiry from an unmarked sender", FIRM_AUTH, "A real enquiry.");
    expect(await cardsTitled("New enquiry from an unmarked sender")).toBeGreaterThan(0);
  });

  it("the same subject from a stranger still reaches Porter", async () => {
    await send("someone@example.com", "Key check (ignore)", "mx.cloudflare.net; spf=pass smtp.mailfrom=example.com; dkim=pass header.d=example.com; dmarc=pass");
    expect(await cardsTitled("Key check (ignore)")).toBeGreaterThan(0);
  });

  it("a forged firm address that fails DMARC still reaches Porter", async () => {
    await send("hello@joinwestpeek.com", "Forged check (ignore)", "mx.cloudflare.net; spf=fail; dkim=none; dmarc=fail");
    expect(await cardsTitled("Forged check (ignore)")).toBeGreaterThan(0);
  });

  it("the firm's own address WITHOUT the mark still reaches Porter", async () => {
    await send("hello@joinwestpeek.com", "A real question about the site", FIRM_AUTH, "Can someone look at the join page?");
    expect(await cardsTitled("A real question about the site")).toBeGreaterThan(0);
  });

  it("the mark is read only at the start or end of the subject", () => {
    const v = { passed: true, signing_domain: "joinwestpeek.com" };
    expect(isFirmSelfTest({ from: "hello@joinwestpeek.com", subject: "[test] resend key", verdict: v, isPartner: false })).toBe(true);
    expect(isFirmSelfTest({ from: "hello@joinwestpeek.com", subject: "Please don't (ignore) this", verdict: v, isPartner: false })).toBe(false);
    expect(isFirmSelfTest({ from: "hello@joinwestpeek.com", subject: "check (ignore)", verdict: { passed: true, signing_domain: "evil.com" }, isPartner: false })).toBe(false);
    expect(isFirmSelfTest({ from: "hello@joinwestpeek.com", subject: "check (ignore)", verdict: v, isPartner: true })).toBe(false);
  });
});

/*
 * 14 Dec 2026 (wc_2c1968c7…): the partner tail's production test of the Top Barz voting code sent real codes to os@;
 * three "Unclear email" cards opened and the third asked Sequoia whose Top Barz was. The firm's own signed app mail
 * with no mark is read for meaning: a machine notice that asks nothing opens no card; one with an ask still reaches Porter.
 */
const readAs = (o: { sender_kind: string; asks: string[]; we_owe: string }): Reader => ({
  name: "CLAUDE",
  read: async () => ({ ok: true, detail: "ok", reader: "CLAUDE", text: JSON.stringify({ sender_kind: o.sender_kind, asks: o.asks, redirect_to: null, redirect_kind: "none", inbox_unread: false, wants_stop: false, declines: false, we_owe: o.we_owe, summary: "a one-time voting code", nothing_owed: o.we_owe === "none" ? "no_ask" : "owed", intent: "none", answer: "not_an_answer", items: [], all_items: "none", deadline: null }) }),
});
const CODE_BODY = "Your Top Barz voting code is 018077\n\nIt works for 10 minutes. Enter it on the voting page to count your vote.";

describe("the firm's own app's machine mail", () => {
  it("a voting code from the firm's own signed sender opens no card, and is kept and recorded", async () => {
    await send("topbarz@joinwestpeek.com", "018077 is your Top Barz voting code", FIRM_AUTH, CODE_BODY, [readAs({ sender_kind: "system", asks: [], we_owe: "none" })]);
    expect(await cardsTitled("018077 is your Top Barz")).toBe(0);
    const ev = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'inbound_email.firm_machine_mail'").first<{ n: number }>();
    expect(Number(ev?.n)).toBe(1);
    const kept = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM inbound_message WHERE subject = '018077 is your Top Barz voting code'").first<{ n: number }>();
    expect(Number(kept?.n)).toBe(1);
  });

  it("the firm's own sender with an ask in it (a cash-rule change for Porter) still reaches Porter", async () => {
    await send("hello@joinwestpeek.com", "Cash rule 3 change from Scooter", FIRM_AUTH, "Rule 3 should split fees 60/40.", [readAs({ sender_kind: "system", asks: ["reword cash rule 3"], we_owe: "reword the rule" })]);
    expect(await cardsTitled("Cash rule 3 change")).toBeGreaterThan(0);
  });

  it("with no model read, or from a stranger or a forger, it still reaches Porter", async () => {
    await send("topbarz@joinwestpeek.com", "111111 is your Top Barz voting code", FIRM_AUTH, CODE_BODY);
    expect(await cardsTitled("111111 is your Top Barz")).toBeGreaterThan(0);
    await send("codes@example.com", "222222 is your voting code", "mx.cloudflare.net; spf=pass smtp.mailfrom=example.com; dkim=pass header.d=example.com; dmarc=pass", CODE_BODY, [readAs({ sender_kind: "system", asks: [], we_owe: "none" })]);
    expect(await cardsTitled("222222 is your voting code")).toBeGreaterThan(0);
    await send("topbarz@joinwestpeek.com", "333333 is your Top Barz voting code", "mx.cloudflare.net; spf=fail; dkim=none; dmarc=fail", CODE_BODY, [readAs({ sender_kind: "system", asks: [], we_owe: "none" })]);
    expect(await cardsTitled("333333 is your Top Barz")).toBeGreaterThan(0);
  });

  it("only a machine notice that asks nothing and is owed nothing needs no card", () => {
    expect(firmMachineMailNeedsNoCard(null)).toBe(false);
    expect(firmMachineMailNeedsNoCard({ senderKind: "system", asks: [], weOwe: null })).toBe(true);
    expect(firmMachineMailNeedsNoCard({ senderKind: "auto_reply", asks: [], weOwe: null })).toBe(true);
    expect(firmMachineMailNeedsNoCard({ senderKind: "person", asks: [], weOwe: null })).toBe(false);
    expect(firmMachineMailNeedsNoCard({ senderKind: "system", asks: ["reword rule 3"], weOwe: null })).toBe(false);
    expect(firmMachineMailNeedsNoCard({ senderKind: "system", asks: [], weOwe: "a reply" })).toBe(false);
  });
});
