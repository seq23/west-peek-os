import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { givesTo } from "./helpers/siteReader";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { handleDeveloperEmail } from "../src/worker/services/developerDirection";
import { openAssignmentCard } from "../src/worker/services/dealIntake";
import { EMAILED_TASK_LIMITS } from "../src/shared/intake/partnerAuthority";
// @ts-expect-error — a plain .mjs script, imported for its one pure function
import { tellPartnerRequest } from "../scripts/ops/tell-partner.mjs";
// @ts-expect-error — a plain .mjs script, imported for its one pure function
import { developerEmailBody } from "../scripts/ops/developer-email.mjs";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OUTBOUND_ATTACHMENTS_MAX_BYTES } from "../src/worker/effects/emailTransport";

/**
 * THE DEVELOPER'S EMAIL ON ANY JOB, AND "<EMPLOYEE>, TELL <PARTNER>: …" FROM THE MAC (20 Nov 2026, her words: "developer
 * email action — should be for ALL JOBS!" and "i should be able to tell u to tell wesley to message a partner").
 */

let t: TestDb;
let env: Env;
const sent: Array<{ to: string[]; subject: string; text: string; cc: string[]; headers: Record<string, string>; attachments: Array<{ filename: string; content: string; content_type?: string }> }> = [];
let resendDown = false;
const SCOOTER = "scooter@westpeek.ventures";
const SEQUOIA = "sequoia@westpeek.ventures";
const MAC = { id: "fu_subscription_claimer", email: "subscription-claimer@joinwestpeek.com", fullName: "Mac", status: "ACTIVE", roles: [] as string[], authorityScopes: [] };

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      if (resendDown) return new Response(JSON.stringify({ message: "upstream down" }), { status: 500 });
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string; cc?: string[]; headers?: Record<string, string>; attachments?: Array<{ filename: string; content: string; content_type?: string }> };
      sent.push({ to: body.to, subject: body.subject, text: body.text, cc: body.cc ?? [], headers: body.headers ?? {}, attachments: body.attachments ?? [] });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wesley', 'aie_walker')").run();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

async function sessionCard(id: string, cols: { requested_by_email?: string | null; result_recipient?: string | null }) {
  await env.WP_OS_DB.prepare(
    "INSERT INTO work_card (id, title, state, kind, owner_type, owner_id, created_by, requested_by_email, result_recipient, firm_scope) VALUES (?1, 'LP diligence pack', 'IN_PROGRESS', 'PARTNER_SESSION', 'AI', 'aie_wesley', 'fu_subscription_claimer', ?2, ?3, 'west-peek')",
  ).bind(id, cols.requested_by_email ?? null, cols.result_recipient ?? null).run();
}
const mail = (id: string, subject: string, text: string) =>
  handleDeveloperEmail({ request: new Request(`https://os.joinwestpeek.com/api/work-cards/${id}/developer-email`, { method: "POST", body: JSON.stringify({ subject, text }) }), env, identity: MAC, params: { id } } as never);

describe("the developer's email works on every job, partners only, once", () => {
  it("a PARTNER_SESSION card sends the exact words, as its own employee, to the partner the card names", async () => {
    await sessionCard("wc_dev_session", { result_recipient: SCOOTER });
    const from = sent.length;
    const res = await mail("wc_dev_session", "The diligence pack is ready", "Scooter,\n\nBoth links are on the card.\n\nWesley");
    expect(res.status).toBe(200);
    const mine = sent.slice(from);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.to).toEqual([SCOOTER]);
    expect(mine[0]!.cc).toEqual([]);
    expect(mine[0]!.text).toBe("Scooter,\n\nBoth links are on the card.\n\nWesley");
  });

  it("an address that is not a partner is refused before anything is sent", async () => {
    await sessionCard("wc_dev_outsider", { requested_by_email: "lp@example.org" });
    const from = sent.length;
    const res = await mail("wc_dev_outsider", "Hello", "Words");
    expect(res.status).toBe(409);
    expect(((await res.json()) as { detail: string }).detail).toContain("not one of the two partner addresses");
    expect(sent.length).toBe(from);
  });

  it("the same words twice on one job are refused; a card naming nobody is refused with the reason", async () => {
    await sessionCard("wc_dev_twice", { requested_by_email: SEQUOIA });
    expect((await mail("wc_dev_twice", "Same", "Same words")).status).toBe(200);
    const from = sent.length;
    expect((await mail("wc_dev_twice", "Same", "Same words")).status).toBe(409);
    expect(sent.length).toBe(from);
    await sessionCard("wc_dev_nobody", {});
    expect((await mail("wc_dev_nobody", "Hi", "Words")).status).toBe(409);
  });

  it("his asks are marked (ruling 14 Dec 2026): a to-do or not-live section puts ACTION REQUIRED on the subject; the flag alone is refused", async () => {
    await sessionCard("wc_dev_action", { result_recipient: SCOOTER });
    const from = sent.length;
    const words = "Scooter,\n\nThe tag page is live.\n\nA) Not live until you reply:\nThe voter prize: what is it and when is the draw?\n\nB) Your to-do:\nTurn on Google signals in Analytics.";
    expect((await mail("wc_dev_action", "Top Barz: your changes", words)).status).toBe(200);
    expect(sent.slice(from).map((m) => m.subject)).toEqual(["ACTION REQUIRED: Top Barz: your changes"]);
    const before = sent.length;
    const res = await mail("wc_dev_action", "ACTION REQUIRED: Top Barz", "Everything is live.");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("action_unmarked");
    expect(sent.length).toBe(before);
  });
});

