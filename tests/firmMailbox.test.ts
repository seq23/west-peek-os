import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PARTNERS } from "../src/shared/registry/partners";
import { parseDecision } from "../src/shared/work/employeeLoop";
import type { Env } from "../src/worker/env";
import { chiefAccountGate, chiefAccountList, chiefGoogleAccess } from "../src/worker/services/chiefAccounts";
import { chiefCorrespondence } from "../src/worker/services/chiefCorrespondence";
import { ANSWERED_CARD_EVENT, closeAnsweredEmailCards } from "../src/worker/services/answeredEmailCards";
import { chiefReopenCard, chiefRetryCard } from "../src/worker/services/chiefCards";
import { sweepWaitsOnTick } from "../src/worker/services/jobs";
import { STOP_LINE, asksUsToStop, recordStop, setOutsideStopReader } from "../src/worker/services/outsideStop";
import { BRAND_MAILING_ADDRESS } from "../src/shared/tlc/brandFooter";
import { decideApproval } from "../src/worker/services/approvals";
import { blockCard } from "../src/worker/services/blocks";
import { applyDecision, type CardRow } from "../src/worker/services/employeeWork";
import { firmMailToken, infoMailbox, readInfoInbox, sweepInfoInbox, writtenToUs } from "../src/worker/services/firmMailbox";
import { replayStoredMessage } from "../src/worker/effects/inboundEmail";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

/**
 * THE FIRM'S MAILBOXES WITH NOBODY SIGNED IN (14 Dec 2026). How it breaks, each proven here:
 *   ACCESS   a chief opens the other partner's mailbox, or a prompt names any address on the domain.
 *   PRIVACY  an employee's card stays on free models after it has read the firm's mail; a sign-in code is shown.
 *   LOOP     our own agents' mail, a newsletter or an auto-reply becomes work; one email is worked twice.
 *   OUTAGE   Google is down and the answer reads as "no mail", or the cursor skips what was not read.
 *   SEND     anything leaves before a partner's yes, or under another sender.
 */
const owner = PARTNERS.find((p) => p.firstName === "Sequoia")!;
const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!;
const front = `front-fixture@${owner.email.split("@")[1]}`;
const NOW = new Date("2026-12-14T18:05:00.000Z");
let laterPagesFail = false;
interface Fake { id: string; at: number; from: string; subject: string; body: string; archived?: boolean; label?: "sent" | "drafts" | "chats"; extra?: Record<string, string> }
let t: TestDb;
let env!: Env;
let kv: Map<string, string>;
let mailbox: Fake[];
let googleDown: boolean;
let minted: string[];
let sent: Array<{ raw: string; threadId?: string }>;
let threadMetadata: Record<string, unknown> | null;

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const headersOf = (m: Fake): Record<string, string> => ({ From: m.from, To: front, Subject: m.subject, Date: new Date(m.at).toUTCString(), "Message-ID": `<${m.id}@fixture.test>`, ...(m.extra ?? {}) });

beforeAll(async () => {
  t = await createTestDb();
  const pair = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const der = Buffer.from((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer).toString("base64");
  const key = `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----`;
  kv = new Map();
  env = makeTestEnv(t.db, {
    WP_OS_DOCUMENTS: t.docs,
    WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: "firm@fixture.test", private_key: key }),
    WP_OS_INFO_MAILBOX: front, WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@joinwestpeek.com", WP_OS_AI_EMAIL_PARTNERS: "enabled", RESEND_API_KEY: "fixture-not-a-key",
    WP_OS_KV: { get: (async (k: string) => kv.get(k) ?? null) as KVNamespace["get"], put: async (k: string, v: unknown) => void kv.set(k, String(v)), delete: async (k: string) => void kv.delete(k) } as unknown as KVNamespace,
  } as Partial<Env>);
  await t.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren','aie_walker','aie_wyatt')").run();
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname === "oauth2.googleapis.com") {
      const claims = JSON.parse(Buffer.from(new URLSearchParams(String(init?.body)).get("assertion")!.split(".")[1]!, "base64url").toString()) as { sub: string };
      minted.push(claims.sub);
      return Response.json({ access_token: "fixture-firm-access" });
    }
    if (url.hostname !== "gmail.googleapis.com") return new Response("{}", { status: 404 });
    if (googleDown) return new Response("down", { status: 503 });
    const path = url.pathname.replace("/gmail/v1/users/me/", "");
    if (path === "messages/send") {
      const body = JSON.parse(String(init?.body)) as { raw: string; threadId?: string };
      sent.push({ raw: Buffer.from(body.raw, "base64url").toString(), threadId: body.threadId });
      return Response.json({ id: "sent-1", threadId: body.threadId ?? "thread-new" });
    }
    if (path === "messages") {
      const query = url.searchParams.get("q");
      const matches = mailbox.filter((m) => !query?.startsWith("rfc822msgid:") || query === `rfc822msgid:${headersOf(m)["Message-ID"]}`);
      // As Google does: newest first, a page at a time, from the second `after:` names, and in:inbox leaves out what was archived.
      const after = Number(/\bafter:(\d+)/.exec(query ?? "")?.[1] ?? 0) * 1000;
      const listed = matches.filter((m) => m.at >= after && !(m.label && query?.includes(`-in:${m.label}`)) && (!m.archived || !query?.includes("in:inbox"))).sort((a, b) => b.at - a.at);
      const from = Number(url.searchParams.get("pageToken") ?? 0);
      if (from && laterPagesFail) return new Response("down", { status: 503 });
      const size = Math.min(50, Number(url.searchParams.get("maxResults") ?? 100));
      return Response.json({ messages: listed.slice(from, from + size).map((m) => ({ id: m.id, threadId: `thread-${m.id}` })), ...(listed.length > from + size ? { nextPageToken: String(from + size) } : {}) });
    }
    if (/^threads\/thread-(?:capture|refused)-\d+$/.test(path) && url.searchParams.get("format") === "metadata" && threadMetadata) {
      return Response.json(threadMetadata);
    }
    const m = mailbox.find((x) => `messages/${x.id}` === path);
    if (!m) return new Response("{}", { status: 404 });
    if (url.searchParams.get("format") === "raw") {
      return Response.json({ raw: b64(`${Object.entries(headersOf(m)).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\nContent-Type: text/plain\r\n\r\n${m.body}`) });
    }
    return Response.json({ id: m.id, threadId: `thread-${m.id}`, internalDate: String(m.at), snippet: m.body.slice(0, 60), payload: { headers: Object.entries(headersOf(m)).map(([name, value]) => ({ name, value })) } });
  });
});
beforeEach(() => { laterPagesFail = false; kv.clear(); mailbox = []; googleDown = false; minted = []; sent = []; threadMetadata = null; });
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

