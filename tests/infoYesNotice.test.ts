import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PARTNERS } from "../src/shared/registry/partners";
import { threadHeaders } from "../src/shared/email/thread";
import { readApprovalReply, opensWithApproval } from "../src/shared/work/approvalReply";
import { INTAKE_MAILBOX } from "../src/shared/intake/emailTriggers";
import type { Env } from "../src/worker/env";
import { handleInboundEmail } from "../src/worker/effects/inboundEmail";
import { sweepInfoInbox } from "../src/worker/services/firmMailbox";
import { YES_NOT_COUNTED_LINE, tellPartnerYesNotCounted } from "../src/worker/services/infoYesNotice";
import { startThread, steerFromReply } from "../src/worker/services/emailThread";
import { blockCard } from "../src/worker/services/blocks";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

// The partners' addresses and full names are replaced before anything reads the registry, so no message here carries a
// real one. The registry's lookup keys stay: the code under test finds a partner by them.
vi.mock("../src/shared/registry/partners", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/shared/registry/partners")>();
  const invented = [["Avery Example", "avery@example.com"], ["Blake Example", "blake@example.com"]] as const;
  real.PARTNERS.forEach((p, i) => Object.assign(p, { fullName: invented[i]![0], email: invented[i]![1] }));
  return { ...real, PARTNER_EMAILS: real.PARTNERS.map((p) => p.email) };
});

/**
 * A PARTNER'S YES AT THE INFO MAILBOX (27 Dec 2026). How it breaks, each proven here: it approves; the partner is not
 * told; they are told twice; a stranger or a forged From is written to; ordinary mail draws a notice; os@ changes;
 * a failed notice loses the email. Made-up data only.
 */
const owner = PARTNERS[0]!;
const second = PARTNERS[1]!;
const front = "front-fixture@example.com";
const domain = "example.com";
const google = (from: string) => `mx.google.com; spf=pass smtp.mailfrom=${from}; dkim=pass header.i=@${from.split("@")[1]}; dmarc=pass header.from=${from.split("@")[1]}`;
const cloudflare = (from: string) => google(from).replace("mx.google.com", "mx.cloudflare.net");

let t: TestDb;
let env!: Env;
let sends: Array<{ to: string; subject: string; text: string }>;
let sendFails = false;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, {
    WP_OS_DOCUMENTS: t.docs, WP_OS_INFO_MAILBOX: front, WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: INTAKE_MAILBOX,
    WP_OS_AI_EMAIL_PARTNERS: "enabled", RESEND_API_KEY: "fixture-not-a-key",
  } as Partial<Env>);
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname !== "api.resend.com") return new Response("{}", { status: 404 });
    if (sendFails) return new Response("down", { status: 500 });
    const body = JSON.parse(String(init?.body)) as { to: string | string[]; subject: string; text: string };
    sends.push({ to: [body.to].flat().join(","), subject: body.subject, text: body.text });
    return Response.json({ id: `sent-${sends.length}` });
  });
});
beforeEach(() => { sends = []; sendFails = false; });
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

/** A blocked card that emailed `to`, and the thread token a reply to it carries. */
async function waiting(to: string, reason: "a_question_for_you" | "tried_and_could_not_finish" = "a_question_for_you") {
  const id = `wc_fixture_${++n}`;
  await env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, state, owner_type, owner_id, created_by, requested_by_email, firm_scope) VALUES (?1, 'Fixture question', 'OPEN', 'AI', 'aie_porter', 'fu_x', ?2, 'west-peek')").bind(id, to).run();
  await blockCard(env, { id, title: "Fixture question", firm_scope: "west-peek", owner_id: "aie_porter" }, { reason, trying: "Fixture job", employee: "Porter", detail: "Which colour should it be?" });
  const thread = await startThread(env, { objectType: "work_card", objectId: id, cardKind: null, employee: "Porter", to, subject: `Porter: fixture question ${n}`, firmScope: "west-peek" });
  return { id, token: thread.token, subject: `Re: Porter: fixture question ${n}` };
}

