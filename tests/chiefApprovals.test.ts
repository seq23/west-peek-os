// ONE-TAP APPROVALS (28 Nov 2026, her yes): a chief's send/post/delete/accept terms/account setting/limit change waits
// for the owner's one tap; the link is signed, single use, expiring and bound to the exact action and the chief; a pay
// is never done. Fixture addresses only; the email goes to a stubbed Resend.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { PARTNERS } from "../src/shared/registry/partners";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { actionHash, requestChiefApproval, useChiefApproval } from "../src/worker/services/chiefApprovals";
import { hideApprovalLinks } from "../src/worker/services/chiefTools";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

const owner = PARTNERS.find((partner) => partner.firstName === "Sequoia")!;
const action = { origin: "https://crm.example.com", path: "/inbox", action: "click", target: { role: "button", name: "Send" }, value: null, effect: "send" };
let db: TestDb;
let env: Env;
let sent: { to: string; subject: string; text: string }[];

const ask = (over: Partial<Parameters<typeof requestChiefApproval>[1]> = {}) =>
  requestChiefApproval(env, { chief: "aie_wren", cardId: null, kind: "send", action, what: "Send the fixture reply to the fixture lead", ...over });
const linkIn = (text: string) => text.match(/https:\/\/os\.joinwestpeek\.com\/api\/chief-approve\/(\S+)/)![1]!;
const open = (token: string) => handleRequest(new Request(`https://fixture.example/api/chief-approve/${token}`), env);
const decide = (token: string, choice = "APPROVE") => {
  const form = new FormData();
  form.set("action", choice);
  return handleRequest(new Request(`https://fixture.example/api/chief-approve/${token}/decide`, { method: "POST", body: form }), env);
};
const status = async (id: string) => (await db.db.prepare("SELECT status FROM chief_action_approval WHERE id = ?1").bind(id).first<string>("status"));