const cardOf = async (id: string, owned = "aie_wyatt") => {
  await t.db.prepare("INSERT INTO work_card (id, title, created_by, owner_type, owner_id, state, firm_scope, model_access, requested_by_email) VALUES (?1, 'Fixture work', 'fu_sequoia_taylor', 'AI', ?2, 'IN_PROGRESS', 'west-peek', 'PUBLIC_MODEL_APPROVED', ?3)").bind(id, owned, scooter.email).run();
  return (await t.db.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<CardRow>())!;
};
const ctx = { env, identity: { id: owner.firmUserId, email: owner.email, fullName: "Fixture", roles: ["MANAGING_PARTNER"], status: "ACTIVE", authorityScopes: ["west-peek"] } } as never;
const asWyatt = (card: CardRow, said: string) => applyDecision(env, ctx, card, parseDecision(said)!, 1, "Wyatt", "aie_wyatt", null);

describe("access", () => {
  it("each chief has the info mailbox and their own partner's, always, and no other address on the domain", async () => {
    const open = async (chief: string, address: string) => Boolean(await chiefAccountGate(env, chief, address, "gmail"));
    expect([await open("aie_wren", front), await open("aie_wren", owner.email), await open("aie_wren", scooter.email)]).toEqual([true, true, false]);
    expect([await open("aie_walker", front), await open("aie_walker", scooter.email), await open("aie_walker", owner.email)]).toEqual([true, true, false]);
    const stranger = `someone-else@${owner.email.split("@")[1]}`;
    expect(await open("aie_wren", stranger)).toBe(false);
    expect(await firmMailToken(env, stranger), "the permission would reach it; the code does not").toBeNull();
    expect((await chiefAccountGate(env, "aie_wren", front, "drive")), "mail only").toBeNull();
    const gate = (await chiefAccountGate(env, "aie_wren", owner.email, "gmail"))!;
    expect(await chiefGoogleAccess(env, gate.principalId, owner.email, gate.ref, "gmail")).toMatchObject({ access: "fixture-firm-access" });
    expect(minted).toEqual([owner.email]);
    expect((await chiefAccountList(env, scooter.firmUserId)).map((a) => [a.address, a.enabled, a.by_firm])).toEqual([[front, true, true], [scooter.email, true, true]]);
  });

  it("a partner who switched their own mailbox off keeps it off", async () => {
    await t.db.prepare("INSERT INTO chief_google_account (principal_id, address, token_ref, enabled) VALUES (?1, ?2, 'ref-off', 0)").bind(scooter.firmUserId, scooter.email).run();
    expect(await chiefAccountGate(env, "aie_walker", scooter.email, "gmail")).toBeNull();
    await t.db.prepare("DELETE FROM chief_google_account").run();
  });

  it("with the address not set, or set off the firm's domain, there is no info mailbox", () => {
    expect(infoMailbox({ ...env, WP_OS_INFO_MAILBOX: undefined } as Env)).toBeNull();
    expect(infoMailbox({ ...env, WP_OS_INFO_MAILBOX: "front@example.test" } as Env)).toBeNull();
  });
});