/*
 * A REPLY ON HIS THREAD, COPYING WHO ASKED, WITH FILES (9 Dec 2026, the real case inm_46c82a57: a reply to Scooter on the
 * email he sent, Sequoia copied, the screenshots attached). Every address must already be on the card's thread; every
 * refusal is a named stop with nothing sent.
 */
const PNG = Buffer.from("\x89PNG fake screenshot bytes").toString("base64");
let inm = 0;
async function threadCard(id: string, cols: { requested_by_email?: string | null; from?: string | null; preview_first?: number | null; messageId?: string } = {}) {
  await env.WP_OS_DB.prepare(
    "INSERT INTO work_card (id, title, state, kind, owner_type, owner_id, created_by, requested_by_email, preview_first, firm_scope) VALUES (?1, 'Top barz edits', 'IN_PROGRESS', 'PARTNER_SESSION', 'AI', 'aie_wesley', 'fu_subscription_claimer', ?2, ?3, 'west-peek')",
  ).bind(id, cols.requested_by_email ?? SEQUOIA, cols.preview_first ?? null).run();
  const msg = `inm_${(++inm).toString(16).padStart(8, "0")}-aaaa-4bbb-8ccc-${id.slice(-12).padStart(12, "0").replace(/[^0-9a-f]/g, "0")}`;
  if (cols.from !== null) {
    await env.WP_OS_DB.prepare("INSERT INTO inbound_message (id, message_id, r2_key, from_address, subject, received_at, work_card_id) VALUES (?1, ?2, ?3, ?4, 'top barz edits', '2026-12-09T10:00:00Z', ?5)")
      .bind(msg, cols.messageId ?? `CAF${inm}@mail.example.com`, `eml/${msg}`, cols.from ?? `Scooter <${SCOOTER}>`, id).run();
  }
  return msg;
}
const reply = (id: string, extra: Record<string, unknown>, words = "Scooter,\n\nThe edits are live; screenshots attached.\n\nPorter") =>
  handleDeveloperEmail({ request: new Request(`https://os.joinwestpeek.com/api/work-cards/${id}/developer-email`, { method: "POST", body: JSON.stringify({ subject: "Edits are live", text: words, ...extra }) }), env, identity: MAC, params: { id } } as never);
async function refused(res: Response, status: number, error: string, before: number) {
  expect(res.status).toBe(status);
  expect(((await res.json()) as { error: string }).error).toBe(error);
  expect(sent.length).toBe(before);
}

