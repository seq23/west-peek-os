/**
 * HER RULING, 26 DEC 2026: mail a partner types themselves, one-to-one, leaves without the outside footer. An AI draft,
 * brand mail, and anything filed by a machine identity keep it. Real routes end to end: file, approve, execute.
 * Nothing leaves this file: both email hosts are stubs.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { APPROVED_SEND_ENV_KEY } from "../src/worker/effects/emailTransport";
import { INFO_INBOX_JOB } from "../src/shared/policy/outsideEmail";
import { PARTNERS } from "../src/shared/registry/partners";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

const [first, second] = PARTNERS;
const WORDS = "Lovely to meet you last week. Does Tuesday at 10 work for a coffee?";
const FOOTER = /^Unsubscribe: https:\/\//m;

type Mail = { to: string; text: string };
let db: TestDb;
let env: Env;
let sent: Mail[] = [];

beforeAll(async () => {
  db = await createTestDb();
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey) as ArrayBuffer).toString("base64");
  const private_key = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`;
  env = makeTestEnv(db.db, { WP_OS_SECRET_HANDOFF_KEY: btoa("x".repeat(32)), WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_fixture", WP_OS_EMAIL_FROM: "os@westpeek.ventures",
    WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: "firm@fixture.test", private_key }) } as Partial<Env>);
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status='ACTIVE' WHERE id = 'aie_wren'").run();
  await env.WP_OS_DB.prepare("UPDATE outside_email_mode SET mode='ONLY_ALLOWED' WHERE id=1").run();
  await env.WP_OS_DB.prepare("UPDATE outside_email_allow SET allowed = 1 WHERE item_id IN ('info_inbox', 'tlc_brand_sales')").run();
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(db); });
beforeEach(() => {
  sent = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.host === "api.resend.com") {
      const m = JSON.parse(String(init?.body)) as { to: string | string[]; text: string };
      sent.push({ to: [m.to].flat().join(","), text: m.text });
      return Response.json({ id: `re-${sent.length}` });
    }
    if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "token" });
    if (url.host === "gmail.googleapis.com" && url.pathname === "/gmail/v1/users/me/messages/send") {
      const raw = Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString("utf8");
      sent.push({ to: /^To: (.*)$/m.exec(raw)?.[1]?.trim() ?? "", text: raw });
      return Response.json({ id: `gm-${sent.length}`, threadId: "thread-1" });
    }
    throw new Error(`unexpected fetch ${url.host}${url.pathname}`);
  });
});

const post = (path: string, as: string, body: unknown, on: Env = env) => handleRequest(new Request(`https://os.test${path}`, {
  method: "POST", headers: { "x-wpos-dev-user": as, "content-type": "application/json" }, body: JSON.stringify(body),
}), on);

/** File through the route a person uses. */
async function typed(as: string, to: string): Promise<string> {
  const made = await post("/api/effects/requests", as, { effect_type: "email.send", destination: to, payload: { subject: "Tuesday", text: WORDS } });
  expect(made.status).toBe(201);
  return ((await made.json()) as { id: string }).id;
}

/** A draft an employee or a job filed, the row the services write. */
async function drafted(id: string, to: string, job: string): Promise<string> {
  await env.WP_OS_DB.prepare(
    "INSERT INTO external_effect_request (id, effect_type, destination, payload_json, requested_by_type, requested_by_id, outside_job) VALUES (?1, 'email.send', ?2, ?3, 'AI', 'aie_wren', ?4)",
  ).bind(id, to, JSON.stringify({ subject: "Tuesday", text: WORDS }), job).run();
  return id;
}

/** Approve and send, both as a partner: the card a person decides, then the execute door. */
async function approveAndSend(effectId: string, to: string): Promise<void> {
  const card = await post("/api/approvals", second!.email, { action_key: "effect.email.send", object_type: "external_effect_request", object_id: effectId, title: "send", submit: true });
  expect(card.status).toBe(201);
  const cardId = ((await card.json()) as { id: string }).id;
  expect((await post(`/api/approvals/${cardId}/decide`, second!.email, { decision: "approved", note: "yes" })).status).toBe(200);
  // Outside mail also needs the mark an approval puts on the send (assertPreviewLane): this address, this approval.
  const marked = { ...env, [APPROVED_SEND_ENV_KEY]: { approvalId: cardId, recipient: to } } as Env;
  const run = await post(`/api/effects/requests/${effectId}/execute`, second!.email, { receipt_id: cardId }, marked);
  expect(run.status, await run.clone().text()).toBe(200);
}

const only = (to: string): string => {
  const mine = sent.filter((m) => m.to.includes(to));
  expect(mine).toHaveLength(1);
  return mine[0]!.text;
};

describe("the outside footer at the send", () => {
  it("leaves a partner's own typed one-to-one email exactly as typed, from either partner", async () => {
    for (const [i, partner] of [first!, second!].entries()) {
      const to = `typed${i}@brand.example`;
      await approveAndSend(await typed(partner.email, to), to);
      expect(only(to)).toBe(WORDS);
    }
  });

  it("puts the footer on an AI-drafted email", async () => {
    const to = "drafted@brand.example";
    await approveAndSend(await drafted("eer_ai_draft", to, INFO_INBOX_JOB), to);
    expect(only(to)).toMatch(FOOTER);
  });

  it("puts the footer on a request a machine identity filed: no partner typed it", async () => {
    const to = "machine@brand.example";
    await approveAndSend(await typed(SUBSCRIPTION_CLAIMER_EMAIL, to), to);
    expect(only(to)).toMatch(FOOTER);
  });
});