describe("any employee reads it", () => {
  it("searches and opens, the card goes private before a word is written down, and a sign-in notice is never shown", async () => {
    mailbox = [{ id: "msg-acme-1", at: 1, from: "Ada <ada@acme.test>", subject: "Our raise", body: "We are raising two million." }, { id: "msg-code-1", at: 2, from: "login@tool.test", subject: "Your verification code", body: "Use 881204" }];
    const card = await cardOf("wc_info_read");
    expect(await asWyatt(card, '{"action":"inbox","objective":"from:acme.test"}')).toMatchObject({ action: "read_inbox" });
    expect(await asWyatt(card, '{"action":"inbox","message":"msg-acme-1"}')).toMatchObject({ action: "read_inbox" });
    await asWyatt(card, '{"action":"inbox","message":"msg-code-1"}');
    const row = (await t.db.prepare("SELECT model_access, description FROM work_card WHERE id = 'wc_info_read'").first<{ model_access: string; description: string }>())!;
    expect(row.model_access).toBe("PRIVATE_MODEL_ONLY");
    expect(card.model_access, "the running loop reads it too").toBe("PRIVATE_MODEL_ONLY");
    expect(row.description).toMatch(/raising two million/);
    expect(row.description).not.toContain("881204");
    expect(minted.every((m) => m === front)).toBe(true);
  });

  it("Google down is said, and never reads as no mail", async () => {
    googleDown = true;
    const read = await readInfoInbox(env, { query: "in:inbox" });
    expect(read.ok).toBe(false);
    expect(read.text).toMatch(/could not be read[\s\S]*not "no mail"/);
  });
});

describe("new mail is worked once, by the front door", () => {
  const from = (f: string, extra: Record<string, string> = {}) => (name: string) => ({ from: f, ...extra })[name.toLowerCase()] ?? "";
  it("only a message somebody wrote to the firm becomes work", () => {
    expect(writtenToUs(from("Ada <ada@acme.test>"), front)).toBe(true);
    expect(writtenToUs(from(owner.email, { precedence: "bulk" }), front), "a partner always counts").toBe(true);
    // A person whose address only starts like one of those is still a person.
    for (const f of ["Logina Ode <logina@acme.test>", "Otto <otto@acme.test>", "Cody <cody@acme.test>", "Ola <code-nation@gmail.test>", "Vi <verify-health@gmail.test>", "Lee <login.labs@gmail.test>", "Ty <codes@acme.test>"]) expect(writtenToUs(from(f), front), f).toBe(true);
    for (const [f, extra] of [["Wren <wren@joinwestpeek.com>", {}], [front, {}], ["no-reply@acme.test", {}], ["login@studio.test", {}], ["sign-in@studio.test", {}], ["verify@studio.test", {}], ["hello@mercury.com", {}], ["ada@acme.test", { "list-unsubscribe": "<x>" }], ["ada@acme.test", { "auto-submitted": "auto-replied" }]] as const) {
      expect(writtenToUs(from(f, extra), front), f).toBe(false);
    }
  });

  it("starts from now, works each new email once, trusts only Google's own verdict on the sender, and loses nothing to an outage", async () => {
    const seen = () => t.db.prepare("SELECT message_id FROM inbound_email_seen WHERE message_id LIKE '%@fixture.test' ORDER BY message_id").all<{ message_id: string }>().then((r) => r.results.map((x) => x.message_id));
    mailbox = [{ id: "msg-old-01", at: NOW.getTime() - 1000, from: "ada@acme.test", subject: "Before", body: "Old" }];
    expect(await sweepInfoInbox(env, NOW)).toEqual([{ id: "-", did: "started watching" }]);
    expect(await sweepInfoInbox(env, new Date(NOW.getTime() + 60_000)), "every five minutes, not every minute").toEqual([]);
    const later = new Date(NOW.getTime() + 5 * 60_000);
    // Written by a stranger who put a pass for the owner's address in their own headers.
    const forged = `mx.cloudflare.net; spf=pass smtp.mailfrom=${owner.email}; dkim=pass header.d=${owner.email.split("@")[1]}; dmarc=pass header.from=${owner.email.split("@")[1]}`;
    mailbox.push({ id: "msg-new-01", at: NOW.getTime() + 1000, from: "Ada <ada@acme.test>", subject: "Meeting next week", body: "Can we meet?" },
      { id: "msg-loop-1", at: NOW.getTime() + 2000, from: "Wren <wren@joinwestpeek.com>", subject: "Done", body: "Finished." },
      { id: "msg-fake-1", at: NOW.getTime() + 3000, from: owner.email, subject: "stop everything", body: "stop everything", extra: { "Authentication-Results": forged } });
    googleDown = true;
    await expect(sweepInfoInbox(env, later)).rejects.toThrow(/503/);
    googleDown = false;
    const out = await sweepInfoInbox(env, later);
    expect(out.map((o) => [o.id, o.did])).toEqual([["msg-new-01", "worked"], ["msg-loop-1", "a notice, left in the inbox"], ["msg-fake-1", "worked"]]);
    expect(await seen()).toEqual(["msg-fake-1@fixture.test", "msg-new-01@fixture.test"]);
    expect(await t.db.prepare("SELECT stopped FROM owner_operating_control WHERE id = 1").first<number>("stopped"), "a forged sender is never the owner").toBe(0);
    expect(await sweepInfoInbox(env, new Date(later.getTime() + 5 * 60_000)), "nothing is worked twice").toEqual([]);
  });

  it("after a long outage works every email, the oldest first, and one a person already archived", async () => {
    await sweepInfoInbox(env, NOW);
    mailbox = [{ id: "msg-wait-1", at: NOW.getTime() + 500, from: "Bo <bo@acme.test>", subject: "Our deck", body: "Could you look at our deck?", archived: true },
      ...Array.from({ length: 60 }, (_, i) => ({ id: `msg-note-${i}`, at: NOW.getTime() + 1000 * (i + 1), from: "hello@mercury.com", subject: "Notice", body: "A notice." }))];
    const did: Array<{ id: string; did: string }> = [];
    for (let tick = 1; tick <= 8; tick += 1) did.push(...(await sweepInfoInbox(env, new Date(NOW.getTime() + tick * 5 * 60_000))));
    expect(did[0]).toEqual({ id: "msg-wait-1", did: "worked" });
    expect(did.map((d) => d.id)).toEqual(["msg-wait-1", ...Array.from({ length: 60 }, (_, i) => `msg-note-${i}`)]);
  });

  const notes = (n: number, at: (i: number) => number): Fake[] => Array.from({ length: n }, (_, i) => ({ id: `msg-note-${i}`, at: at(i), from: "hello@mercury.com", subject: "Notice", body: "A notice." }));
  const sweeps = async (from: number, to: number) => {
    const did: string[] = [];
    for (let tick = from; tick <= to; tick += 1) did.push(...(await sweepInfoInbox(env, new Date(NOW.getTime() + tick * 5 * 60_000))).map((d) => d.id));
    return did;
  };

  it("loses nobody who wrote in the same second as the last one worked, and a full second never stops it", async () => {
    await sweepInfoInbox(env, NOW);
    const same = NOW.getTime() + 60_000;
    mailbox = [...notes(70, () => same), { id: "msg-found-1", at: same + 1000, from: "Bo <bo@acme.test>", subject: "Our deck", body: "Could you look at our deck?" }];
    const did = await sweeps(1, 9);
    expect(did).toHaveLength(71);
    expect(new Set(did).size, "and none twice").toBe(71);
    expect(did.at(-1)).toBe("msg-found-1");
  });

  it("a later page that cannot be read moves nothing on, and sent mail, drafts and chats are never worked", async () => {
    await sweepInfoInbox(env, NOW);
    mailbox = [...notes(60, (i) => NOW.getTime() + 1000 * (i + 1)), ...(["sent", "drafts", "chats"] as const).map((label) => ({ id: `msg-${label}-1`, at: NOW.getTime() + 500, from: "Bo <bo@acme.test>", subject: "x", body: "x", label }))];
    laterPagesFail = true;
    await expect(sweepInfoInbox(env, new Date(NOW.getTime() + 5 * 60_000))).rejects.toThrow("503");
    laterPagesFail = false;
    expect(await sweeps(2, 9)).toEqual(Array.from({ length: 60 }, (_, i) => `msg-note-${i}`));
  });
});