describe("a developer email to someone on the thread, copied, in his thread, with files", () => {
  it("to Scooter (who wrote it), cc the requester, under his message, with the files: exactly that is sent", async () => {
    const msg = await threadCard("wc_dev_reply_ok");
    const from = sent.length;
    const res = await reply("wc_dev_reply_ok", { to: "Scooter", cc: ["requester"], thread: msg.slice(0, 12), attachments: [{ filename: "home.png", content: PNG, contentType: "image/png" }] });
    expect(res.status).toBe(200);
    const mine = sent.slice(from);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.to).toEqual([SCOOTER]);
    expect(mine[0]!.cc).toEqual([SEQUOIA]);
    const theirs = `<CAF${inm}@mail.example.com>`;
    expect(mine[0]!.headers["In-Reply-To"]).toBe(theirs);
    expect(mine[0]!.headers.References!.split(" ")).toContain(theirs);
    expect(mine[0]!.attachments).toEqual([{ filename: "home.png", content: PNG, content_type: "image/png" }]);
    expect(mine[0]!.text).toBe("Scooter,\n\nThe edits are live; screenshots attached.\n\nPorter");
  });

  it("with a thread and no subject, it goes under \"Re: <his subject>\"; without a thread a subject is still required", async () => {
    const msg = await threadCard("wc_dev_reply_subject");
    const from = sent.length;
    const res = await reply("wc_dev_reply_subject", { subject: undefined, thread: msg });
    expect(res.status).toBe(200);
    expect(sent.slice(from).map((m) => m.subject)).toEqual(["Re: top barz edits"]);
    await refused(await reply("wc_dev_reply_subject", { subject: undefined }, "Other words entirely.\n\nPorter"), 400, "invalid_input", from + 1);
  });

  it("a partner not yet on the card's thread can be the To (her ruling 9 Dec 2026: when she asks, just send)", async () => {
    await threadCard("wc_dev_reply_off", { from: null });
    const from = sent.length;
    const res = await reply("wc_dev_reply_off", { to: "Scooter", cc: ["requester"] });
    expect(res.status).toBe(200);
    expect(sent.length).toBe(from + 1);
  });

  it("an address that is not a partner is refused as To or Cc, even when it wrote on the thread", async () => {
    await threadCard("wc_dev_reply_stranger", { from: "Vendor <vendor@example.org>" });
    const from = sent.length;
    await refused(await reply("wc_dev_reply_stranger", { to: "vendor@example.org" }), 409, "not_a_partner", from);
    await refused(await reply("wc_dev_reply_stranger", { cc: ["vendor@example.org"] }), 409, "not_a_partner", from);
  });

  it("a thread from another card, or one with no usable Message-ID, is refused", async () => {
    const other = await threadCard("wc_dev_reply_other");
    await threadCard("wc_dev_reply_mine");
    const from = sent.length;
    await refused(await reply("wc_dev_reply_mine", { thread: other }), 409, "thread_not_on_card", from);
    const blind = await threadCard("wc_dev_reply_blind", { messageId: "no-message-id:x" });
    await refused(await reply("wc_dev_reply_blind", { thread: blind }), 409, "thread_cannot_be_answered", from);
  });

  it("files over the 10 MB total are refused by their real size; a lying or path-like file is refused", async () => {
    await threadCard("wc_dev_reply_big");
    const from = sent.length;
    const half = Buffer.alloc(OUTBOUND_ATTACHMENTS_MAX_BYTES / 2 + 1, 7).toString("base64");
    await refused(await reply("wc_dev_reply_big", { attachments: [{ filename: "a.png", content: half, bytes: 10 }, { filename: "b.png", content: half, bytes: 10 }] }), 413, "attachments_too_large", from);
    await refused(await reply("wc_dev_reply_big", { attachments: [{ filename: "a.png", content: "not base64!" }] }), 400, "attachments_invalid", from);
    await refused(await reply("wc_dev_reply_big", { attachments: [{ filename: "a.png", content: "ab$=" }] }), 400, "attachments_invalid", from);
    await refused(await reply("wc_dev_reply_big", { attachments: [{ filename: "a.png", content: "" }] }), 400, "attachments_invalid", from);
    await refused(await reply("wc_dev_reply_big", { attachments: Array.from({ length: 21 }, (_, i) => ({ filename: `${i}.png`, content: PNG })) }), 400, "attachments_invalid", from);
    await refused(await reply("wc_dev_reply_big", { attachments: [{ filename: "../etc/passwd", content: PNG }] }), 400, "attachments_invalid", from);
    // Exactly at the cap still goes.
    const exact = Buffer.alloc(OUTBOUND_ATTACHMENTS_MAX_BYTES, 7).toString("base64");
    expect((await reply("wc_dev_reply_big", { attachments: [{ filename: "a.png", content: exact }] })).status).toBe(200);
  });

  it("a card that holds its email for a preview refuses files and the in-thread reply rather than dropping them", async () => {
    const msg = await threadCard("wc_dev_reply_held", { preview_first: 1 });
    const from = sent.length;
    await refused(await reply("wc_dev_reply_held", { attachments: [{ filename: "a.png", content: PNG }] }), 409, "preview_would_drop", from);
    await refused(await reply("wc_dev_reply_held", { thread: msg }), 409, "preview_would_drop", from);
  });

  it("when the mail service is down nothing is called sent, and the same words go once it is back", async () => {
    await threadCard("wc_dev_reply_outage");
    const from = sent.length;
    resendDown = true;
    try {
      const res = await reply("wc_dev_reply_outage", { to: "Scooter" });
      expect(res.status).toBe(502);
      expect(((await res.json()) as { ok: boolean }).ok).toBe(false);
    } finally {
      resendDown = false;
    }
    expect(sent.length).toBe(from);
    expect((await reply("wc_dev_reply_outage", { to: "Scooter" })).status).toBe(200);
    expect(sent.length).toBe(from + 1);
  });

  it("developer-email.mjs sends every file in the folder (not dot files) with the flags it was given", () => {
    const dir = mkdtempSync(join(tmpdir(), "devmail-"));
    writeFileSync(join(dir, "b.png"), "bbb");
    writeFileSync(join(dir, "a.pdf"), "aaa");
    writeFileSync(join(dir, ".DS_Store"), "x");
    const body = developerEmailBody("Subject: Re: top barz edits\n\nScooter,\n\nDone.\n\nPorter\n", { to: "Scooter", cc: ["requester"], thread: "inm_46c82a57", attach: [dir] });
    expect(body).toMatchObject({ subject: "Re: top barz edits", to: "Scooter", cc: ["requester"], thread: "inm_46c82a57" });
    expect(body.attachments.map((a: { filename: string; contentType: string }) => [a.filename, a.contentType])).toEqual([["a.pdf", "application/pdf"], ["b.png", "image/png"]]);
    expect(Buffer.from(body.attachments[1].content, "base64").toString()).toBe("bbb");
    // With --thread a file with no Subject: line is all body; an empty folder is a stop, never a send without the files.
    expect(developerEmailBody("Scooter,\n\nDone.\n\nPorter\n", { thread: "inm_46c82a57" })).toEqual({ text: "Scooter,\n\nDone.\n\nPorter", thread: "inm_46c82a57" });
    const empty = mkdtempSync(join(tmpdir(), "devmail-empty-"));
    writeFileSync(join(empty, ".DS_Store"), "x");
    expect(() => developerEmailBody("Subject: Hi\n\nBody", { attach: [empty] })).toThrow(/no files/);
  });
});