function message(input: { from: string; subject: string; body: string; token?: string; to?: string; verdict?: string | null; extra?: Record<string, string> }) {
  const all: Record<string, string> = {
    From: input.from, To: input.to ?? front, Subject: input.subject, "Message-ID": `<m${++n}@example.com>`,
    ...(input.token ? { References: threadHeaders(input.token).References! } : {}),
    ...(input.verdict === null ? {} : { "Authentication-Results": input.verdict ?? google(input.from) }),
    ...(input.extra ?? {}),
  };
  const raw = `${Object.entries(all).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\nContent-Type: text/plain\r\n\r\n${input.body}`;
  return { headers: new Headers(all), raw };
}
const tell = (m: ReturnType<typeof message>) => tellPartnerYesNotCounted(env, { ...m, own: front });
const door = (m: ReturnType<typeof message>, from: string, to: string, fromFirmMailbox: boolean) => {
  const bytes = new TextEncoder().encode(m.raw);
  return handleInboundEmail({ from, to, headers: m.headers, raw: new Blob([bytes as BlobPart]).stream(), rawSize: bytes.byteLength }, env, fromFirmMailbox ? { fromFirmMailbox: true } : {});
};
const stateOf = (id: string) => env.WP_OS_DB.prepare("SELECT state, block_answer FROM work_card WHERE id = ?1").bind(id).first<{ state: string; block_answer: string | null }>();