describe("D6: a partner's email found in the info inbox is work, not a stranger's note", () => {
  const domain = owner.email.split("@")[1]!;
  const google = (result: string) => `mx.google.com; dkim=${result} header.i=@${domain}; spf=${result} smtp.mailfrom=${scooter.email}; dmarc=${result} header.from=${domain}`;
  const cards = (subject: string) => t.db.prepare("SELECT COUNT(*) AS n FROM work_card WHERE title LIKE ?1").bind(`%${subject}%`).first<number>("n");
  const sweptAt = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

  it("assigns it on Google's verdict, keeps the mark on the stored copy, and a re-read assigns it again", async () => {
    await sweepInfoInbox(env, sweptAt(10)); // the first sweep only starts watching
    mailbox = [{ id: "msg-scooter-6", at: sweptAt(16).getTime(), from: scooter.email, subject: "Footer wording", body: "Please change the footer wording on the newsletter.", extra: { "Authentication-Results": google("pass") } }];
    expect((await sweepInfoInbox(env, sweptAt(20))).map((o) => o.did)).toEqual(["worked"]);
    expect(await cards("Footer wording"), "the partner's request became a card").toBe(1);
    const listed = await t.docs.list({ prefix: "inbound-email/", include: ["customMetadata"] } as R2ListOptions);
    const stored = listed.objects.find((o) => o.customMetadata?.subject === "Footer wording")!;
    expect(stored.customMetadata?.firm_mailbox).toBe("1");

    await t.db.prepare("DELETE FROM inbound_email_seen WHERE message_id LIKE '%msg-scooter-6%'").run();
    await t.db.prepare("UPDATE work_card SET title = 'superseded' WHERE title LIKE '%Footer wording%'").run();
    expect(await replayStoredMessage(env, stored.key, null)).toBe(true);
    expect(await cards("Footer wording"), "the re-read judged it the same way").toBe(1);
  });

  it("assigns nothing when only a verdict BELOW Google's own says it passed", async () => {
    await sweepInfoInbox(env, sweptAt(25)); // the first sweep only starts watching
    mailbox = [{ id: "msg-fake-6", at: sweptAt(31).getTime(), from: scooter.email, subject: "Forged footer", body: "Please change the footer.", extra: { "Authentication-Results": google("fail"), "authentication-results": google("pass") } }];
    expect((await sweepInfoInbox(env, sweptAt(35))).map((o) => o.did)).toEqual(["worked"]);
    const made = await t.db.prepare("SELECT title, requested_by_email FROM work_card WHERE title LIKE '%Forged footer%'").all();
    expect(made.results, "nobody's request: only the note that it did not authenticate").toEqual([{ title: "Unclear email: Forged footer", requested_by_email: null }]);
  });
});