beforeAll(async () => { db = await createTestDb(); });
beforeEach(async () => {
  await db.db.prepare("DELETE FROM chief_action_approval").run();
  sent = [];
  env = makeTestEnv(db.db, { WP_OS_SECRET_HANDOFF_KEY: btoa("k".repeat(32)), WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string };
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
});
afterAll(async () => { vi.unstubAllGlobals(); if (db) await disposeTestDb(db); });

it("the owner gets one email with one link; opening it changes nothing; her tap approves once; the exact action goes through once", async () => {
  const asked = await ask();
  expect(asked).toMatchObject({ ok: true });
  expect(sent).toHaveLength(1);
  expect(sent[0]!.to).toBe(owner.email);
  expect(sent[0]!.subject).toContain("ACTION REQUIRED");
  const token = linkIn(sent[0]!.text);
  expect((await ask()).ok).toBe(true);
  expect(sent).toHaveLength(1);
  const page = await open(token);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("Send the fixture reply");
  expect(await status(asked.ok ? asked.approval : "")).toBe("PENDING");
  expect((await useChiefApproval(env, { chief: "aie_wren", kind: "send", action })).ok).toBe(false);
  expect((await decide(token)).status).toBe(200);
  expect((await useChiefApproval(env, { chief: "aie_wren", kind: "send", action })).ok).toBe(true);
  expect(await useChiefApproval(env, { chief: "aie_wren", kind: "send", action })).toEqual({ ok: false, code: "NOT_APPROVED" });
});

it("refused: a replayed link, a changed action, another chief, a forged signature, an expired link", async () => {
  await ask();
  const token = linkIn(sent[0]!.text);
  expect((await decide(token)).status).toBe(200);
  expect((await decide(token)).status).toBe(409);
  expect((await useChiefApproval(env, { chief: "aie_wren", kind: "send", action: { ...action, value: "a different message" } })).ok).toBe(false);
  expect((await useChiefApproval(env, { chief: "aie_walker", kind: "send", action })).ok).toBe(false);
  expect((await useChiefApproval(env, { chief: "aie_wren", kind: "post", action })).ok).toBe(false);

  await ask({ what: "A second fixture send", action: { ...action, path: "/two" } });
  const [id, raw, signature] = linkIn(sent[1]!.text).split(".") as [string, string, string];
  const flipped = signature.slice(0, -2) + (signature.endsWith("AA") ? "BB" : "AA");
  expect((await decide(`${id}.${raw}.${flipped}`)).status).toBe(404);
  expect((await decide(`${id}.${"A".repeat(raw.length)}.${signature}`)).status).toBe(404);
  expect(await status(id)).toBe("PENDING");
  await db.db.prepare("UPDATE chief_action_approval SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?1").bind(id).run();
  // The signature covers the expiry, so moving it back also breaks the link: a stored expiry cannot be extended.
  expect((await open(`${id}.${raw}.${signature}`)).status).toBe(404);
});

it("an expired link (signature intact) is refused and nothing is approved", async () => {
  const asked = await ask({}, );
  const token = linkIn(sent[0]!.text);
  const id = asked.ok ? asked.approval : "";
  const later = new Date(Date.now() + 73 * 3600_000);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(later);
  try {
    expect((await open(token)).status).toBe(409);
    expect((await decide(token)).status).toBe(409);
  } finally { vi.useRealTimers(); }
  expect(await status(id)).toBe("PENDING");
  expect((await useChiefApproval(env, { chief: "aie_wren", kind: "send", action }, later)).ok).toBe(false);
});

it("an approved pay is still refused, and the owner is told agents never pay", async () => {
  const asked = await ask({ kind: "pay", what: "Pay the fixture invoice" });
  expect(sent[0]!.text).toContain("Agents never pay");
  const page = await decide(linkIn(sent[0]!.text));
  expect(await page.text()).toContain("Agents never pay");
  expect(await status(asked.ok ? asked.approval : "")).toBe("REFUSED");
  expect(await useChiefApproval(env, { chief: "aie_wren", kind: "pay", action })).toEqual({ ok: false, code: "NEVER_MONEY" });
  await db.db.prepare("UPDATE chief_action_approval SET status = 'APPROVED'").run();
  expect(await useChiefApproval(env, { chief: "aie_wren", kind: "pay", action })).toEqual({ ok: false, code: "NEVER_MONEY" });
});

it("outage: no signing key, or an email that did not go, is 'couldn't ask' with nothing left to tap", async () => {
  env = makeTestEnv(db.db, {} as Partial<Env>);
  expect(await ask()).toMatchObject({ ok: false, code: "APPROVAL_COULD_NOT_ASK" });
  env = makeTestEnv(db.db, { WP_OS_SECRET_HANDOFF_KEY: btoa("k".repeat(32)) } as Partial<Env>);
  expect(await ask()).toMatchObject({ ok: false, code: "APPROVAL_COULD_NOT_ASK" });
  expect((await db.db.prepare("SELECT status FROM chief_action_approval").all<{ status: string }>()).results.map((r) => r.status)).toEqual(["REFUSED"]);
});

it("Walker's approval is bound to the Scooter email that allowed the turn: another message is a different action", async () => {
  expect(await actionHash("aie_walker", "send", action, "<a@mail>")).not.toBe(await actionHash("aie_walker", "send", action, "<b@mail>"));
  await requestChiefApproval(env, { chief: "aie_walker", cardId: null, kind: "send", action, what: "Walker's fixture send", messageId: "<a@mail>" });
  await decide(linkIn(sent[0]!.text));
  expect((await useChiefApproval(env, { chief: "aie_walker", kind: "send", action, messageId: "<b@mail>" })).ok).toBe(false);
  expect((await useChiefApproval(env, { chief: "aie_walker", kind: "send", action, messageId: "<a@mail>" })).ok).toBe(true);
});

it("a chief never sees an approval link in a mailbox it reads", () => {
  const text = "Approve: https://os.joinwestpeek.com/api/chief-approve/cap_x.ABC.sig and https://os.joinwestpeek.com/api/approve/TOKEN26 here";
  expect(hideApprovalLinks(text)).toBe("Approve: https://os.joinwestpeek.com/api/[approval link hidden] and https://os.joinwestpeek.com/api/[approval link hidden] here");
});