describe("a partner's yes at the info mailbox", () => {
  it("is not approved, and they get one plain line; reading it again sends no second one", async () => {
    const card = await waiting(second.email);
    const m = message({ from: second.email, subject: card.subject, body: "Approved", token: card.token });
    await door(m, second.email, front, true);
    expect(await stateOf(card.id)).toEqual({ state: "BLOCKED", block_answer: null });
    expect(await tell(m)).toBe("sent");
    expect(await tell(m)).toBe("nothing");
    expect(sends).toEqual([{ to: second.email, subject: "Porter: your yes was not counted", text: YES_NOT_COUNTED_LINE }]);
    expect(await stateOf(card.id)).toEqual({ state: "BLOCKED", block_answer: null });
  });

  it("two sweeps reading it at once send one", async () => {
    const card = await waiting(owner.email);
    const m = message({ from: owner.email, subject: card.subject, body: "Approved", token: card.token });
    expect((await Promise.all([tell(m), tell(m)])).sort()).toEqual(["nothing", "sent"]);
    expect(sends.map((x) => x.to)).toEqual([owner.email]);
  });

  it("the note itself does not read as an approval and carries no link", () => {
    expect(readApprovalReply(YES_NOT_COUNTED_LINE).kind).toBe("ANSWERS");
    expect(opensWithApproval(YES_NOT_COUNTED_LINE)).toBe(false);
    expect(YES_NOT_COUNTED_LINE).not.toMatch(/https?:|\/api\//);
  });

  it("a reply to the note approves nothing and is left to ordinary routing", async () => {
    const card = await waiting(owner.email);
    expect(await tell(message({ from: owner.email, subject: card.subject, body: "yes", token: card.token }))).toBe("sent");
    const note = await env.WP_OS_DB.prepare("SELECT token FROM email_thread WHERE object_type = 'yes_not_counted_notice' ORDER BY rowid DESC LIMIT 1").first<{ token: string }>();
    const reply = message({ from: owner.email, subject: "Re: Porter: your yes was not counted", body: "approved", token: note!.token, verdict: cloudflare(owner.email) });
    const out = await steerFromReply(env, { fromHeader: owner.email, authenticationResults: reply.headers.get("authentication-results"), subject: "Re: Porter: your yes was not counted", raw: reply.raw, inReplyTo: null, references: reply.headers.get("references"), emlKey: null });
    expect(out).toMatchObject({ steered: false, attempted: false });
    expect(await stateOf(card.id)).toEqual({ state: "BLOCKED", block_answer: null });
  });

  it("writes to nobody who is not an authenticated partner", async () => {
    const card = await waiting(owner.email);
    const base = { subject: card.subject, body: "Approved", token: card.token };
    const cases = [
      message({ ...base, from: `colleague@${domain}` }),
      message({ ...base, from: "stranger@other.example.com" }),
      message({ ...base, from: owner.email, verdict: null }),
      message({ ...base, from: owner.email, verdict: "mx.google.com; spf=pass smtp.mailfrom=x@example.com; dkim=pass header.i=@example.com; dmarc=fail" }),
      message({ ...base, from: owner.email, verdict: cloudflare(owner.email) }),
      message({ ...base, from: owner.email, extra: { "Auto-Submitted": "auto-replied" } }),
    ];
    for (const m of cases) expect(await tell(m)).toBe("nothing");
    expect(sends).toEqual([]);
  });

  it("says nothing about ordinary mail, or a yes that would not have approved anything", async () => {
    const card = await waiting(owner.email);
    const stuck = await waiting(owner.email, "tried_and_could_not_finish");
    const done = await waiting(owner.email);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = ?1").bind(done.id).run();
    const cases = [
      message({ from: owner.email, subject: card.subject, body: "What does this cost?", token: card.token }),
      message({ from: owner.email, subject: card.subject, body: "not yet", token: card.token }),
      message({ from: owner.email, subject: "Lunch on Friday", body: "yes" }),
      message({ from: owner.email, subject: stuck.subject, body: "yes", token: stuck.token }),
      message({ from: owner.email, subject: done.subject, body: "yes", token: done.token }),
      message({ from: owner.email, subject: card.subject, body: "yes", token: card.token, to: `${front}, ${INTAKE_MAILBOX}` }),
    ];
    for (const m of cases) expect(await tell(m)).toBe("nothing");
    expect(sends).toEqual([]);
  });

  it("the same yes at os@ answers the card as before, with no note", async () => {
    const card = await waiting(owner.email);
    const m = message({ from: owner.email, subject: card.subject, body: "Approved", token: card.token, to: INTAKE_MAILBOX, verdict: cloudflare(owner.email) });
    await door(m, owner.email, INTAKE_MAILBOX, false);
    expect(await stateOf(card.id)).toMatchObject({ state: "OPEN", block_answer: "Approved" });
    expect(sends.filter((s) => s.text === YES_NOT_COUNTED_LINE)).toEqual([]);
    expect(await tell(m)).toBe("nothing");
    // Blind copy: no header names os@, but the os@ delivery stored the message.
    const another = await waiting(owner.email);
    const blind = message({ from: owner.email, subject: another.subject, body: "Approved", token: another.token, to: "someone@example.com", verdict: cloudflare(owner.email) });
    await door(blind, owner.email, INTAKE_MAILBOX, false);
    // Put back the wait, so only the stored row can be what stops the note.
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'OPEN' WHERE id = ?1").bind(another.id).run();
    await blockCard(env, { id: another.id, title: "Fixture question", firm_scope: "west-peek", owner_id: "aie_porter" }, { reason: "a_question_for_you", trying: "Fixture job", employee: "Porter", detail: "Which colour should it be?" });
    blind.headers.set("authentication-results", google(owner.email));
    expect(await tell({ headers: blind.headers, raw: blind.raw.replace(cloudflare(owner.email), google(owner.email)) })).toBe("nothing");
  });

  it("a note that cannot go is logged, and the sweep still works the email and moves on", async () => {
    const card = await waiting(owner.email);
    const at = Date.parse("2026-12-14T18:01:00Z");
    const m = message({ from: owner.email, subject: card.subject, body: "Approved", token: card.token });
    const kv = new Map<string, string>([]);
    const pair = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const der = Buffer.from((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer).toString("base64");
    const sweepEnv = { ...env,
      WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: "firm@example.com", private_key: `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----` }),
      WP_OS_KV: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k) } as unknown as KVNamespace,
    } as Env;
    const mail = async (input: string | URL | Request) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "fixture" });
      if (url.pathname.endsWith("/messages")) return Response.json({ messages: [{ id: "g1" }] });
      if (url.searchParams.get("format") === "raw") return Response.json({ raw: Buffer.from(m.raw).toString("base64url") });
      return Response.json({ id: "g1", internalDate: String(at), payload: { headers: [...m.headers].map(([name, value]) => ({ name, value })) } });
    };
    await sweepInfoInbox(sweepEnv, new Date("2026-12-14T18:00:00Z"), mail as typeof fetch);
    kv.set([...kv.keys()][0]!, String(at - 1000));
    sendFails = true;
    expect(await sweepInfoInbox(sweepEnv, new Date("2026-12-14T18:05:00Z"), mail as typeof fetch)).toEqual([{ id: "g1", did: "worked" }]);
    expect([...kv.values()]).toContain(String(at));
    const failed = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'inbound_email.yes_not_counted_not_emailed'").first<number>("n");
    expect(failed).toBe(1);
    expect((await stateOf(card.id))!.state).toBe("BLOCKED");
  });
});