describe("tell-partner.mjs opens the same PARTNER_MESSAGE the email door makes", () => {
  it("same kind, employee, partner, instruction and title; asked for by the partner the Mac acts for", async () => {
    const SENTENCE = "Wesley, tell Scooter: the questions sheet and the DDQ are ready for Monday.";
    const viaEmail = await openAssignmentCard(env, { subject: "note", partnerAddress: SEQUOIA, chiefOfStaff: "Walker", raw: SENTENCE, limits: EMAILED_TASK_LIMITS, emlKey: null, readWords: givesTo("Wesley") });
    const res = await handleRequest(
      new Request("https://test.local/api/work-cards", { method: "POST", headers: { "x-wpos-dev-user": MAC.email, "content-type": "application/json" }, body: JSON.stringify(tellPartnerRequest(SENTENCE)) }),
      env,
    );
    expect(res.status).toBe(201);
    const viaMac = ((await res.json()) as { id: string }).id;
    const row = (id: string) =>
      env.WP_OS_DB.prepare("SELECT kind, owner_type, owner_id, result_recipient, prompt, title, requested_by_email FROM work_card WHERE id = ?1").bind(id).first<Record<string, string>>();
    const email = await env.WP_OS_DB.prepare("SELECT id FROM work_card WHERE kind = 'PARTNER_MESSAGE' AND result_recipient = ?1 AND id != ?2 ORDER BY created_at DESC").bind(SCOOTER, viaMac).first<{ id: string }>();
    expect(email?.id ?? viaEmail).toBeTruthy();
    expect(await row(viaMac)).toEqual(await row(email!.id));
    expect((await row(viaMac))!.requested_by_email).toBe(SEQUOIA);
  });

  it("\"tell both\" from the Mac, on another job's thread: the one card copies the other partner", async () => {
    const res = await handleRequest(
      new Request("https://test.local/api/work-cards", { method: "POST", headers: { "x-wpos-dev-user": MAC.email, "content-type": "application/json" }, body: JSON.stringify(tellPartnerRequest("Wesley, tell both: the questions sheet is ready.")) }),
      env,
    );
    expect(res.status).toBe(201);
    const id = ((await res.json()) as { id: string }).id;
    const row = await env.WP_OS_DB.prepare("SELECT kind, result_recipient, cc_emails, title FROM work_card WHERE id = ?1").bind(id).first<Record<string, string>>();
    expect(row!.kind).toBe("PARTNER_MESSAGE");
    expect(row!.result_recipient).toBe(SEQUOIA);
    expect(JSON.parse(String(row!.cc_emails))).toEqual([SCOOTER]);
    expect(row!.title).toMatch(/^Tell Sequoia and Scooter: /);
  });
});