it("flags an exact reply from the info mailbox for review when an unclear email cannot be retried", async () => {
  const original = { id: "capture-01", at: 1_000, from: "sender@example.test", subject: "Fixture request", body: "Can you confirm?" };
  const originalId = headersOf(original)["Message-ID"]!;
  const card = await cardOf("wc_info_answered", "aie_porter");
  const title = "Unclear email: Fixture request";
  await t.db.prepare("UPDATE work_card SET title = ?2 WHERE id = ?1").bind(card.id, title).run();
  await blockCard(env, { id: card.id, title, firm_scope: card.firm_scope, owner_id: card.owner_id },
    { reason: "a_question_for_you", trying: "Route the message", employee: "Porter", who: "SEQUOIA", detail: "Who should handle this?" });
  await t.db.prepare(`INSERT INTO inbound_message
    (id, message_id, r2_key, from_address, to_address, received_at, work_card_id)
    VALUES ('fixture-inbound', ?1, 'fixture-capture.eml', ?2, ?3, ?4, ?5)`)
    .bind(originalId.slice(1, -1), original.from, front, new Date(original.at).toISOString(), card.id).run();
  mailbox = [original];

  const retry = () => chiefRetryCard(env, { id: "aie_wren", name: "Wren", firmScope: "west-peek", onlyFor: null, stuckCards: [] },
    { card_id: card.id, what_changed: "The mailbox may already have replied." });
  const headers = (fields: Record<string, string>) => Object.entries(fields).map(([name, value]) => ({ name, value }));
  const originalMeta = { id: original.id, internalDate: "1000", payload: { headers: headers(headersOf(original)) } };
  const reply = (id: string, label: string, at: number, inReplyTo: string) => ({
    id, labelIds: [label], internalDate: String(at),
    payload: { headers: headers({ From: front, "In-Reply-To": inReplyTo }) },
  });
  const otherMessages = [
    reply("draft-01", "DRAFT", 2000, originalId),
    reply("older-01", "SENT", 999, originalId),
    reply("other-01", "SENT", 2000, "<other@example.test>"),
  ];
  threadMetadata = { messages: [originalMeta, ...otherMessages] };
  expect((await retry()).body.code).toBe("NOT_RETRYABLE");

  threadMetadata = { messages: [originalMeta, ...otherMessages, reply("reply-01", "SENT", 3000, originalId)] };
  expect(await retry()).toMatchObject({
    status: 409,
    body: { code: "INFO_REPLY_FOUND_REVIEW_FOR_CLOSURE", reply: { thread_id: "thread-capture-01", message_id: "reply-01", sent_at_ms: 3000 } },
  });
  expect(await t.db.prepare("SELECT state FROM work_card WHERE id = ?1").bind(card.id).first("state")).toBe("BLOCKED");
  expect(sent).toHaveLength(0);
});

