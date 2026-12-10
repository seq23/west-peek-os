import { firstRead } from "./helpers/aiShapes";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { dryReadMessage, handleInboundEmail } from "../src/worker/effects/inboundEmail";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";
import { INTAKE_MAILBOX } from "../src/shared/intake/emailTriggers";
import { sweepOnce } from "../src/worker/services/workSweep";
import type { SeatRead } from "../src/worker/services/partnerUnderstood";
import type { Env } from "../src/worker/env";

/*
 * THE TOP BARZ EMAIL, REPLAYED (inm_46c82a57, 9 Dec 2026). "topbarz edits from scooter", sent by Sequoia to os@ and
 * signed with a westpeek.ventures link, was acted on before any model read it: the door filed a Porter job under the
 * signature's site and the word lists settled the rest. Her rulings: the site comes from the read of the whole email
 * (9 Dec), and nothing is acted on before the read (10 Dec). The email's words and signature as written; the stub
 * reader stands in for Claude's first read.
 */

let t: TestDb;
let env: Env;
const sent: Array<{ to: string; subject: string; text: string }> = [];
const SEQUOIA = "sequoia@westpeek.ventures";
const SUBJECT = "topbarz edits from scooter";
const SIGNATURE = "\r\n\r\nSequoia Taylor\r\nGeneral Partner\r\nWest Peek Ventures <https://westpeek.ventures>\r\nDisclosures <https://westpeek.ventures/disclosures>";
const WORDS = "google flow logo change\r\n\r\nget in line button needs to be a square not an oval to be consistent\r\n\r\nwhen switching people in and out of booth ------ timing mismatch\r\n\r\nscooter will email a google doc for official rules they need to be updated";
const AUTH = `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=westpeek-ventures.20251104.gappssmtp.com header.s=20251104; dmarc=none header.from=westpeek.ventures policy.dmarc=none; spf=pass (${TRUSTED_AUTHSERV_ID}: domain of ${SEQUOIA} designates 2607:f8b0:4864:20::f2e as permitted sender) smtp.mailfrom=${SEQUOIA}; arc=none`;
const RAW = [
  `From: "Sequoia Taylor" <${SEQUOIA}>`,
  `To: ${INTAKE_MAILBOX}`,
  `Subject: ${SUBJECT}`,
  `Message-ID: <topbarz-replay@mail.test>`,
  `Authentication-Results: ${AUTH}`,
  "Content-Type: text/plain; charset=utf-8",
  "",
  WORDS + SIGNATURE,
  "",
].join("\r\n");

function deliver(raw: string): Promise<void> {
  const bytes = new TextEncoder().encode(raw);
  const headers = new Headers({ from: `"Sequoia Taylor" <${SEQUOIA}>`, subject: SUBJECT, "authentication-results": AUTH, "message-id": "<topbarz-replay@mail.test>" });
  return handleInboundEmail({ from: SEQUOIA, to: INTAKE_MAILBOX, headers, raw: new Blob([bytes]).stream(), rawSize: bytes.byteLength }, env);
}

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_DOCUMENTS: t.docs, WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_porter', 'aie_walker', 'aie_wren')").run();
  await env.WP_OS_DB.prepare(
    `INSERT INTO web_property_registry (id, host, repo, github_repo, site, words_json, aliases_json, pages_host, seeded, requested_by, firm_scope, position)
     VALUES ('wpr_topbarz', 'voting.topbarz.xyz', 'topbarz-voting', 'seq23/topbarz-voting', '.', '["top barz","topbarz","the voting site"]', '[]', NULL, 0, 'scooter@westpeek.ventures', 'west-peek', 100)`,
  ).run();
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string };
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

describe("inm_46c82a57 replayed: nothing is acted on before the read, and the read picks the site", () => {
  it("through the real door with no model free: no Porter job on the signature's site, no Got it, the card not started", async () => {
    await deliver(RAW);
    // The test firm has no seat and no provider: every reader is out, as when Claude is used up.
    await sweepOnce(env, new Date(), { general: async () => ({ finished: false, blocked: false, detail: "", steps: [] }) });
    const cards = (await env.WP_OS_DB.prepare("SELECT id, owner_id, kind, state, next_action FROM work_card WHERE title LIKE ?1 OR title LIKE 'Change %'").bind(`%${SUBJECT}%`).all<{ id: string; owner_id: string; kind: string | null; state: string; next_action: string | null }>()).results;
    expect(cards, "one card: the email on the chief's desk").toHaveLength(1);
    expect(cards[0]!.kind, "no web job opened").toBeNull();
    expect(cards[0]!.state, "not started").toBe("OPEN");
    expect(cards[0]!.next_action ?? "").toMatch(/waiting for a model to read/i);
    const jobs = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM web_property_change").first<{ n: number }>();
    expect(jobs?.n, "no site was chosen for it").toBe(0);
    expect(sent.filter((m) => /got it/i.test(m.subject)), "no Got it before a read").toHaveLength(0);
    const held = await env.WP_OS_DB.prepare("SELECT u.state, u.detail FROM partner_understood u JOIN inbound_message m ON m.id = u.inbound_message_id WHERE m.subject = ?1").bind(SUBJECT).first<{ state: string; detail: string }>();
    expect(held?.state).toBe("CLAIMED");
    expect(held?.detail).toMatch(/^WAITING_FOR_READER/);
  });

  it("the dry read with Claude's first read: Top Barz is the site, never the signature's westpeek.ventures, and the Got it says so", async () => {
    const prompts: string[] = [];
    const claude: SeatRead = async (_e, input) => {
      prompts.push(input.prompt);
      return {
        ok: true, detail: "ok", reader: "CLAUDE",
        text: firstRead({ asks: ["google flow logo change", "get in line button needs to be a square not an oval to be consistent", "when switching people in and out of booth ------ timing mismatch"], next: "Porter plans the Top Barz edits.", decision: { kind: "change", property: "voting.topbarz.xyz", changes: true } }),
      };
    };
    const out = await dryReadMessage(env, RAW, { read: claude });
    expect(out.authenticated_partner).toBe(SEQUOIA);
    expect(prompts[0], "the reader saw the whole email, signature included").toContain("westpeek.ventures");
    expect(out.first_read.reader).toBe("CLAUDE");
    expect(out.first_read.brief.decision?.property).toBe("voting.topbarz.xyz");
    expect(JSON.stringify(out.got_it ?? {}).replace(/"[^"]*(?:get in line|Your words)[^"]*"/g, ""), "the Got it never names the signature's site").not.toMatch(/westpeek\.ventures/);
    expect(out.got_it, "a model read it, so a Got it would go").not.toBeNull();
  });

  it("the dry read with no model free: no Got it would go, and the read says it waits for a reader", async () => {
    const out: SeatRead = async () => ({ ok: false, detail: "seat used up", text: "", out: true });
    const dry = await dryReadMessage(env, RAW, { read: out });
    expect(dry.got_it, "nothing would be sent before a read").toBeNull();
    expect(dry.first_read.brief.decision).toBeNull();
  });
});