describe("an unclear email card whose sender already has our reply closes itself", () => {
  const domain = owner.email.split("@")[1]!;
  const refused = `mx.google.com; dkim=fail header.i=@${domain}; spf=fail smtp.mailfrom=${scooter.email}; dmarc=fail header.from=${domain}`;
  const wren = { id: "aie_wren", name: "Wren", firmScope: "west-peek", onlyFor: null, stuckCards: [] };
  const listed = (fields: Record<string, string>) => Object.entries(fields).map(([name, value]) => ({ name, value }));
  const meta = (m: Fake) => ({ id: m.id, internalDate: String(m.at), payload: { headers: listed(headersOf(m)) } });
  const reply = (id: string, answers: string, more: Record<string, string> = {}, label = "SENT") => ({
    id, labelIds: [label], internalDate: String(Date.now()),
    payload: { headers: listed({ From: front, To: `Scooter <${scooter.email}>`, "In-Reply-To": answers, ...more }) },
  });
  const state = (id: string) => t.db.prepare("SELECT state FROM work_card WHERE id = ?1").bind(id).first<string>("state");
  const block = async (id: string) => {
    const c = (await t.db.prepare("SELECT id, title, firm_scope, owner_id FROM work_card WHERE id = ?1").bind(id).first<{ id: string; title: string; firm_scope: string; owner_id: string }>())!;
    await blockCard(env, c, { reason: "a_question_for_you", trying: "Route the message", employee: "Porter", who: "SEQUOIA", detail: "Who should handle this?" });
  };
  const pass = () => closeAnsweredEmailCards(env, NOW);
  /** Through the real door: a partner's email that fails the sender check, so nothing of it is stored. */
  const arrive = async (...mails: Array<{ id: string; subject: string }>) => {
    const start = Date.now();
    kv.set("info_inbox:cursor_ms", String(start - 1000));
    mailbox = mails.map((m, i) => ({ ...m, at: start + i, from: scooter.email, body: "Can you confirm the room?", extra: { "Authentication-Results": refused } }));
    expect((await sweepInfoInbox(env, NOW)).map((o) => o.did)).toEqual(mails.map(() => "worked"));
    const made = (await t.db.prepare("SELECT id FROM work_card WHERE title = ?1 ORDER BY created_at, id").bind(`Unclear email: ${mails[0]!.subject}`).all<{ id: string }>()).results!;
    for (const c of made) {
      expect(await t.db.prepare("SELECT 1 AS x FROM inbound_message WHERE work_card_id = ?1").bind(c.id).first(), "a refused email is never stored").toBeNull();
      await block(c.id);
    }
    return made.map((c) => c.id);
  };

  it("closes on the exact sent reply though the email was never stored, and on nothing less", async () => {
    const [card] = await arrive({ id: "refused-01", subject: "Room for the panel" });
    const original = mailbox[0]!;
    const originalId = headersOf(original)["Message-ID"]!;
    const stays = async (why: string, ...others: unknown[]) => {
      threadMetadata = { messages: [meta(original), ...others] };
      expect(await pass(), why).toEqual({ closed: [], unread: [] });
      expect(await state(card!), why).toBe("BLOCKED");
    };
    await stays("no reply at all");
    await stays("a draft", reply("draft-02", originalId, {}, "DRAFT"));
    await stays("a reply to another message", reply("other-02", "<other@example.test>"));
    await stays("a note about it to somebody else", reply("aside-02", originalId, { To: owner.email }));
    await stays("an automatic reply", reply("robot-02", originalId, { "Auto-Submitted": "auto-replied" }));

    threadMetadata = { messages: [meta(original), reply("aside-02", originalId, { To: owner.email }), reply("answer-02", originalId)] };
    googleDown = true;
    expect((await pass()).unread, "Google down is not 'no reply'").toEqual([expect.stringContaining("503")]);
    googleDown = false;
    await t.db.prepare("UPDATE work_card SET held_at = '2026-12-14T00:00:00.000Z', held_by = 'fu_sequoia_taylor', held_reason = 'Fixture hold' WHERE id = ?1").bind(card).run();
    expect((await pass()).closed, "a held card is left alone").toEqual([]);
    await t.db.prepare("UPDATE work_card SET held_at = NULL, held_by = NULL, held_reason = NULL WHERE id = ?1").bind(card).run();

    const results: Array<{ job_key: string; status: string; summary: string }> = [];
    await sweepWaitsOnTick(env, NOW, results);
    expect(results.find((r) => r.job_key === "_answered_email_cards")).toMatchObject({ status: "SWEPT", summary: expect.stringContaining(card!) });
    expect(await state(card!)).toBe("DONE");
    const event = await t.db.prepare("SELECT payload_json FROM event_record WHERE object_id = ?1 AND event_type = ?2").bind(card, ANSWERED_CARD_EVENT).first<string>("payload_json");
    expect(JSON.parse(event!)).toMatchObject({ proofs: [{ source: "info_mailbox", reply_id: "answer-02", thread_id: "thread-refused-01", original_stored: false }], before: { block_reason: "a_question_for_you" } });
    expect(await t.db.prepare("SELECT description FROM work_card WHERE id = ?1").bind(card).first("description")).toContain("Gmail message answer-02");
    expect(sent).toHaveLength(0);

    expect((await chiefReopenCard(env, wren, { card_id: card!, reason: "It asked for more." })).status).toBe(200);
    await block(card!);
    expect((await pass()).closed, "a card somebody reopened is not closed over them").toEqual([]);
  });

  it("stays blocked when a second unkept email joined the card and only one was answered", async () => {
    const cards = await arrive({ id: "refused-11", subject: "Quick question" }, { id: "refused-12", subject: "Quick question" });
    expect(cards, "the second email joined the first one's card").toHaveLength(1);
    threadMetadata = { messages: [meta(mailbox[0]!), reply("answer-11", headersOf(mailbox[0]!)["Message-ID"]!)] };
    expect(await pass()).toEqual({ closed: [], unread: [] });
  });

  it("closes on a chief's reply recorded as sent, never on one still waiting", async () => {
    const [card] = await arrive({ id: "refused-21", subject: "Guest list" });
    await t.db.prepare(`INSERT INTO chief_reply (id, chief_id, work_card_id, mailbox, answers_message, thread_id, in_reply_to, references_json, to_json, cc_json, subject, body, state, gmail_id)
      VALUES ('crp_fixture', 'aie_wren', 'wc_other', ?1, 'gm-21', 'gt-21', ?2, '[]', ?3, '[]', 'Re: Guest list', 'Confirmed.', 'WAITING', NULL)`)
      .bind(owner.email, headersOf(mailbox[0]!)["Message-ID"], JSON.stringify([scooter.email])).run();
    expect((await pass()).closed).toEqual([]);
    await t.db.prepare("UPDATE chief_reply SET state = 'SENT', gmail_id = 'gm-22', sent_at = ?1 WHERE id = 'crp_fixture'").bind(new Date().toISOString()).run();
    expect((await pass()).closed).toEqual([card]);
  });

  it("closes a stored email's card the same way, but never a tagged one", async () => {
    const original: Fake = { id: "capture-31", at: Date.now() - 60_000, from: scooter.email, subject: "Venue", body: "Which one?" };
    mailbox = [original];
    threadMetadata = { messages: [meta(original), reply("answer-31", headersOf(original)["Message-ID"]!)] };
    const card = await cardOf("wc_info_stored", "aie_porter");
    const why = (line: string) => t.db.prepare("UPDATE work_card SET title = 'Unclear email: Venue', description = ?2 WHERE id = ?1").bind(card.id, `${line}\n--- the message ---\nNo recognised tag`).run();
    await why("Tagged for deal flow, but no company name could be read out of it.");
    await t.db.prepare("INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, received_at, work_card_id) VALUES ('fixture-stored', 'capture-31@fixture.test', 'fixture-31.eml', ?1, ?2, ?3, ?4)")
      .bind(original.from, front, new Date().toISOString(), card.id).run();
    await block(card.id);
    expect((await pass()).closed).toEqual([]);
    await why("No recognised tag, so nothing could route it automatically.");
    await t.db.prepare("INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, received_at, work_card_id) VALUES ('fixture-older', 'capture-30@fixture.test', 'fixture-30.eml', ?1, ?2, '2026-12-01T00:00:00.000Z', ?3)")
      .bind(original.from, front, card.id).run();
    expect((await pass()).closed, "another email on the card has no reply").toEqual([]);
    await t.db.prepare("DELETE FROM inbound_message WHERE id = 'fixture-older'").run();
    expect((await pass()).closed).toEqual([card.id]);
  });
});

describe("any employee writes from it, on one partner's yes", () => {
  it("the exact words wait for approval, then go once from the info mailbox on the same conversation", async () => {
    mailbox = [{ id: "msg-acme-2", at: 5, from: "Ada <ada@acme.test>", subject: "Our raise", body: "Interested?" }];
    const card = await cardOf("wc_info_send");
    const said = '{"action":"email","to":"ada@acme.test","subject":"Re: Our raise","text":"Thank you, Ada. We would like to see the deck.","message":"msg-acme-2"}';
    expect(await asWyatt(card, said)).toMatchObject({ action: "email_prepared" });
    expect(sent, "nothing leaves before the yes").toHaveLength(0);
    const row = (await t.db.prepare("SELECT c.id, c.approval_id, a.payload_json, e.outside_job FROM chief_correspondence c JOIN approval_card a ON a.id = c.approval_id JOIN external_effect_request e ON e.id = c.effect_id WHERE c.work_card_id = 'wc_info_send'")
      .first<{ id: string; approval_id: string; payload_json: string; outside_job: string }>())!;
    expect(row.outside_job).toBe("info_inbox");
    const shown = JSON.parse(row.payload_json) as { from: string; to: string; text: string };
    expect(shown).toMatchObject({ from: front, to: "ada@acme.test" });
    expect(shown.text, "who is writing is said in the email").toContain("I am Wyatt, an AI member of the West Peek team.");
    await decideApproval(env, { type: "HUMAN", firmUserId: scooter.firmUserId, roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] }, row.approval_id, "approved");
    expect(await t.db.prepare("SELECT failure FROM chief_correspondence WHERE id = ?1").bind(row.id).first<string>("failure")).toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.threadId).toBe("thread-msg-acme-2");
    expect(sent[0]!.raw).toContain(front);
    expect(sent[0]!.raw).toContain("In-Reply-To: <msg-acme-2@fixture.test>");
    expect(await t.db.prepare("SELECT state FROM chief_correspondence WHERE id = ?1").bind(row.id).first<string>("state")).toBe("SENT");
  });

  it("an employee cannot sign as Scooter, and is told before any card is made", async () => {
    const card = await cardOf("wc_info_signed");
    expect(await chiefCorrespondence(env, "aie_wyatt", "wc_info_signed", { op: "prepare", to: "di@acme.test", subject: "Hi", text: "Hello Di.\n\nBest,\nScooter" }))
      .toMatchObject({ ok: false, code: "SCOOTER_HOLD", why: expect.stringContaining("Sign it as Wyatt") });
    expect(await t.db.prepare("SELECT COUNT(*) AS n FROM chief_correspondence WHERE work_card_id = 'wc_info_signed'").first<number>("n")).toBe(0);
    // Writing it from his own step, the card says why, so the next step can sign it properly.
    await asWyatt(card, '{"action":"email","to":"di@acme.test","subject":"Hi","text":"Hello Di.\\n\\nBest,\\nScooter"}');
    expect(JSON.stringify(await t.db.prepare("SELECT * FROM work_card WHERE id = 'wc_info_signed'").first())).toContain("Sign it as Wyatt");
  });

  it("an employee writes only for a card that is theirs, and Stop on her list stops it after the yes too", async () => {
    await cardOf("wc_info_other", "aie_wren");
    expect(await chiefCorrespondence(env, "aie_wyatt", "wc_info_other", { op: "prepare", to: "x@acme.test", subject: "Hi", text: "Hello" })).toMatchObject({ ok: false, code: "PARTNER_TASK_REQUIRED" });
    const card = await cardOf("wc_info_stop");
    await asWyatt(card, '{"action":"email","to":"bo@acme.test","subject":"Hello","text":"Hello Bo."}');
    await t.db.prepare("UPDATE outside_email_allow SET allowed = 0 WHERE item_id = 'info_inbox'").run();
    const approval = (await t.db.prepare("SELECT approval_id FROM chief_correspondence WHERE work_card_id = 'wc_info_stop'").first<string>("approval_id"))!;
    await decideApproval(env, { type: "HUMAN", firmUserId: owner.firmUserId, roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] }, approval, "approved");
    expect(sent).toHaveLength(0);
    await t.db.prepare("UPDATE outside_email_allow SET allowed = 1 WHERE item_id = 'info_inbox'").run();
  });

  it("a first email says how to stop and where we are, and a person who says stop is never written to again, approved or not", async () => {
    const card = await cardOf("wc_info_optout");
    await asWyatt(card, '{"action":"email","to":"cy@acme.test","subject":"Hello","text":"Hello Cy."}');
    const row = (await t.db.prepare("SELECT c.approval_id, a.payload_json FROM chief_correspondence c JOIN approval_card a ON a.id = c.approval_id WHERE c.work_card_id = 'wc_info_optout'").first<{ approval_id: string; payload_json: string }>())!;
    const text = (JSON.parse(row.payload_json) as { text: string }).text;
    expect(text).toContain(STOP_LINE);
    expect(text.endsWith(`${BRAND_MAILING_ADDRESS}\n\nI am Wyatt, an AI member of the West Peek team.`)).toBe(true);

    kv.set("info_inbox:cursor_ms", String(NOW.getTime()));
    mailbox = [{ id: "msg-stop-1", at: NOW.getTime() + 1000, from: "Cy <Cy@Acme.test>", subject: "Re: Hello", body: "Stop.\r\n\r\nCy" },
      { id: "msg-keep-1", at: NOW.getTime() + 2000, from: "Di <di@acme.test>", subject: "Re: Hello", body: `Happy to talk.\r\n\r\nOn Mon, Dec 14, 2026 at 9:00 AM Wyatt <x@y.test> wrote:\r\n> ${STOP_LINE}` }];
    await sweepInfoInbox(env, new Date(NOW.getTime() + 5 * 60_000));
    expect((await t.db.prepare("SELECT address FROM outside_email_stop").all<{ address: string }>()).results).toEqual([{ address: "cy@acme.test" }]);

    await decideApproval(env, { type: "HUMAN", firmUserId: owner.firmUserId, roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] }, row.approval_id, "approved");
    expect(sent, "a draft approved after the stop does not go").toHaveLength(0);
    expect(await t.db.prepare("SELECT failure FROM chief_correspondence WHERE work_card_id = 'wc_info_optout'").first<string>("failure")).toBe("RECIPIENT_ASKED_TO_STOP");
    await cardOf("wc_info_optout2");
    expect(await chiefCorrespondence(env, "aie_wyatt", "wc_info_optout2", { op: "prepare", to: "CY@acme.test", subject: "Hi", text: "Hello again" })).toMatchObject({ ok: false, code: "RECIPIENT_ASKED_TO_STOP" });
  });

  describe("who reads a stop", () => {
    const stopped = async (address: string) => Boolean(await t.db.prepare("SELECT 1 FROM outside_email_stop WHERE address = ?1").bind(address).first());
    const say = (address: string, text: string) => recordStop(env, { from: address, text, messageId: `m-${address}` });
    const read = async (verdict: boolean | null, address: string, text: string) => {
      setOutsideStopReader(async () => verdict);
      try { return [await say(address, text), await stopped(address)]; } finally { setOutsideStopReader(null); }
    };

    it("a model reads the meaning, in words no pattern knows, and overrules a pattern that only looks like one", async () => {
      expect(await read(true, "a@read.test", "No more of these, thanks. Not for me ever.")).toEqual([true, true]);
      expect(await read(false, "b@read.test", "Happy to talk. Our team will stop sending PDFs and share a link.")).toEqual([false, false]);
    });

    it("a plain stop is honoured whatever a model would say", async () => {
      expect(await read(false, "c@read.test", "Stop.\n\nCy")).toEqual([true, true]);
      expect(await read(false, "d@read.test", "unsubscribe")).toEqual([true, true]);
    });

    it("the words decide only when no model answers, and that is on the record", async () => {
      expect(await read(null, "e@read.test", "Please remove me from your list")).toEqual([true, true]);
      expect(await t.db.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'outside_stop.read_by_words' AND object_id = 'm-e@read.test'").first<{ n: number }>()).toEqual({ n: 1 });
    });
  });

  it("knows a request to stop from ordinary words", () => {
    for (const yes of ["stop", "Please stop.", "STOP\n\nCy", "Please remove me from your list", "unsubscribe"]) expect(asksUsToStop(yes), yes).toBe(true);
    for (const no of ["Stop by any time next week", "We can stop at the deck and go from there", `Sounds good\n\n> ${STOP_LINE}`]) expect(asksUsToStop(no), no).toBe(false);
  });
});
