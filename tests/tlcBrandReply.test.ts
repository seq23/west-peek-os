import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createTestDb, setPlanMoney, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { gmailReadStub } from "./helpers/gmailMailbox";
import type { Env } from "../src/worker/env";
import { contentHashes, recordBrandMail, recordBrandReplyText, runDrip } from "../src/worker/services/learningClub";
import { applyBrandReplyApproval, processBrandReplies, rulesBlock, takeBrandReply, type BrandResearcher, type DraftExtras, type ReplyDrafter } from "../src/worker/services/tlcBrandReply";
import { THREE_THINGS_OFFER, classifyBrandReply, herNoteOf, noReplyNeeded, standingRulesIn, theirNewText, type ReplyDraftInput } from "../src/shared/tlc/brandReply";
import { parseDraftReply } from "../src/shared/tlc/draftReply";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";
import { AUTONOMOUS_SEND_LINE } from "../src/shared/tlc/handsOff";
import { ownUnsubscribeUrl } from "../src/shared/email/unsubscribe";
import { BRAND_MAILING_ADDRESS } from "../src/shared/tlc/brandFooter";
import { STOP_LINE } from "../src/worker/services/outsideStop";
import { seeHeld } from "./helpers/ownerPage";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));
// Her plain fixture answers are read by the stand-in model (production: a model; no model decides nothing).
vi.mock("../src/worker/services/inboundRead", async (orig) => (await import("./helpers/standInModel")).withStandIn(await orig()));
// The send guard runs for real; one test steps past it to prove the executor's own owner check holds by itself.
const sendGuard = vi.hoisted(() => ({ passes: false }));
vi.mock("../src/worker/services/tlcSendGuard", async (orig) => {
  const real = await orig<typeof import("../src/worker/services/tlcSendGuard")>();
  return { ...real, brandMailRefusal: async (...a: Parameters<typeof real.brandMailRefusal>) => (sendGuard.passes ? null : real.brandMailRefusal(...a)) };
});

/**
 * WYNN ANSWERS A BRAND'S REPLY, SEQUOIA APPROVES IT (owner, 26 Oct 2026). Fake brands and addresses only.
 */
let t: TestDb;
let env: Env;
const sends: Array<{ to: string; from: string; subject: string; text: string; inReplyTo: string; replyTo: string; files?: string[]; cc?: string; listUnsubscribe?: string; listUnsubscribePost?: string }> = [];
/** An approval email's subject without the mark that says a yes sends an email outside. */
const titleOf = (s: { subject: string }) => s.subject.replace("[ACTION: WILL SEND EXTERNAL EMAIL] ", "");
seeHeld((n) => sends.push({ to: n.to, from: "", subject: n.subject, text: n.text, inReplyTo: "", replyTo: "" }));
const SERVICE_ACCOUNT = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const APPROVER = "owner.personal@example.test";
const auth = (address: string) => `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=${address.split("@")[1]} header.s=s1; spf=pass smtp.mailfrom=${address}; dmarc=pass header.from=${address.split("@")[1]}`;
const MORNING = new Date("2026-11-10T15:00:00.000Z"); // 09:00 in Chicago
const AFTERNOON = new Date("2026-11-10T22:30:00.000Z"); // 16:30 in Chicago
/** Every input the drafter was given, newest last: what Wynn was told. */
const seen: Array<ReplyDraftInput & DraftExtras> = [];
const drafter: ReplyDrafter = async (_e, _a, i) => {
  seen.push(i);
  // Like the real model: a redraft returns one change line per partner's note (her rule, 7 Nov 2026).
  return { ok: true, body: `Hi,\n\n${i.note ? `Shorter, per "${i.note.split("\n")[0]}".` : `Thanks for asking about ${i.topic}.`} ${THREE_THINGS_OFFER}`, detail: "ok", changes: (i.notes ?? []).map((n) => ({ who: n.who, note: n.note.slice(0, 60), done: "done as asked" })) };
};
const deps = { drafter, mailbox: null };

const QUOTED = "\n\nOn Sun, Oct 25, 2026 at 5:14 PM Sequoia Taylor <sequoia@westpeek.ventures>\nwrote:\n\n> Hi,\n> Would you be open to exploring a partnership?\n";

async function deal(id: string, brand: string, email: string): Promise<void> {
  await env.WP_OS_DB.prepare(
    "INSERT INTO tlc_deal (id, event_id, brand, contact_email, contact_source_url, why_fit, stage, drip_step, first_sent_at, last_sent_at, next_send_at, firm_scope) VALUES (?1, 'tlc_2027-03', ?2, ?3, 'https://example.test', 'they make agents remember', 'PITCHED', 1, '2026-11-09T15:00:00.000Z', '2026-11-09T15:00:00.000Z', '2026-11-12T15:00:00.000Z', 'west-peek')",
  ).bind(id, brand, email).run();
}
const arrive = async (from: string, subject: string, text: string, mid: string, at: Date) => {
  await recordBrandMail(env, { from, subject, now: at });
  return recordBrandReplyText(env, { from, subject, text, messageId: `<${mid}>`, now: at });
};
/** Scooter's address, from his own firm_user row (never typed in a test). */
const scooter = async () => (await env.WP_OS_DB.prepare("SELECT email FROM firm_user WHERE id = 'fu_scooter_taylor'").first<{ email: string }>())!.email;
/**
 * SCOOTER'S "approved" (owner, 6 Nov 2026): on the brand-reply approval email nothing sends until both partners have
 * each approved (tests/tlcBrandReplyBothApprove.test.ts proves each half). Where a test below is about what happens
 * once a reply IS approved, he approves first and his alone sends nothing.
 */
const scooterApproves = async (ref: string, at = AFTERNOON, extra: Record<string, unknown> = {}) => {
  const from = await scooter();
  const out = await applyBrandReplyApproval(env, { fromHeader: `Scooter <${from}>`, authenticationResults: auth(from), subject: `Re: Wynn: brand replies · ${ref}`, body: `approved\n\nRef ${ref}` }, { now: at, drafter, ...extra });
  // TWO ROUNDS (owner, 6 Nov 2026): a round-1 email is hers alone, so his reply to it is refused and changes nothing;
  // on a round-2 email his "approved" is recorded and alone sends nothing.
  const notice = await env.WP_OS_DB.prepare("SELECT approvers_json FROM tlc_brand_reply_notice WHERE ref = ?1").bind(ref).first<{ approvers_json: string | null }>();
  const onIt = JSON.parse(notice?.approvers_json ?? "[]").length > 1;
  expect(out.handled).toBe(onIt);
  expect(out.detail).not.toMatch(/sent from /);
  return out;
};
const herReply = (body: string, ref: string, from = APPROVER, a = auth(from)) =>
  applyBrandReplyApproval(env, { fromHeader: `Her <${from}>`, authenticationResults: a, subject: `Re: Wynn: brand replies · ${ref}`, body }, { now: AFTERNOON, drafter });

const mailbox = gmailReadStub();

beforeAll(async () => {
  t = await createTestDb();
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled" } as Partial<Env>), RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT } as Env;
  await setPlanMoney(env);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; from: string; subject: string; text: string; reply_to?: string | string[]; attachments?: Array<{ filename: string }> };
      sends.push({ to: Array.isArray(b.to) ? b.to.join(",") : b.to, from: b.from, subject: b.subject, text: b.text, inReplyTo: "", replyTo: String(b.reply_to ?? ""), files: (b.attachments ?? []).map((a) => a.filename) });
      return new Response(JSON.stringify({ id: `re_${sends.length}` }), { status: 200 });
    }
    if (String(url) === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
    // Her mailbox, for reads: a brand answer goes only once its conversation is found there (tlcBrandThread.ts).
    const read = mailbox(String(url));
    if (read) return read;
    if (String(url) === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") {
      const raw = Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString();
      const [head, ...body] = raw.split("\r\n\r\n");
      const h = (name: string) => new RegExp(`^${name}: (.*)$`, "m").exec(head!)?.[1] ?? "";
      sends.push({ to: h("To"), from: h("From"), subject: h("Subject"), text: body.join("\r\n\r\n"), inReplyTo: h("In-Reply-To"), replyTo: h("Reply-To"), cc: h("Cc"), listUnsubscribe: h("List-Unsubscribe"), listUnsubscribePost: h("List-Unsubscribe-Post") });
      return new Response(JSON.stringify({ id: `gm_${sends.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${String(url)}`);
  });
  await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES ('fu_sequoia_taylor', 'sequoia@westpeek.ventures', 'Sequoia Taylor', 'ACTIVE')").run();
  await env.WP_OS_DB.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES ('tlc_2027-03', '2027-03', '2027-03-18', 'EVENING', 'Build Your Own AI Agent', 'A hands-on evening.', 'TOPIC_READY', '[]', ?1)").bind("c".repeat(32)).run();
  const h = await contentHashes(env);
  await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value) VALUES ('pitch_approved_hash', ?1), ('playbook_approved_hash', ?2), ('brand_send', 'on'), ('brand_reply_approver_email', ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(h.pitch, h.playbook, APPROVER).run();
  await env.WP_OS_DB.prepare("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')").run();
  await deal("tld_away", "Away Co", "pat@away.example");
  await deal("tld_vec", "Vector Co (vector.example)", "sam@vector.example");
  await deal("tld_bot", "Bot Co", "lee@bot.example");
});
afterEach(() => { sends.length = 0; });
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

describe("what a brand's message means", () => {
  it("reads their words, not the quoted original, and tells an auto-reply, a no, a call and a question apart", () => {
    expect(theirNewText(`Hi Sequoia,\n\nWhat do you have in mind?${QUOTED}`)).toBe("Hi Sequoia,\n\nWhat do you have in mind?");
    expect(classifyBrandReply({ subject: "Re: Vector Co + a small room in New York", text: `Hi Sequoia,\n\nWhat do you have in mind?${QUOTED}` }, MORNING)).toEqual({ kind: "REPLY", intent: "QUESTION" });
    expect(classifyBrandReply({ subject: "Automatic reply: Away Co + a small room", text: "I am out of the office and will be back on November 16." }, MORNING))
      .toEqual({ kind: "AUTO_REPLY", resumeAt: "2026-11-17T14:00:00.000Z" });
    expect(classifyBrandReply({ subject: "Re: x", text: "Thanks, but this isn't a fit for us." }, MORNING)).toEqual({ kind: "NO" });
    expect(classifyBrandReply({ subject: "Re: x", text: "Happy to hop on a call next week." }, MORNING)).toEqual({ kind: "REPLY", intent: "CALL" });
  });
});

describe("a mail server's delivery notice is never a brand's reply (6 Nov 2026 live read)", () => {
  it("a bounce on the thread gets no draft and no approval email: never 'Hi Mail,' to mailer-daemon", async () => {
    await deal("tld_dsn", "Talk Co", "marketing@talk.example");
    const row = (await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = 'tld_dsn'").first())! as never;
    const out = await takeBrandReply(env, row, {
      from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", subject: "Delivery Status Notification (Failure)",
      text: "We're writing to let you know that the group you tried to contact (marketing) may not exist.", messageId: "<dsn-1@googlemail.com>", receivedAt: AFTERNOON.toISOString(),
    }, { now: AFTERNOON, drafter });
    expect(out).toBe("SEEN");
    const r = await env.WP_OS_DB.prepare("SELECT state, draft_body FROM tlc_brand_reply WHERE deal_id = 'tld_dsn'").all<{ state: string; draft_body: string }>();
    expect(r.results).toEqual([{ state: "CLOSED", draft_body: "" }]);
    expect(sends).toHaveLength(0);
  });
});

describe("a brand replied", () => {
  it("an out-of-office: no draft, no approval email, and the drip resumes the day after they are back", async () => {
    expect(await arrive("Pat <pat@away.example>", "Automatic reply: Away Co + a small room in New York", "I'm currently out of the office, returning Monday, November 16.", "ooo-1@away.example", MORNING)).toEqual({ matched: 1, stop: "AUTO_REPLY" });
    expect(await env.WP_OS_DB.prepare("SELECT stop_reason, replied_at, stage, next_send_at FROM tlc_deal WHERE id = 'tld_away'").first())
      // Back on the drip the day after they are back; its own next step (email 2, day 3 = 12 Nov) has passed by then (owner, 6 Nov 2026).
      .toEqual({ stop_reason: null, replied_at: null, stage: "PITCHED", next_send_at: "2026-11-17T14:00:00.000Z" });
    expect(await processBrandReplies(env, AFTERNOON, "west-peek", deps)).toMatch(/no brand reply waiting for her; pricing follow-ups: OUTPUT 0 resend_sent \(0 armed and waiting, 0 cancelled by a reply\)$/);
    expect(sends).toHaveLength(0);
  });

  it("each real reply is drafted and her approval email goes AT ONCE, not at 16:00 (\"Why 4pm?\"), with their words and the draft word for word, once", async () => {
    // 09:00 in Chicago: the approval goes now, on arrival — no waiting for an hour of the day.
    expect(await arrive("Sam <sam@vector.example>", "Re: Vector + a small room in New York", `Hi Sequoia,\n\nWhat do you have in mind?${QUOTED}`, "q-1@vector.example", MORNING)).toEqual({ matched: 1, stop: "REPLIED" });
    expect(sends).toHaveLength(1);
    expect(await arrive("Lee <lee@bot.example>", "Re: Bot Co + a small room in New York", "Sounds interesting. Can we set up a call?", "c-1@bot.example", new Date("2026-11-10T16:00:00.000Z"))).toEqual({ matched: 1, stop: "REPLIED" });
    expect(sends).toHaveLength(2);
    // The firm's boundary keeps employee mail on the partner addresses: her partner inbox.
    for (const n of sends) {
      expect(n.to).toBe("sequoia@westpeek.ventures");
      // Her approved shape (7 Nov 2026): the document, its version and the ref in the subject; no ACTION REQUIRED on hers alone.
      expect(n.subject).toMatch(/^(?!ACTION REQUIRED)\S.* Reply · v1 · ready for your OK · TLR-[A-Z0-9]{6}$/);
      // Round 1 is hers alone (owner, 6 Nov 2026): Scooter is not on it, and her "approved" sends it.
      expect(n.text).toContain('Reply "approved" to send it');
      expect(n.cc ?? "").not.toMatch(/scooter/i);
    }
    expect(sends[0]!.text).toContain("Hi Sequoia,\n\nWhat do you have in mind?");
    expect(sends[1]!.text).toContain("Sounds interesting. Can we set up a call?");
    const drafts = (await env.WP_OS_DB.prepare("SELECT draft_body, notice_ref FROM tlc_brand_reply WHERE state = 'NOTIFIED' ORDER BY received_at").all<{ draft_body: string; notice_ref: string }>()).results!;
    expect(drafts).toHaveLength(2);
    expect(new Set(drafts.map((d) => d.notice_ref)).size).toBe(2);
    for (const [k, d] of drafts.entries()) {
      // The approval shows the email exactly as a yes sends it: the draft word for word, with their unsubscribe link.
      const link = ownUnsubscribeUrl(sends[k]!.text);
      expect(link).toBeDefined();
      expect(sends[k]!.text).toContain(d.draft_body.replace("\n\n2055 Lombard", () => `\n\nUnsubscribe: ${link}\n\n2055 Lombard`));
      expect(d.draft_body).toMatch(/Sequoia Taylor\nWest Peek Ventures\nsequoia@westpeek\.ventures\n\n2055 Lombard St #471024, San Francisco, CA 94147$/);
    }
    // Send-once: the next passes send nothing more; her stage is untouched until she approves.
    expect(await processBrandReplies(env, AFTERNOON, "west-peek", deps)).toBe("brand replies: 0 drafted, 0 auto-reply (drip resumed), 0 declined; inbox not read; no brand reply waiting for her; pricing follow-ups: OUTPUT 0 resend_sent (0 armed and waiting, 0 cancelled by a reply)");
    expect(sends).toHaveLength(2);
    expect((await env.WP_OS_DB.prepare("SELECT stage FROM tlc_deal WHERE id = 'tld_bot'").first<{ stage: string }>())!.stage).toBe("PITCHED");
    // A re-delivered reply is the same message: not drafted twice, not sent to her twice.
    expect(await arrive("Lee <lee@bot.example>", "Re: Bot Co + a small room in New York", "Sounds interesting. Can we set up a call?", "c-1@bot.example", AFTERNOON)).toEqual({ matched: 1, stop: "REPLIED" });
    expect((await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM tlc_brand_reply WHERE deal_id = 'tld_bot'").first<{ n: number }>())!.n).toBe(1);
    expect(sends).toHaveLength(2);
    // A ticket desk re-sending the same words under a NEW message id (Notion, 18 Nov 2026) is not a second draft either:
    // it is closed naming the answer already out for approval, and she is not asked again.
    expect(await arrive("Lee <lee@bot.example>", "Bot Co + a small room in New York", "Sounds  interesting. Can we set up a call?", "c-2@bot.example", AFTERNOON)).toEqual({ matched: 1, stop: "REPLIED" });
    const bot = (await env.WP_OS_DB.prepare("SELECT state, held_reason FROM tlc_brand_reply WHERE deal_id = 'tld_bot' ORDER BY brand_message_id").all<{ state: string; held_reason: string | null }>()).results!;
    expect(bot.map((r) => r.state)).toEqual(["NOTIFIED", "CLOSED"]);
    expect(bot[1]!.held_reason).toMatch(/^the same message again: TLR-[A-Z0-9]{6} already answers it/);
    expect(sends).toHaveLength(2);
  });

  it("a reply from anyone but her is refused; her \"approved\" sends each answer ONCE, from her mailbox, on their thread", async () => {
    const refs = (await env.WP_OS_DB.prepare("SELECT ref FROM tlc_brand_reply_notice ORDER BY sent_at").all<{ ref: string }>()).results!.map((r) => r.ref);
    expect(refs).toHaveLength(2);
    const ref = refs[0]!;
    expect((await herReply(`approved\n\nRef ${ref}`, ref, "someone@else.example")).handled).toBe(false);
    expect((await herReply(`approved\n\nRef ${ref}`, ref, APPROVER, `${TRUSTED_AUTHSERV_ID}; dkim=fail; spf=fail smtp.mailfrom=${APPROVER}; dmarc=fail`)).handled).toBe(false);
    expect(sends).toHaveLength(0);

    for (const r of refs) await scooterApproves(r);
    expect(sends.filter((s) => s.to.endsWith(".example"))).toHaveLength(0);
    for (const r of refs) expect((await herReply(`Approved\n\nOn Tue, Wynn wrote:\n> Ref ${r}`, r)).handled).toBe(true);
    const toBrands = sends.filter((s) => s.to.endsWith(".example"));
    expect(toBrands.map((s) => s.to).sort()).toEqual(["lee@bot.example", "sam@vector.example"]);
    for (const s of toBrands) {
      expect(s.from).toBe("Sequoia Taylor <sequoia@westpeek.ventures>");
      expect(s.subject).toMatch(/^Re: /);
      expect(s.text).not.toContain(AUTONOMOUS_SEND_LINE);
      // Brand mail that goes as Wynn: the one-click link, both RFC 8058 headers and the address, and no P.S. change.
      const link = ownUnsubscribeUrl(s.text);
      expect(link).toBeTruthy();
      expect(s.listUnsubscribe).toBe(`<${link}>`);
      expect(s.listUnsubscribePost).toBe("List-Unsubscribe=One-Click");
      expect(s.text).toContain(BRAND_MAILING_ADDRESS);
      expect(s.text).not.toContain(STOP_LINE);
    }
    expect(toBrands.find((s) => s.to === "sam@vector.example")!.inReplyTo).toBe("<q-1@vector.example>");
    expect(toBrands.find((s) => s.to === "lee@bot.example")!.inReplyTo).toBe("<c-1@bot.example>");
    // The call THEY asked for moves the deal to CALL; a question leaves it pitched.
    expect(await env.WP_OS_DB.prepare("SELECT id, stage FROM tlc_deal WHERE id IN ('tld_bot','tld_vec') ORDER BY id").all().then((r) => r.results)).toEqual([{ id: "tld_bot", stage: "CALL" }, { id: "tld_vec", stage: "PITCHED" }]);

    // Her "approved" again (or a re-delivery): nothing goes to a brand a second time.
    sends.length = 0;
    for (const r of refs) await herReply(`approved\n\nRef ${r}`, r);
    await runDrip(env, AFTERNOON, "west-peek", deps);
    expect(sends.filter((s) => s.to.endsWith(".example"))).toHaveLength(0);
    expect((await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM tlc_brand_reply WHERE state = 'SENT'").first<{ n: number }>())!.n).toBe(2);
  });

  it("a reply that changes the draft is redrafted and sent back to her, not to the brand", async () => {
    await deal("tld_tea", "Tea Co", "kim@tea.example");
    await arrive("Kim <kim@tea.example>", "Re: Tea Co + a small room in New York", "Tell me more about the room?", "t-1@tea.example", new Date("2026-11-11T15:00:00.000Z"));
    const ref = (await env.WP_OS_DB.prepare("SELECT notice_ref FROM tlc_brand_reply WHERE deal_id = 'tld_tea'").first<{ notice_ref: string }>())!.notice_ref;
    sends.length = 0;
    expect((await herReply(`make it shorter\n\nRef ${ref}`, ref)).handled).toBe(true);
    expect(sends).toHaveLength(1);
    expect(sends[0]!.to).toBe("sequoia@westpeek.ventures");
    expect(sends[0]!.text).toContain('Shorter, per "make it shorter".');
    expect(sends[0]!.text).toContain("Tell me more about the room?");
  });
});

/**
 * WYNN LISTENS (owner, 26 Oct 2026, TLR-EL84CT). Her change note was cut at 600 characters and only the email was
 * rewritten: no research, no report, and her standing preferences were forgotten by the next draft.
 */
describe("Wynn listens to her whole note, researches when asked, and keeps her standing rules", () => {
  const researcher: BrandResearcher = async () => ({
    ok: true,
    text: JSON.stringify({
      care: ["They launched a developer program for agent builders this autumn"],
      value: ["A hands-on room of founders building agents, with their product in hands"],
      sources: [{ title: "Their developer blog", url: "https://cone.example/blog/agents" }],
    }),
    detail: "ok",
  });
  let failNext = 0;
  const flaky: BrandResearcher = async (e, a, p) => (failNext-- > 0 ? { ok: false, text: "", detail: "no seat free" } : researcher(e, a, p));
  const her = (body: string, ref: string, at = AFTERNOON) =>
    applyBrandReplyApproval(env, { fromHeader: `Her <${APPROVER}>`, authenticationResults: auth(APPROVER), subject: `Re: Wynn: 1 brand reply to approve · ${ref}`, body }, { now: at, drafter, researcher: flaky });
  async function replyFrom(id: string, brand: string, email: string, mid: string): Promise<string> {
    await deal(id, brand, email);
    await arrive(`Pat <${email}>`, `Re: ${brand} + a small room in New York`, "Thanks for reaching out. What did you have in mind?", mid, AFTERNOON);
    return (await env.WP_OS_DB.prepare("SELECT notice_ref FROM tlc_brand_reply WHERE deal_id = ?1").bind(id).first<{ notice_ref: string }>())!.notice_ref;
  }

  it("reads her WHOLE note (past 600 characters), without her signature, and the redraft is told every instruction", async () => {
    const ref = await replyFrom("tld_long", "Long Co", "pat@long.example", "l-1@long.example");
    sends.length = 0;
    seen.length = 0;
    const filler = "Explain who we are, that Rooms is our event series and that The Learning Club is the hands-on part, and that we want to partner to build something special together. ".repeat(4);
    const last = "LAST INSTRUCTION: say the month is tentative and the club could repeat.";
    const note = `${filler}${last}`;
    expect(note.length).toBeGreaterThan(600);
    expect((await her(`${note}\n\nSequoia\n\nSent from my iPhone\n\nOn Tue, Wynn wrote:\n> Ref ${ref}`, ref)).handled).toBe(true);
    const told = seen.at(-1)!;
    expect(told.note).toContain(last);
    expect(told.note).not.toMatch(/Sent from my iPhone|^Sequoia$/m);
    expect(sends).toHaveLength(1);
    // The redraft comes back as v2, with a change line for her note.
    expect(sends[0]!.subject).toMatch(/ · v2 · ready for your OK · TLR-/);
    expect(sends[0]!.text).toMatch(/WHAT CHANGED SINCE V1\n- Sequoia: "Explain who we are/);
  });

  it("a request to research makes Wynn research the brand first: the re-sent approval email carries his report ABOVE the new draft", async () => {
    const ref = await replyFrom("tld_cone", "Cone Co", "pat@cone.example", "k-1@cone.example");
    sends.length = 0;
    seen.length = 0;
    // The search lane is busy on the first try: nothing half-done goes to her, and the reply waits for the research.
    failNext = 1;
    const ask = "Don't discuss money this early. Do some research and figure out what value we can bring them first and give me a report and a new draft email.";
    expect((await her(`${ask}\n\nRef ${ref}`, ref)).handled).toBe(true);
    expect(sends).toHaveLength(0);
    const waiting = (await env.WP_OS_DB.prepare("SELECT state, research_due, research_tries FROM tlc_brand_reply WHERE deal_id = 'tld_cone'").first<{ state: string; research_due: string | null; research_tries: number }>())!;
    expect(waiting).toMatchObject({ state: "DRAFTED", research_tries: 1 });
    expect(waiting.research_due).not.toBeNull();
    // The next pass after it is due: the research runs, and her approval email goes at once with the report.
    await processBrandReplies(env, new Date(AFTERNOON.getTime() + 31 * 60_000), "west-peek", { drafter, mailbox: null, researcher: flaky });
    expect(sends).toHaveLength(1);
    const t = sends[0]!.text;
    for (const part of ["WYNN'S REPORT ON CONE CO", "What they care about now", "The value we bring them", "Sources", "https://cone.example/blog/agents"]) expect(t).toContain(part);
    expect(t.indexOf("What they care about now")).toBeLessThan(t.indexOf("THE REPLY, WORD FOR WORD"));
    expect(seen.at(-1)!.research).toContain("developer program for agent builders");
    // Her standing sentence is now one of Wynn's rules.
    expect((await env.WP_OS_DB.prepare("SELECT source FROM tlc_wynn_rule WHERE rule = ?1").bind("Don't discuss money this early.").first<{ source: string }>())!.source).toBe(`her note on ${ref}`);
  });

  it("a fresh draft reads Wynn's rules from data: no money before a call, who we are, never asks for a call", async () => {
    // A rule added as data reaches the very next draft.
    await env.WP_OS_DB.prepare("INSERT INTO tlc_wynn_rule (id, code, rule, source) VALUES ('wr_test_rule', NULL, 'Never use exclamation marks.', 'test')").run();
    seen.length = 0;
    sends.length = 0;
    await deal("tld_cash", "Cash Co", "pat@cash.example");
    const moneyAndCall: ReplyDrafter = async (e, a, i) => { seen.push(i); return { ok: true, body: "Hi,\n\nA Partner seat is $5,000 and a Title partner $25,000. Would a short call next week suit?", detail: "ok" }; };
    const { takeBrandReply } = await import("../src/worker/services/tlcBrandReply");
    const d = (await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = 'tld_cash'").first())! as never;
    expect(await takeBrandReply(env, d, { messageId: "<m-1@cash.example>", subject: "Re: Cash Co", text: "Tell me more?", receivedAt: AFTERNOON.toISOString() }, { now: AFTERNOON, drafter: moneyAndCall })).toBe("DRAFTED");
    const told = seen.at(-1)!;
    expect(told.noMoney).toBe(true);
    expect(told.rules.map((r) => r.code)).toEqual(expect.arrayContaining(["NO_MONEY_EARLY", "WHO_WE_ARE", "NO_CALL_ASK"]));
    expect(told.rules.map((r) => r.rule)).toContain("Never use exclamation marks.");
    const block = rulesBlock(told.rules).join("\n");
    expect(block).toContain("Quarantine Con");
    expect(block).toContain("Never suggest or ask for a call");
    // "Your team leads the demo" is refused: we host every segment ourselves or bring in a host.
    expect(told.rules.map((r) => r.code)).toContain("WE_HOST");
    await deal("tld_host", "Host Co", "pat@host.example");
    const staffed: ReplyDrafter = async () => ({ ok: true, body: "Hi,\n\nYour team leads the hands-on demo for the evening.", detail: "ok" });
    const d3 = (await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = 'tld_host'").first())! as never;
    await takeBrandReply(env, d3, { messageId: "<m-3@host.example>", subject: "Re: Host Co", text: "Tell me more?", receivedAt: AFTERNOON.toISOString() }, { now: AFTERNOON, drafter: staffed });
    expect((await env.WP_OS_DB.prepare("SELECT draft_body FROM tlc_brand_reply WHERE deal_id = 'tld_host'").first<{ draft_body: string }>())!.draft_body).not.toMatch(/your team leads/i);
    const { draftProblems } = await import("../src/worker/services/tlcBrandReply");
    expect(draftProblems("A segment led by Host Co or by our host.", "QUESTION", { weHost: true })).toEqual([]);
    // Rooms of 25+ guests, sized to their goals (owner, 1 Nov 2026): never a range (the PDFs' "25 to 100+" included), never another "N+".
    const rule = "(her rule: rooms of 25+ guests, sized to their goals)";
    expect(draftProblems("A room of 80 to 120 people.", "QUESTION")).toEqual([`a room of 80 to 120 ${rule}`]);
    expect(draftProblems("A room of 25–40 guests, flexible to your goals.", "QUESTION")).toEqual([`a room of 25 to 40 ${rule}`]);
    expect(draftProblems("A room of 25 to 100+ guests, flexible to your goals.", "QUESTION")).toEqual([`a room of 25 to 100+ ${rule}`]);
    expect(draftProblems("A room of 60–150 guests.", "QUESTION")).toEqual([`a room of 60 to 150 ${rule}`]);
    expect(draftProblems("A room of 40+ guests.", "QUESTION")).toEqual([`a room of 40+ ${rule}`]);
    expect(draftProblems("Rooms of 25+ guests, sized to your goals.", "QUESTION")).toEqual([]);
    expect(block).toContain("led by the brand or by our host");
    // Money alone (no call ask) is refused too: the no-money rule stands on its own.
    await deal("tld_cash2", "Cash Two", "pat@cash2.example");
    const moneyOnly: ReplyDrafter = async () => ({ ok: true, body: "Hi,\n\nA Partner seat is $5,000.", detail: "ok" });
    const d2 = (await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = 'tld_cash2'").first())! as never;
    await takeBrandReply(env, d2, { messageId: "<m-2@cash2.example>", subject: "Re: Cash Two", text: "Tell me more?", receivedAt: AFTERNOON.toISOString() }, { now: AFTERNOON, drafter: moneyOnly });
    expect((await env.WP_OS_DB.prepare("SELECT draft_body FROM tlc_brand_reply WHERE deal_id = 'tld_cash2'").first<{ draft_body: string }>())!.draft_body).not.toContain("$");
    const body = (await env.WP_OS_DB.prepare("SELECT draft_body FROM tlc_brand_reply WHERE deal_id = 'tld_cash'").first<{ draft_body: string }>())!.draft_body;
    expect(body).not.toMatch(/\$|tier|price|Title partner/i);
    expect(body).not.toMatch(/short call|two times|pick a time/i);
    expect(body).toContain("a community of about 5,000 people");
    expect(body).not.toContain("more than 5,000");
    expect(body).toContain("Quarantine Con");
    expect(body).toContain(THREE_THINGS_OFFER);
    expect(body).toContain("Who are the people you most want to reach?");
  });

  it("a yes does not move a deal to CALL; only a call the brand proposed does", async () => {
    const { stageAfterReply } = await import("../src/shared/tlc/brandReply");
    expect(stageAfterReply("YES", "PITCHED")).toBeNull();
    expect(stageAfterReply("QUESTION", "PITCHED")).toBeNull();
    expect(stageAfterReply("CALL", "PITCHED")).toBe("CALL");
  });

  it("her note: signature off, nothing cut, a multi-line change note kept whole, standing sentences found", () => {
    const long = `${"x".repeat(700)} keep this end`;
    expect(herNoteOf(`${long}\n\nSequoia Taylor\nGeneral Partner`, "Sequoia Taylor")).toBe(long);
    expect(herNoteOf("Shorter please.\nThanks,\nSequoia", "Sequoia Taylor")).toBe("Shorter please.");
    expect(parseDraftReply(`change 2: shorter\nand mention the series of six\n${"y".repeat(650)}\napprove 1`)).toMatchObject({ approve: [1], change: [{ n: 2, note: `shorter\nand mention the series of six\n${"y".repeat(650)}` }] });
    expect(standingRulesIn("Don't discuss money this early. Explain who we are. Never ask for a call.")).toEqual(["Don't discuss money this early.", "Never ask for a call."]);
  });
});

/**
 * A YES TO THE THREE SAMPLES, AND A CALL THE BRAND ASKED FOR (owner, 26 Oct 2026). Fake brands only.
 */
describe("a yes to the samples gets the 3-page PDF; a call they asked for is scheduled from her calendar", () => {
  const SAMPLE_WORDS = {
    title: "Build Your First AI Agent", leaveFact: "everyone leaves with a working agent", openingTheme: "What agents can do now",
    panelAngle: "what changed when they put agents to work", dinnerPick: "pick the agent they'll build", segmentTitle: "Making it remember",
    segmentDoes: "every table wires Sample Co into its agent", leaveWith: "A working AI agent of their own", seriesTitle: "the agent syllabus",
    seriesTail: "with Sample Co as the memory from month 2 on.",
    months: ["Your First Agent", "Give It a Memory", "Tools", "A Human in the Loop", "A Team of Agents", "Launch Night"].map((title, k) => ({ title, line: `Month ${k + 1}, hands-on.`, brand: k === 1 })),
    whyLead: "Real code proofs:", whyLine: "starter templates the community keeps using.", perks: [{ lead: "Built in from day one:", line: "Sample Co is in every starter template." }],
  };
  const THREE_PAGES = { pdfBase64: Buffer.from("%PDF-1.4 /Type /Page a /Type /Page b /Type /Page c").toString("base64"), pageCount: 3 };
  const MON = new Date("2026-11-09T14:00:00.000Z"); // Monday 09:00 in New York
  const docEnv = () => ({ ...env, WP_OS_DOCUMENTS: t.docs } as Env);
  const sentDrip = async (dealId: string, body: string) =>
    env.WP_OS_DB.prepare("INSERT INTO tlc_drip_message (id, deal_id, step, subject, body, state, sent_at) VALUES (?1, ?2, 1, 'x', ?3, 'SENT', '2026-11-05T15:00:00.000Z')").bind(`tdm_${crypto.randomUUID()}`, dealId, body).run();
  const take = async (e: Env, dealId: string, text: string, mid: string, extra: Record<string, unknown> = {}) => {
    const { takeBrandReply } = await import("../src/worker/services/tlcBrandReply");
    const d = (await e.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = ?1").bind(dealId).first())! as never;
    return takeBrandReply(e, d, { messageId: `<${mid}>`, subject: "Re: x + a small room in New York", text, receivedAt: MON.toISOString() }, { now: MON, drafter, ...extra });
  };
  /** Both partners approve (owner, 6 Nov 2026): Scooter's "approved" first (it alone sends nothing), then hers. */
  /**
   * Approved all the way (owner, 6 Nov 2026, two rounds): her "approved" on round 1; a draft with prices then comes
   * back on a round-2 email to her and Scooter, and goes once both have approved it there.
   */
  const approve = async (e: Env, ref: string, deps: Record<string, unknown> = {}) => {
    const her = (r: string) => applyBrandReplyApproval(e, { fromHeader: `Her <${APPROVER}>`, authenticationResults: auth(APPROVER), subject: `Re: Wynn · ${r}`, body: `approved\n\nRef ${r}` }, { now: MON, drafter, ...deps });
    const ids = JSON.parse((await e.WP_OS_DB.prepare("SELECT reply_ids_json FROM tlc_brand_reply_notice WHERE ref = ?1").bind(ref).first<{ reply_ids_json: string }>())?.reply_ids_json ?? "[]") as string[];
    const first = await her(ref);
    // Round 2 keeps the conversation's ref (owner, 7 Nov 2026): moved = her approval put it on a both-partners email.
    const moved = ids.length && /it now goes to you and Scooter/.test(first.detail) ? await e.WP_OS_DB.prepare(`SELECT notice_ref FROM tlc_brand_reply WHERE id IN (${ids.map(() => "?").join(",")}) AND round = 'PARTNERS' AND state = 'NOTIFIED'`).bind(...ids).first<{ notice_ref: string }>() : null;
    if (!moved) return first;
    expect(first.detail).not.toMatch(/sent from /);
    const from = (await e.WP_OS_DB.prepare("SELECT email FROM firm_user WHERE id = 'fu_scooter_taylor'").first<{ email: string }>())!.email;
    const his = await applyBrandReplyApproval(e, { fromHeader: `Scooter <${from}>`, authenticationResults: auth(from), subject: `Re: Wynn · ${moved.notice_ref}`, body: `approved\n\nRef ${moved.notice_ref}` }, { now: MON, drafter, ...deps });
    expect(his.detail).not.toMatch(/sent from /);
    return her(moved.notice_ref);
  };
  const refOf = async (dealId: string) => (await env.WP_OS_DB.prepare("SELECT notice_ref FROM tlc_brand_reply WHERE deal_id = ?1 ORDER BY created_at DESC LIMIT 1").bind(dealId).first<{ notice_ref: string }>())!.notice_ref;

  const PREVIEW_URL = /https:\/\/os\.joinwestpeek\.com\/api\/tlc-pitch\/samples\/([0-9a-f]{32})/;
  /** Her private preview page, opened with no login at all (the token is the credential). */
  const openPreview = async (e: Env, url: string) => {
    const { handleRequest } = await import("../src/worker/index");
    return handleRequest(new Request(url.replace("https://os.joinwestpeek.com", "https://test.local")), e);
  };
  /** The document part of a page: from the first sheet to the last, byte for byte. */
  const sheets = (html: string) => html.slice(html.indexOf('<section class="sheet">'), html.lastIndexOf("</section>") + "</section>".length);

  it("\"Sure, send it\": Parker readies the samples PAGE, her approval email links it (no PDF), her approved makes the PDF ONCE and sends both ONCE", async () => {
    const e = docEnv();
    await deal("tld_samp", "Sample Co", "pat@sample.example");
    await sentDrip("tld_samp", `Hi,\n\n${THREE_THINGS_OFFER}`);
    sends.length = 0;
    const rendered: string[] = [];
    const prompts: string[] = [];
    const renderPdf = async (html: string) => { rendered.push(html); return THREE_PAGES; };
    expect(await take(e, "tld_samp", "Sure, send it over!", "s-1@sample.example", { samples: { renderPdf, writer: async (_e: Env, _a: unknown, prompt: string) => { prompts.push(prompt); return { ok: true, text: JSON.stringify(SAMPLE_WORDS) }; } } })).toBe("DRAFTED");
    // Wynn is asked for the per-brand words only; the standard text is never his to write.
    expect(prompts).toHaveLength(1);
    for (const field of ["title:", "openingTheme:", "panelAngle:", "segmentTitle:", "segmentDoes:", "leaveWith:", "months:", "whyLead and whyLine:", "perks:"]) expect(prompts[0]).toContain(field);
    for (const fixed of ["Who's in the room", "The team behind the room", "Confidential", "25 to 100+", "~5,000", "Scooter"]) expect(prompts[0]).not.toContain(fixed);
    const { sendReplyApprovals } = await import("../src/worker/services/tlcBrandReply");
    await sendReplyApprovals(e, MON);
    // One email per draft (owner, 7 Nov 2026): Sample Co's is its own.
    const mine = sends.filter((x) => titleOf(x).startsWith("Sample Co "));
    expect(mine).toHaveLength(1);
    const toHer = mine[0]!;
    expect(toHer.to).toBe("sequoia@westpeek.ventures");
    // The samples are a link while she decides: no PDF made, none attached.
    expect(rendered).toHaveLength(0);
    expect(toHer.files).toEqual([]);
    expect(toHer.text).toContain("Here's a short 3-page PDF, built around Sample Co:");
    expect(toHer.text).toContain("led by Sample Co or by our host");
    expect(toHer.text).toMatch(new RegExp(`The 3 sample pages: ${PREVIEW_URL.source}`));
    expect(toHer.text).toContain("The PDF is made from that page when you reply approved");
    const page = await openPreview(e, PREVIEW_URL.exec(toHer.text)![0]);
    expect(page.status).toBe(200);
    const pageHtml = await page.text();
    expect(pageHtml).toContain("Draft · not sent yet");
    expect(pageHtml).toContain("Making it remember");
    sends.length = 0;
    const ref = await refOf("tld_samp");
    const said = await approve(e, ref, { samples: { renderPdf } });
    expect(said.handled).toBe(true);
    // ONE PDF, made from exactly what the page showed.
    expect(rendered).toHaveLength(1);
    expect(sheets(rendered[0]!)).toBe(sheets(pageHtml));
    // This sheet and its covering words are from the old series plan, so even her yes does not send them.
    expect(said.detail).toContain("old six-evening series");
    expect(sends.filter((x) => x.to.includes("sample.example"))).toHaveLength(0);
    const row = (await e.WP_OS_DB.prepare("SELECT state, pdf_r2_key, pdf_name FROM tlc_samples WHERE deal_id = 'tld_samp'").first<{ state: string; pdf_r2_key: string | null; pdf_name: string }>())!;
    expect(row.state).not.toBe("SENT");
    expect(row.pdf_r2_key).toBeTruthy();
    expect(row.pdf_name).toBe("The Learning Club - Build Your First AI Agent - Sample Co.pdf");
    // A second "approved" sends nothing again and makes no second PDF.
    sends.length = 0;
    await approve(e, ref, { samples: { renderPdf } });
    expect(sends.filter((x) => x.to.includes("sample.example"))).toHaveLength(0);
    expect(rendered).toHaveLength(1);
  });

  it("a direct request links the page; her edits change the PAGE (no PDF), keep earlier edits, and list what changed at the top", async () => {
    const e = docEnv();
    await deal("tld_edit", "Meadow Tools", "hello@meadow.example");
    const { planSamples, samplesForDeal, samplesAttachment } = await import("../src/worker/services/tlcSamples");
    const { sendReplyApprovals } = await import("../src/worker/services/tlcBrandReply");
    const d = (await e.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = 'tld_edit'").first())! as never;
    await planSamples(e, d, { segmentTitle: "A practical lab", seriesTitle: "Start together", reach: "builders" });
    const rendered: string[] = [];
    const renderPdf = async (html: string) => { rendered.push(html); return THREE_PAGES; };
    await take(e, "tld_edit", "Please send the materials", "edit@meadow.example", { samples: { renderPdf } });
    await sendReplyApprovals(e, MON);
    expect(sends.filter((x) => titleOf(x).startsWith("Meadow Tools ")).at(-1)!.files).toEqual([]);
    expect(sends.filter((x) => titleOf(x).startsWith("Meadow Tools ")).at(-1)!.text).toContain("Here's a short 3-page PDF");
    const url = PREVIEW_URL.exec(sends.filter((x) => titleOf(x).startsWith("Meadow Tools ")).at(-1)!.text)![0];
    const note = "Replace the series with a practice lab and make the footer say Dates agreed together";
    let patch = { seriesHeading: "A practice lab", footer2: "Dates agreed together" };
    const writer = async (_e: Env, _actor: unknown, prompt: string) => {
      expect(prompt).toContain("Owner's change note, word for word:");
      return { ok: true, text: JSON.stringify(patch) };
    };
    const revise = (ref: string, body: string, samples = { renderPdf, writer }) => applyBrandReplyApproval(e, { fromHeader: APPROVER, authenticationResults: auth(APPROVER), subject: ref, body }, {
      now: MON, samples, drafter: async (_env, _actor, input) => {
        expect(input.samplesAttached).toBe(true);
        return { ok: true, body: "Here's the attached PDF with a practice lab.", detail: "ok" };
      },
    });
    sends.length = 0;
    await revise(await refOf("tld_edit"), note);
    const edited = (await samplesForDeal(e, "tld_edit"))!;
    expect(JSON.parse(edited.overrides_json!)).toEqual(patch);
    // The change reached the page; no PDF was made for it, none is stored, none attached.
    expect(rendered).toHaveLength(0);
    expect(edited.pdf_r2_key).toBeNull();
    expect(await samplesAttachment(e, edited.id)).toBeNull();
    expect(sends.filter((x) => titleOf(x).startsWith("Meadow Tools "))).toHaveLength(1);
    expect(sends.filter((x) => titleOf(x).startsWith("Meadow Tools "))[0]!.files).toEqual([]);
    expect(sends.filter((x) => titleOf(x).startsWith("Meadow Tools "))[0]!.text).toContain("Here's the attached PDF with a practice lab.");
    expect(sends.filter((x) => titleOf(x).startsWith("Meadow Tools "))[0]!.text).not.toContain("/api/documents/");
    // The same link as before (one page per deal), with the latest change named in the email.
    expect(PREVIEW_URL.exec(sends.filter((x) => titleOf(x).startsWith("Meadow Tools "))[0]!.text)![0]).toBe(url);
    expect(sends.filter((x) => titleOf(x).startsWith("Meadow Tools "))[0]!.text).toContain('Last change: Changed the page 2 heading and the page 2 footer (your note: "Replace the series');
    let page = await (await openPreview(e, url)).text();
    expect(page).toContain("A practice lab");
    expect(page).toContain("Dates agreed together");
    expect(page).toContain("What changed (2): tap to show ▾");
    expect(page).toContain("First draft, from the approved template");
    patch = { seriesHeading: "Learn by doing" } as typeof patch;
    await revise(await refOf("tld_edit"), "Use Learn by doing as the series heading");
    expect(JSON.parse((await samplesForDeal(e, "tld_edit"))!.overrides_json!)).toEqual({ seriesHeading: "Learn by doing", footer2: "Dates agreed together" });
    page = await (await openPreview(e, url)).text();
    expect(page).toContain("What changed (3)");
    // Newest first: the latest change is the first line of the list and shows without opening it.
    expect(page.indexOf("Changed the page 2 heading (your note")).toBeLessThan(page.indexOf("Changed the page 2 heading and the page 2 footer"));
    expect(page).toContain("<b>Latest:</b> Changed the page 2 heading (your note");
    // Invalid money is never kept as an edit: the page keeps the last good version and says her change is still being made.
    const priceWriter = async () => ({ ok: true, text: JSON.stringify({ footer2: "Price: $4,000" }) });
    sends.length = 0;
    await revise(await refOf("tld_edit"), "Make the footer clearer", { renderPdf, writer: priceWriter });
    expect(sends).toHaveLength(0);
    expect((await samplesForDeal(e, "tld_edit"))!.state).toBe("FAILED");
    expect(JSON.parse((await samplesForDeal(e, "tld_edit"))!.overrides_json!).footer2).toBe("Dates agreed together");
    page = await (await openPreview(e, url)).text();
    expect(page).toContain("Your latest change is still being made.");
    expect(page).not.toContain("$4,000");
    expect(page).toContain("What changed (3)");
    await processBrandReplies(e, new Date(MON.getTime() + 31 * 60_000), "west-peek", { mailbox: null, drafter, samples: { renderPdf, writer: priceWriter } });
    expect(sends).toHaveLength(0);
    expect(rendered).toHaveLength(0);
    // The same amount is usable only after an explicit owner instruction, on this deal alone.
    const { reviseSamples } = await import("../src/worker/services/tlcSamples");
    const ev = (await e.WP_OS_DB.prepare("SELECT * FROM tlc_event WHERE id = 'tlc_2027-03'").first())! as never;
    expect((await reviseSamples(e, d, ev, "Include the price $4,000 in the PDF", { renderPdf, writer: priceWriter })).ok).toBe(true);
    expect(JSON.parse((await samplesForDeal(e, "tld_edit"))!.approved_prices_json!)).toEqual(["$4,000"]);
    expect(rendered).toHaveLength(0);
    await deal("tld_price_other", "Pebble Tools", "hello@pebble.example");
    const other = (await e.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = 'tld_price_other'").first())! as never;
    await planSamples(e, other, { segmentTitle: "A practical lab", seriesTitle: "Learn together", reach: "builders" });
    expect((await samplesForDeal(e, "tld_price_other"))!.approved_prices_json).toBeNull();
  });

  it("a revision that could not run yet retries the owner's note and revised email before another notice", async () => {
    const e = docEnv();
    const { planSamples } = await import("../src/worker/services/tlcSamples");
    const { sendReplyApprovals } = await import("../src/worker/services/tlcBrandReply");
    await deal("tld_retry_edit", "Sandstone Tools", "hello@sandstone.example");
    const d = (await e.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = 'tld_retry_edit'").first())! as never;
    await planSamples(e, d, { segmentTitle: "A useful prototype", seriesTitle: "First practice", reach: "builders" });
    const renderPdf = async () => { throw new Error("no PDF is made for a change"); };
    await take(e, "tld_retry_edit", "Please send the samples", "retry@sandstone.example", { samples: { renderPdf } });
    await sendReplyApprovals(e, MON);
    const note = "Call the series Field practice and explain the change in the email";
    const writer = async (_e: Env, _a: unknown, prompt: string) => {
      expect(prompt).toContain(note);
      return { ok: true, text: JSON.stringify({ seriesHeading: "Field practice" }) };
    };
    sends.length = 0;
    await applyBrandReplyApproval(e, { fromHeader: APPROVER, authenticationResults: auth(APPROVER), subject: await refOf("tld_retry_edit"), body: note }, {
      now: MON, drafter, samples: { renderPdf, writer: async () => ({ ok: false, text: "" }) },
    });
    expect(sends).toHaveLength(0);
    let drafted = false;
    await processBrandReplies(e, new Date(MON.getTime() + 31 * 60_000), "west-peek", {
      mailbox: null, samples: { writer, renderPdf },
      drafter: async (_env, _actor, input) => {
        expect(input.note).toBe(note);
        drafted = true;
        return { ok: true, body: "The edited Field practice PDF is attached.", detail: "ok" };
      },
    });
    expect(drafted).toBe(true);
    expect(sends.filter((x) => titleOf(x).startsWith("Sandstone Tools "))).toHaveLength(1);
    expect(sends.filter((x) => titleOf(x).startsWith("Sandstone Tools "))[0]!.text).toContain("The edited Field practice PDF is attached.");
    expect(sends.filter((x) => titleOf(x).startsWith("Sandstone Tools "))[0]!.files).toEqual([]);
    expect(sends.filter((x) => titleOf(x).startsWith("Sandstone Tools "))[0]!.text).toMatch(PREVIEW_URL);
    expect(await (await openPreview(e, PREVIEW_URL.exec(sends.filter((x) => titleOf(x).startsWith("Sandstone Tools "))[0]!.text)![0])).text()).toContain("Field practice");
  });

  it("an approved send whose PDF cannot be made keeps trying on its own for 24 hours, then comes back to her ONCE", async () => {
    const e = docEnv();
    const { planSamples } = await import("../src/worker/services/tlcSamples");
    const { sendReplyApprovals, SEND_TRIES, sendRetryMinutes } = await import("../src/worker/services/tlcBrandReply");
    await deal("tld_render", "Quarry Labs", "hello@quarry.example");
    const d = (await e.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = 'tld_render'").first())! as never;
    await planSamples(e, d, { segmentTitle: "A working session", seriesTitle: "Build it together", reach: "builders" });
    await take(e, "tld_render", "Please send the materials", "render@quarry.example");
    await sendReplyApprovals(e, MON);
    const busy = { samples: { renderPdf: async () => ({ pdfBase64: null, reason: "Navigation timeout of 30000 ms exceeded" }) } };
    sends.length = 0;
    await approve(e, await refOf("tld_render"), busy);
    const row = async () => (await e.WP_OS_DB.prepare("SELECT state, send_retry_due, send_tries, report_text FROM tlc_brand_reply WHERE deal_id = 'tld_render' ORDER BY created_at DESC LIMIT 1").first<{ state: string; send_retry_due: string | null; send_tries: number; report_text: string | null }>())!;
    let at = MON.getTime();
    let passes = 0;
    while ((await row()).state === "FAILED") {
      const r = await row();
      expect(r.send_retry_due).toBeTruthy();
      at = Date.parse(r.send_retry_due!) + 60_000;
      sends.length = 0;
      await processBrandReplies(e, new Date(at), "west-peek", { mailbox: null, drafter, ...busy });
      passes += 1;
      if (passes === 3) expect(await row()).toMatchObject({ state: "FAILED", send_tries: 4 }); // the old limit gave up here
      if ((await row()).state === "FAILED") expect(sends).toHaveLength(0); // a failed try is not an email to her
      expect(passes).toBeLessThan(SEND_TRIES);
    }
    expect(passes).toBe(SEND_TRIES - 1);
    expect(at - MON.getTime()).toBeGreaterThanOrEqual(24 * 3_600_000);
    expect(sendRetryMinutes(1)).toBe(30);
    expect(sendRetryMinutes(5)).toBe(60);
    // Past 24 hours: nothing to the brand, and ONE email to her saying so, with the one thing to do.
    expect(await row()).toMatchObject({ state: "NOTIFIED", send_tries: 0, send_retry_due: null });
    expect(sends.filter((x) => x.to.includes("quarry.example"))).toHaveLength(0);
    const alarm = sends.filter((x) => titleOf(x).startsWith("Quarry Labs "));
    expect(alarm).toHaveLength(1);
    expect(alarm[0]!.text).toContain("nothing went to Quarry Labs");
    expect(alarm[0]!.text).toContain("approve it again");
    sends.length = 0;
    await processBrandReplies(e, new Date(at + 3_600_000), "west-peek", { mailbox: null, drafter, ...busy });
    expect(sends.filter((x) => titleOf(x).startsWith("Quarry Labs "))).toHaveLength(0);
  });

  it("her approved: the PDF is named from the CURRENT title; a busy renderer retries on its own; a 4-page PDF comes back to her; a sent row is never touched", async () => {
    const e = docEnv();
    const { planSamples, samplesForDeal } = await import("../src/worker/services/tlcSamples");
    const { sendReplyApprovals } = await import("../src/worker/services/tlcBrandReply");
    await deal("tld_final", "Harbor Tools", "hello@harbor.example");
    const d = (await e.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = 'tld_final'").first())! as never;
    await planSamples(e, d, { segmentTitle: "A working session", seriesTitle: "Build it together", reach: "builders" });
    await take(e, "tld_final", "Please send the materials", "final@harbor.example");
    await sendReplyApprovals(e, MON);
    const titleWriter = async () => ({ ok: true, text: JSON.stringify({ title: "Agents at Work" }) });
    await applyBrandReplyApproval(e, { fromHeader: APPROVER, authenticationResults: auth(APPROVER), subject: await refOf("tld_final"), body: "Call it Agents at Work" }, { now: MON, drafter, samples: { writer: titleWriter } });
    const url = PREVIEW_URL.exec(sends.filter((x) => titleOf(x).startsWith("Harbor Tools ")).at(-1)!.text)![0];
    const page = await (await openPreview(e, url)).text();
    expect(page).toContain("<title>The Learning Club: Agents at Work · Harbor Tools</title>");
    expect(page).toContain("Changed the title");
    // A 4-page PDF is not sent: the reply comes back to her as a draft, saying what to do.
    sends.length = 0;
    const FOUR = { pdfBase64: Buffer.from("%PDF-1.4").toString("base64"), pageCount: 4 };
    await approve(e, await refOf("tld_final"), { samples: { renderPdf: async () => FOUR } });
    expect(sends.filter((x) => x.to.includes("harbor.example"))).toHaveLength(0);
    const again = sends.find((x) => titleOf(x).startsWith("Harbor Tools "))!;
    expect(again.text).toContain("Not sent yet: the PDF came to 4 pages, not 3. Open the samples page and reply with what to shorten or change.");
    expect(again.text).toContain(url);
    expect((await samplesForDeal(e, "tld_final"))!.pdf_r2_key).toBeNull();
    // A busy renderer: approved, retried on its own (no second "approved" needed), sent once the PDF is made.
    sends.length = 0;
    await approve(e, await refOf("tld_final"), { samples: { renderPdf: async () => ({ pdfBase64: null, reason: "fixture browser busy" }) } });
    expect(sends.filter((x) => x.to.includes("harbor.example"))).toHaveLength(0);
    const held = (await e.WP_OS_DB.prepare("SELECT state, send_retry_due, send_tries FROM tlc_brand_reply WHERE deal_id = 'tld_final' ORDER BY created_at DESC LIMIT 1").first<{ state: string; send_retry_due: string | null; send_tries: number }>())!;
    expect(held).toMatchObject({ state: "FAILED", send_tries: 1 });
    expect(held.send_retry_due).toBeTruthy();
    const rendered: string[] = [];
    const draftPage = await (await openPreview(e, url)).text();
    await processBrandReplies(e, new Date(MON.getTime() + 31 * 60_000), "west-peek", { mailbox: null, drafter, samples: { renderPdf: async (html: string) => { rendered.push(html); return THREE_PAGES; } } });
    expect(rendered).toHaveLength(1);
    expect(sheets(rendered[0]!)).toBe(sheets(draftPage));
    expect(sheets(draftPage)).not.toBe("");
    // The PDF is made, but its words and sheet are from the old series plan, so the retry holds it: nothing to the
    // brand, no further try, and she is told (an approved answer is never dropped quietly).
    expect(sends.filter((x) => x.to.includes("harbor.example"))).toHaveLength(0);
    expect(sends.filter((x) => /Harbor Tools: NOT sent \(it (offers the old six-evening series|attaches the old sample sheet)/.test(x.text))).toHaveLength(1);
    const refused = (await e.WP_OS_DB.prepare("SELECT state, send_retry_due FROM tlc_brand_reply WHERE deal_id = 'tld_final' ORDER BY created_at DESC LIMIT 1").first<{ state: string; send_retry_due: string | null }>())!;
    expect(refused).toMatchObject({ state: "FAILED", send_retry_due: null });
    // Named from the CURRENT title, never the old one.
    expect((await samplesForDeal(e, "tld_final"))!.pdf_name).toBe("The Learning Club - Agents at Work - Harbor Tools.pdf");
    // A sheet that went before the change (set by hand here) is still shown and never touched.
    await e.WP_OS_DB.prepare("UPDATE tlc_samples SET state = 'SENT', sent_at = '2026-10-30T15:00:00.000Z' WHERE deal_id = 'tld_final'").run();
    const done = (await samplesForDeal(e, "tld_final"))!;
    // The sent link shows exactly what the brand received: the stored PDF, byte for byte, never the template re-rendered.
    const sentPage = await openPreview(e, url);
    expect(sentPage.headers.get("content-type")).toBe("application/pdf");
    expect(sentPage.headers.get("x-robots-tag")).toMatch(/noindex/);
    expect(Buffer.from(await sentPage.arrayBuffer()).toString("base64")).toBe(THREE_PAGES.pdfBase64);
    const { reviseSamples } = await import("../src/worker/services/tlcSamples");
    const ev = (await e.WP_OS_DB.prepare("SELECT * FROM tlc_event WHERE id = 'tlc_2027-03'").first())! as never;
    // A sent row is not even shown to the model: no spend, no change.
    let modelCalls = 0;
    const counting = async () => { modelCalls += 1; return titleWriter(); };
    expect((await reviseSamples(e, d, ev, "Change the title again", { writer: counting })).ok).toBe(false);
    expect(modelCalls).toBe(0);
    expect(await samplesForDeal(e, "tld_final")).toEqual(done);
    // A row sent by hand (no token, a hand-built PDF) is left exactly as it is.
    await deal("tld_hand", "Hand Co", "hello@hand.example");
    await e.WP_OS_DB.prepare("INSERT INTO tlc_samples (id, deal_id, input_json, state, pdf_r2_key, pdf_name, sent_at) VALUES ('tls_hand', 'tld_hand', ?1, 'SENT', 'hand/built.pdf', 'Hand built.pdf', '2026-10-30T15:00:00.000Z')")
      .bind(JSON.stringify({ segmentTitle: "A session", seriesTitle: "An evening", reach: "builders" })).run();
    const handBefore = await samplesForDeal(e, "tld_hand");
    const hd = (await e.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = 'tld_hand'").first())! as never;
    const { buildSamples, samplesPreviewLink } = await import("../src/worker/services/tlcSamples");
    expect((await buildSamples(e, hd, ev)).ok).toBe(true);
    expect((await reviseSamples(e, hd, ev, "Call it Something else", { writer: counting })).ok).toBe(false);
    expect(modelCalls).toBe(0);
    expect(await samplesPreviewLink(e, "tls_hand")).toBeNull();
    expect(await samplesForDeal(e, "tld_hand")).toEqual(handBefore);
    // An unknown or malformed token is a bare 404.
    for (const bad of ["0123456789abcdef0123456789abcdee", "x"]) expect((await openPreview(e, `https://os.joinwestpeek.com/api/tlc-pitch/samples/${bad}`)).status).toBe(404);
    const ok = await openPreview(e, url);
    expect(ok.headers.get("x-robots-tag")).toMatch(/noindex/);
    expect(ok.headers.get("cache-control")).toBe("no-store");
  });

  it("a yes with no samples offered is not read as a yes to samples, and a 'not now' never is", async () => {
    const e = docEnv();
    await deal("tld_nooffer", "Plain Co", "pat@plain.example");
    await take(e, "tld_nooffer", "Sure, sounds interesting", "n-1@plain.example");
    expect((await e.WP_OS_DB.prepare("SELECT samples_id FROM tlc_brand_reply WHERE deal_id = 'tld_nooffer'").first<{ samples_id: string | null }>())!.samples_id).toBeNull();
    await deal("tld_later", "Later Co", "pat@later.example");
    await sentDrip("tld_later", `Hi,\n\n${THREE_THINGS_OFFER}`);
    await take(e, "tld_later", "Not right now, maybe later in the year", "l-1@later.example");
    expect((await e.WP_OS_DB.prepare("SELECT samples_id FROM tlc_brand_reply WHERE deal_id = 'tld_later'").first<{ samples_id: string | null }>())!.samples_id).toBeNull();
  });

  it("they ask for a call: three open times from her calendar (never one she is busy for); they pick one; on her word it goes on her calendar, them invited", async () => {
    const { nyToUtc, slotWords } = await import("../src/shared/tlc/callSlots");
    const tue11 = nyToUtc(2026, 11, 10, 11).getTime();
    const busy = async () => ({ busy: [{ start: tue11, end: tue11 + 3_600_000 }], note: null });
    const made: Array<{ start: string; attendees: readonly string[] }> = [];
    const makeEvent = async (_e: Env, ev: { start: string; attendees: readonly string[] }) => { made.push(ev); return { id: "gcal_1" }; };
    await deal("tld_call", "Call Co", "kim@call.example");
    sends.length = 0;
    await take(env, "tld_call", "This looks great. Can we set up a call next week?", "c-1@call.example", { busy });
    const row = (await env.WP_OS_DB.prepare("SELECT offered_slots_json, draft_body, intent FROM tlc_brand_reply WHERE deal_id = 'tld_call'").first<{ offered_slots_json: string; draft_body: string; intent: string }>())!;
    const offered = JSON.parse(row.offered_slots_json) as string[];
    expect(offered.map(slotWords)).toEqual(["Tuesday 10 Nov, 2:00pm", "Wednesday 11 Nov, 11:00am", "Thursday 12 Nov, 11:00am"]);
    for (const x of offered) expect(row.draft_body).toContain(slotWords(x));
    expect(row.draft_body).not.toContain(THREE_THINGS_OFFER);
    const { sendReplyApprovals } = await import("../src/worker/services/tlcBrandReply");
    await sendReplyApprovals(env, MON);
    await approve(env, await refOf("tld_call"));
    expect(sends.some((x) => x.to.includes("call.example"))).toBe(true);
    expect(made).toHaveLength(0);
    // They pick Wednesday: agreed, drafted, and only on HER word does it go on the calendar.
    sends.length = 0;
    await take(env, "tld_call", "Wednesday works for us, thanks!", "c-2@call.example", { busy });
    const agreed = (await env.WP_OS_DB.prepare("SELECT agreed_slot, draft_body FROM tlc_brand_reply WHERE deal_id = 'tld_call' AND agreed_slot IS NOT NULL").first<{ agreed_slot: string; draft_body: string }>())!;
    expect(agreed.agreed_slot).toBe(offered[1]);
    expect(agreed.draft_body).toContain("Wednesday 11 Nov, 11:00am");
    await sendReplyApprovals(env, MON);
    expect(sends[0]!.text).toContain("Wednesday 11 Nov, 11:00am goes on your calendar and kim@call.example is invited");
    expect(made).toHaveLength(0);
    sends.length = 0;
    const out = await approve(env, await refOf("tld_call"), { makeEvent });
    expect(made).toEqual([expect.objectContaining({ start: offered[1], attendees: ["kim@call.example"] })]);
    expect(out.detail).toContain("is on your calendar, kim@call.example invited");
    expect((await env.WP_OS_DB.prepare("SELECT stage FROM tlc_deal WHERE id = 'tld_call'").first<{ stage: string }>())!.stage).toBe("CALL");
  });

  it("a proposal waiting on an older sheet design is made again and comes back as a new email (owner, 6 Nov 2026); approvals to the old email no longer count; a sheet that cannot be made leaves the draft as it was", async () => {
    const e = docEnv();
    const { refreshStaleSheets, sendReplyApprovals } = await import("../src/worker/services/tlcBrandReply");
    const { SHEET_VERSION, SHEET_CHANGE_WORDS } = await import("../src/shared/tlc/pitch");
    const render = { renderPdf: async () => ({ pdfBase64: Buffer.from("%PDF-1.4 /Type /Page a").toString("base64"), pageCount: 1 }) };
    await deal("tld_old", "Old Co", "ash@old.example");
    sends.length = 0;
    await take(e, "tld_old", "How much is this to do?", "o-1@old.example", { samples: render });
    await sendReplyApprovals(e, MON);
    const row = () => e.WP_OS_DB.prepare("SELECT id, state, notice_ref, approved_by_json, attachments_json FROM tlc_brand_reply WHERE deal_id = 'tld_old'").first<{ id: string; state: string; notice_ref: string | null; approved_by_json: string | null; attachments_json: string }>();
    const first = (await row())!;
    expect(first.state).toBe("NOTIFIED");
    // Made now: stamped with the current design, so nothing is made again.
    expect(JSON.parse(first.attachments_json)[0].sheet).toBe(SHEET_VERSION);
    expect(await refreshStaleSheets(e, MON, "west-peek", { samples: render })).toBe("");
    // The same draft as it stood before this design: its sheet carries no stamp.
    const oldFiles = JSON.parse(first.attachments_json).map((f: { key: string; name: string }) => ({ key: f.key, name: f.name }));
    await e.WP_OS_DB.prepare("UPDATE tlc_brand_reply SET attachments_json = ?2, inputs_json = ?3 WHERE id = ?1").bind(first.id, JSON.stringify(oldFiles), JSON.stringify({ fu_scooter_taylor: { approved: true, note: null } })).run();
    await scooterApproves(first.notice_ref!, MON, { samples: render });
    // The browser is busy: the draft stays exactly as it was, and says so for the next pass.
    expect(await refreshStaleSheets(e, MON, "west-peek", { samples: { renderPdf: async () => ({ pdfBase64: null, reason: "fixture browser busy" }) } })).toMatch(/^sheet not made yet \(tried next pass\): Old Co: /);
    expect((await row())!.notice_ref).toBe(first.notice_ref);
    expect(await refreshStaleSheets(e, MON, "west-peek", { samples: render })).toBe("sheet made again for Old Co");
    const redone = (await row())!;
    expect(redone).toMatchObject({ state: "DRAFTED", notice_ref: null, approved_by_json: null });
    // A yes given on the old sheet never counts for the new one.
    expect(await e.WP_OS_DB.prepare("SELECT inputs_json FROM tlc_brand_reply WHERE id = ?1").bind(first.id).first()).toEqual({ inputs_json: null });
    expect(JSON.parse(redone.attachments_json)).toEqual([expect.objectContaining({ name: "The Learning Club - Build Your Own AI Agent - partner levels - Old Co.pdf", sheet: SHEET_VERSION })]);
    expect(JSON.parse(redone.attachments_json)[0].key).not.toBe(oldFiles[0].key);
    sends.length = 0;
    await sendReplyApprovals(e, MON);
    const again = (await row())!;
    // One ref for the conversation's life (owner, 7 Nov 2026): the new email keeps it; the approvals given before it were cleared.
    expect(again.notice_ref).toBe(first.notice_ref);
    const remade = sends.find((x) => titleOf(x).startsWith("Old Co "))!;
    expect(remade.text.replace(/\s+/g, " ")).toContain(SHEET_CHANGE_WORDS);
    // The sheet is in the email itself, and round 1 carries the remade PDF too (owner, 16 Nov 2026: "what about the attachment").
    expect(remade.files).toEqual(["The Learning Club - Build Your Own AI Agent - partner levels - Old Co.pdf"]);
    expect(remade.text).toContain("THE SHEET THEY GET");
    // The sheet was made again after an email had gone out, so it is version 2, and a late yes to the v1 email approves nothing.
    const version = () => e.WP_OS_DB.prepare("SELECT version, inputs_json FROM tlc_brand_reply WHERE id = ?1").bind(first.id).first();
    expect(await version()).toEqual({ version: 2, inputs_json: null });
    expect(titleOf(remade)).toContain("· v2 ·");
    sends.length = 0;
    const late = await applyBrandReplyApproval(e, { fromHeader: `Her <${APPROVER}>`, authenticationResults: auth(APPROVER), subject: `Re: Old Co Partner one-pager · v1 · ready for your OK · ${first.notice_ref}`, body: `approved\n\nRef ${first.notice_ref}` }, { now: MON, drafter });
    expect(late.detail).toContain("your approval answered v1, and the draft is v2 now, so nothing was sent");
    expect(await version()).toEqual({ version: 2, inputs_json: null });
    expect(sends.filter((x) => x.to.includes("old.example"))).toHaveLength(0);
    // Version 2 comes to her again to approve.
    expect(sends.some((x) => titleOf(x).includes("· v2 ·"))).toBe(true);
    // Her "approved" to the OLD email (Scooter had approved it too) sends nothing: that email no longer stands.
    sends.length = 0;
    await applyBrandReplyApproval(e, { fromHeader: `Her <${APPROVER}>`, authenticationResults: auth(APPROVER), subject: `Re: Wynn · ${first.notice_ref}`, body: `approved\n\nRef ${first.notice_ref}` }, { now: MON, drafter });
    expect(sends.filter((x) => x.to.includes("old.example"))).toHaveLength(0);
    expect(await refreshStaleSheets(e, MON, "west-peek", { samples: render })).toBe("");
  });

  it("steps 4 and 5: after the samples, the proposal with the one-pager; the level they pick gets the agreement and invoice; her approved agrees the deal ONCE", async () => {
    const e = docEnv();
    const render = { renderPdf: async () => ({ pdfBase64: Buffer.from("%PDF-1.4 /Type /Page a").toString("base64"), pageCount: 1 }) };
    await deal("tld_flow", "Flow Co", "ash@flow.example");
    await e.WP_OS_DB.prepare("INSERT INTO tlc_samples (id, deal_id, input_json, state, sent_at) VALUES ('tls_flow', 'tld_flow', ?1, 'SENT', '2026-11-06T15:00:00.000Z')")
      .bind(JSON.stringify({ segmentTitle: "Making it remember", seriesTitle: "Memory night", reach: "founders building agents" })).run();
    sends.length = 0;
    await take(e, "tld_flow", "Love the samples, a couple of notes: we'd want developers in the room.", "f-1@flow.example", { samples: render });
    const p = (await e.WP_OS_DB.prepare("SELECT kind, draft_body, attachments_json FROM tlc_brand_reply WHERE deal_id = 'tld_flow'").first<{ kind: string; draft_body: string; attachments_json: string }>())!;
    expect(p.kind).toBe("PROPOSAL");
    // The same levels as Flow Co's own sheet, every price per event, lowest first; no Title (not marked large), no in-kind (not a product).
    // A short email that introduces the one-pager (owner, 16 Nov 2026); the prices are on the one-pager, never in the words.
    expect(p.draft_body).toMatch(/one-pager that lays out a sample event we are planning/);
    expect(p.draft_body).not.toMatch(/\$\s?\d|benefit most|Title partner|Product partner/);
    expect(JSON.parse(p.attachments_json)).toEqual([expect.objectContaining({ name: "The Learning Club - Build Your Own AI Agent - partner levels - Flow Co.pdf" })]);
    const { sendReplyApprovals } = await import("../src/worker/services/tlcBrandReply");
    await sendReplyApprovals(e, MON);
    const proposal = sends.find((x) => titleOf(x).startsWith("Flow Co Partner one-pager · v1"))!;
    // Round 1 carries the one-pager's PDF (owner, 16 Nov 2026: "what about the attachment"). Her approval moves it to both partners.
    expect(proposal.files).toEqual(["The Learning Club - Build Your Own AI Agent - partner levels - Flow Co.pdf"]);
    expect(proposal.text).toContain("it goes to you and Scooter for both of you to approve");
    // The PDF is made now, from the approved version (owner, 7 Nov 2026).
    await approve(e, await refOf("tld_flow"), { samples: render });
    expect(sends.filter((x) => x.to.includes("flow.example"))).toHaveLength(1);
    // They pick a level: the confirmation, with a one-page agreement and the invoice, for her approval.
    sends.length = 0;
    await take(e, "tld_flow", "Let's go with the Title sponsor.", "f-2@flow.example", { samples: render });
    const c = (await e.WP_OS_DB.prepare("SELECT kind, tier, draft_body, attachments_json FROM tlc_brand_reply WHERE deal_id = 'tld_flow' AND kind = 'CONFIRM'").first<{ kind: string; tier: string; draft_body: string; attachments_json: string }>())!;
    expect(c.tier).toBe("TITLE");
    expect(c.draft_body).toContain("we're thrilled to have Flow Co as Title sponsor. Attached are a one-page agreement and the invoice.");
    expect((JSON.parse(c.attachments_json) as Array<{ name: string }>).map((f) => f.name)).toEqual(["The Learning Club - Flow Co - agreement.pdf", "The Learning Club - Flow Co - invoice.pdf"]);
    await sendReplyApprovals(e, MON);
    expect(sends.find((x) => titleOf(x).startsWith("Flow Co Agreement"))!.files).toEqual(["The Learning Club - Flow Co - agreement.pdf", "The Learning Club - Flow Co - invoice.pdf"]);
    expect((await e.WP_OS_DB.prepare("SELECT stage FROM tlc_deal WHERE id = 'tld_flow'").first<{ stage: string }>())!.stage).toBe("PITCHED");
    sends.length = 0;
    const ref = await refOf("tld_flow");
    await approve(e, ref);
    const toBrand = sends.filter((x) => x.to.includes("flow.example"));
    expect(toBrand).toHaveLength(1);
    expect(toBrand[0]!.text).toContain("Flow Co - agreement.pdf");
    expect(await e.WP_OS_DB.prepare("SELECT stage, tier, cash_offer_usd FROM tlc_deal WHERE id = 'tld_flow'").first()).toEqual({ stage: "AGREED", tier: "TITLE", cash_offer_usd: 4321 });
    sends.length = 0;
    await approve(e, ref);
    expect(sends.filter((x) => x.to.includes("flow.example"))).toHaveLength(0);
  });

  it("a sponsorship-fee ask, or her note asking for the pricing sheet, gets the partner one-pager attached to a short email (Notion, 16 Nov 2026)", async () => {
    const e = docEnv();
    const render = { renderPdf: async () => ({ pdfBase64: Buffer.from("%PDF-1.4 /Type /Page a").toString("base64"), pageCount: 1 }) };
    const kyle = "Could you send a short overview of what you'd want from us as a founding partner, including any sponsorship fee, hands-on support, or other commitments?";
    // Their words ask the fee: straight to the one-pager.
    await deal("tld_fee", "Fee Co", "partners@fee.example");
    await take(e, "tld_fee", kyle, "fee-1@fee.example", { samples: render });
    expect(await e.WP_OS_DB.prepare("SELECT kind FROM tlc_brand_reply WHERE deal_id = 'tld_fee'").first()).toEqual({ kind: "PROPOSAL" });
    // An answer already drafted, and her note asks for the sheet: rewriting the words cannot do that; it becomes the one-pager.
    await deal("tld_sheet", "Sheet Co", "partners@sheet.example");
    await e.WP_OS_DB.prepare("UPDATE tlc_deal SET category = 'Workspace', people_json = ?1 WHERE id = 'tld_sheet'").bind(JSON.stringify({ "partners@sheet.example": { name: "Kyle", role: "Startups" } })).run();
    await take(e, "tld_sheet", "Thanks for thinking of us! Who would be in the room?", "sh-1@sheet.example", { samples: render });
    expect(await e.WP_OS_DB.prepare("SELECT kind FROM tlc_brand_reply WHERE deal_id = 'tld_sheet'").first()).toEqual({ kind: "ANSWER" });
    const { sendReplyApprovals } = await import("../src/worker/services/tlcBrandReply");
    await sendReplyApprovals(e, MON);
    const ref = await refOf("tld_sheet");
    sends.length = 0;
    await applyBrandReplyApproval(e, { fromHeader: `Her <${APPROVER}>`, authenticationResults: auth(APPROVER), subject: `Re: Wynn · ${ref}`, body: `They asked for a pricing sheet: remix the one sent to pinecone. This needs to be a 1 pager attached to an email.\n\nRef ${ref}` }, { now: MON, drafter, samples: render });
    const r = (await e.WP_OS_DB.prepare("SELECT kind, draft_body, attachments_json, changes_json, version FROM tlc_brand_reply WHERE deal_id = 'tld_sheet'").first<{ kind: string; draft_body: string; attachments_json: string; changes_json: string; version: number }>())!;
    expect(r.kind).toBe("PROPOSAL");
    expect(JSON.parse(r.attachments_json)).toEqual([expect.objectContaining({ name: "The Learning Club - Build Your Own AI Agent - partner levels - Sheet Co.pdf" })]);
    expect(r.draft_body).toMatch(/^Hi Kyle,\n\nThank you for your note\. Here is a one-pager that lays out a sample event we are planning/);
    expect(r.draft_body).not.toMatch(/\$\s?\d/);
    expect(JSON.parse(r.changes_json)).toEqual([expect.objectContaining({ who: "Sequoia", done: expect.stringMatching(/partner one-pager/) })]);
    // Round 1 goes to her alone, the PDF attached, named as the one-pager; nothing to the brand.
    const mail = sends.find((x) => titleOf(x).startsWith("Sheet Co Partner one-pager · v2 · ready for your OK · "))!;
    expect(mail.subject.endsWith(ref)).toBe(true);
    expect(mail.files).toEqual(["The Learning Club - Build Your Own AI Agent - partner levels - Sheet Co.pdf"]);
    expect(mail.cc ?? "").not.toMatch(/scooter/i);
    expect(sends.filter((x) => x.to.includes("sheet.example"))).toHaveLength(0);
  });

  it("does this need a reply? A pass-along or reviewing reply gets no draft and no sequence step; a reply that asks gets one", async () => {
    // Owner, 2 Nov 2026: "Every email doesn't need a fucking reply - this latest email from Mike pinecone doesn't need
    // a reply they are reviewing the materials i sent". The first decision, before any draft or model call.
    expect(noReplyNeeded("I'm forwarding this information along to the right team at our office. They'll be in touch.")).toBe("PASSED_ON");
    expect(noReplyNeeded("Thanks, Sequoia. I'm looping @Ari Vale <ari@loop.example> back in.")).toBe("PASSED_ON");
    expect(noReplyNeeded("Thanks for sending these over. We're reviewing the materials and will get back to you.")).toBe("REVIEWING");
    expect(noReplyNeeded("Thanks!")).toBe("NO_ASK");
    // Negative: anything that asks for or invites something is answered.
    expect(noReplyNeeded("What do you have in mind?")).toBeNull();
    expect(noReplyNeeded("I've looped in our VP of Marketing. Please do send over the materials.")).toBeNull();
    expect(noReplyNeeded("Sounds great, we'd love to be part of it.")).toBeNull();
    expect(classifyBrandReply({ subject: "Re: x", text: "I've looped in our VP of Marketing. Please do send over the materials." }, MON)).toEqual({ kind: "REPLY", intent: "YES" });

    const e = docEnv();
    const asked: string[] = [];
    const pushy: ReplyDrafter = async (_e, _a, i) => { asked.push(i.intent); return { ok: true, body: `Hi,\n\nThanks! ${THREE_THINGS_OFFER}`, detail: "ok" }; };
    const drafts = async (dealId: string) => (await e.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM tlc_brand_reply WHERE deal_id = ?1 AND state <> 'CLOSED'").bind(dealId).first<{ n: number }>())!.n;
    await deal("tld_fwd", "Forward Co", "kai@forward.example");
    expect(await take(e, "tld_fwd", `Hi Sequoia,\n\nThanks so much for thinking of us! I'm forwarding this information along to the right team at our office. They'll be in touch if this sounds like something we can be a part of at this time.${QUOTED}`, "w-1@forward.example", { drafter: pushy })).toBe("WAITING");
    expect(await drafts("tld_fwd")).toBe(0);
    expect(asked).toEqual([]);
    expect(await e.WP_OS_DB.prepare("SELECT stop_reason, next_send_at, waiting_since IS NOT NULL AS waiting FROM tlc_deal WHERE id = 'tld_fwd'").first()).toEqual({ stop_reason: "REPLIED", next_send_at: null, waiting: 1 });
    // No sequence step either: the next drip pass files nothing for that thread, and no approval email lists it.
    await runDrip(e, new Date(MON.getTime() + 10 * 86_400_000), "west-peek", { drafter: pushy, mailbox: null });
    expect((await e.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM tlc_drip_message WHERE deal_id = 'tld_fwd'").first<{ n: number }>())!.n).toBe(0);
    expect(await drafts("tld_fwd")).toBe(0);
    // After the samples went, "reviewing" and "looping our VP back in" need nothing from us either.
    await deal("tld_loop", "Loop Co", "mo@loop.example");
    await e.WP_OS_DB.prepare("INSERT INTO tlc_samples (id, deal_id, input_json, state, sent_at) VALUES ('tls_loop', 'tld_loop', ?1, 'SENT', '2026-11-06T15:00:00.000Z')").bind(JSON.stringify({ segmentTitle: "Making it remember" })).run();
    expect(await take(e, "tld_loop", "Thanks, Sequoia. I'm looping @Ari Vale <ari@loop.example> back in.", "w-2@loop.example", { drafter: pushy })).toBe("WAITING");
    expect(await take(e, "tld_loop", "Thanks for these. We're reviewing the materials and will get back to you.", "w-3@loop.example", { drafter: pushy })).toBe("WAITING");
    expect(await drafts("tld_loop")).toBe(0);
    expect(asked).toEqual([]);
    // Negative proof: when they write again with a question, Wynn drafts, and the deal is no longer waiting.
    expect(await take(e, "tld_loop", "Aaron here. What would the evening look like for us?", "w-4@loop.example", { drafter: pushy })).toBe("DRAFTED");
    expect(await drafts("tld_loop")).toBe(1);
    expect(await e.WP_OS_DB.prepare("SELECT waiting_since FROM tlc_deal WHERE id = 'tld_loop'").first()).toEqual({ waiting_since: null });
  });

  it("reply-all: a person the brand newly cc'd stays on the answer, shown to her as To and Cc, and is on the sent email", async () => {
    const e = docEnv();
    await deal("tld_cc", "Copy Co", "mike@copy.example");
    const raw = (cc: string) => [
      "From: Mike Example <mike@copy.example>", "To: Sequoia Taylor <sequoia@westpeek.ventures>", ...(cc ? [`Cc: ${cc}`] : []), "Subject: Re: x", "Message-ID: <c-1@copy.example>", "",
      "Hi Sequoia, I've looped in Aaron, our VP of Marketing. What would the evening look like for us?",
    ].join("\r\n");
    expect(await take(e, "tld_cc", raw("Aaron Example <aaron@copy.example>, os@joinwestpeek.com"), "c-1@copy.example", { drafter: async () => ({ ok: true, body: "Hi Mike,\n\nThank you.", detail: "ok" }) })).toBe("DRAFTED");
    expect(await e.WP_OS_DB.prepare("SELECT send_to, send_cc_json FROM tlc_brand_reply WHERE deal_id = 'tld_cc'").first()).toEqual({ send_to: "mike@copy.example", send_cc_json: JSON.stringify(["aaron@copy.example"]) });
    sends.length = 0;
    await processBrandReplies(e, MON, "west-peek", { mailbox: null });
    const notice = sends.find((x) => titleOf(x).startsWith("Copy Co "))!;
    expect(notice.text).toContain("To: mike@copy.example\nCc: aaron@copy.example");
    sends.length = 0;
    await approve(e, await refOf("tld_cc"));
    const out = sends.filter((x) => x.to.includes("copy.example"));
    expect(out).toHaveLength(1);
    expect(out[0]!.cc).toBe("aaron@copy.example");
    // Negative: with nobody else on their message, nobody is copied.
    await deal("tld_cc2", "Solo Co", "lee@solo.example");
    await take(e, "tld_cc2", raw("").replace(/mike@copy\.example/g, "lee@solo.example").replace("c-1@copy", "c-2@solo"), "c-2@solo.example", { drafter: async () => ({ ok: true, body: "Hi Lee,\n\nThank you.", detail: "ok" }) });
    expect(await e.WP_OS_DB.prepare("SELECT send_to, send_cc_json FROM tlc_brand_reply WHERE deal_id = 'tld_cc2'").first()).toEqual({ send_to: "lee@solo.example", send_cc_json: null });
  });

  it("a time they proposed is accepted when she is free, and never when she is busy", async () => {
    const { nyToUtc } = await import("../src/shared/tlc/callSlots");
    const thu = nyToUtc(2026, 11, 12, 14, 30).getTime();
    await deal("tld_prop", "Prop Co", "lee@prop.example");
    await take(env, "tld_prop", "Could we do a quick call Thursday at 2:30pm?", "p-1@prop.example", { busy: async () => ({ busy: [], note: null }) });
    expect((await env.WP_OS_DB.prepare("SELECT agreed_slot FROM tlc_brand_reply WHERE deal_id = 'tld_prop'").first<{ agreed_slot: string }>())!.agreed_slot).toBe(new Date(thu).toISOString());
    await deal("tld_busy", "Busy Co", "lee@busy.example");
    await take(env, "tld_busy", "Could we do a quick call Thursday at 2:30pm?", "b-1@busy.example", { busy: async () => ({ busy: [{ start: thu - 600_000, end: thu + 3_600_000 }], note: null }) });
    const r = (await env.WP_OS_DB.prepare("SELECT agreed_slot, offered_slots_json FROM tlc_brand_reply WHERE deal_id = 'tld_busy'").first<{ agreed_slot: string | null; offered_slots_json: string }>())!;
    expect(r.agreed_slot).toBeNull();
    expect((JSON.parse(r.offered_slots_json) as string[]).includes(new Date(thu).toISOString())).toBe(false);
  });
});

describe("brand colleagues and the approval boundary", () => {
  /*
   * THE PINECONE CASE, WITH A FAKE BRAND (4 Nov 2026). The contact looped in his VP, who answered on the same thread from
   * another address at the brand: "How much is this to do?". Before: her inbox was searched only for the contact's
   * address, so nothing was drafted and the deal stalled. Now the brand's whole domain is read, the price question goes
   * straight to step 4 (the proposal, with the sheet made for this brand), and it waits for her approval: nothing is sent
   * to the brand.
   */
  it("a colleague at the brand's domain asks the price on our thread: the proposal with its own sheet waits for her; nothing goes to the brand", async () => {
    const e = { ...env, WP_OS_DOCUMENTS: t.docs } as Env;
    const sheets: string[] = [];
    const samples = { renderPdf: async (html: string) => { sheets.push(html); return { pdfBase64: Buffer.from("%PDF-1.4 /Type /Page a").toString("base64"), pageCount: 1, reason: "" }; } };
    await deal("tld_colleague", "Brand Co", "mike@brand.example");
    await e.WP_OS_DB.prepare("UPDATE tlc_deal SET category = 'Vector database' WHERE id = 'tld_colleague'").run();
    const vp = { from: "VP <vp@brand.example>", messageId: "<vp-question@brand.example>", threadId: "brand-thread", subject: "Re: Brand Co + a small room in New York", text: "From: VP <vp@brand.example>\r\nTo: sequoia@westpeek.ventures\r\nCc: mike@brand.example\r\nMessage-ID: <vp-question@brand.example>\r\n\r\nHow much is this to do?", receivedAt: MORNING.toISOString() };
    const queries: string[] = [];
    // The mailbox answers like Gmail would: the VP's message matches a search that names the brand's domain.
    const mailbox = vi.fn(async (_e: Env, q: string) => { queries.push(q); return /brand\.example/.test(q) || /in:inbox/.test(q) ? [vp] : []; });
    expect(await processBrandReplies(e, MORNING, "west-peek", { drafter, mailbox, samples })).toContain("1 drafted");
    expect(queries[0]).toMatch(/^from:\(.*\bbrand\.example\b.*\) after:\d+$/);
    const r = (await e.WP_OS_DB.prepare("SELECT state, kind, send_to, send_cc_json, draft_body, attachments_json FROM tlc_brand_reply WHERE deal_id = 'tld_colleague'").first<{ state: string; kind: string; send_to: string; send_cc_json: string; draft_body: string; attachments_json: string }>())!;
    // Reply-all to the VP's message, the contact copied; a draft in her approval email, never sent.
    expect(r).toMatchObject({ state: "NOTIFIED", kind: "PROPOSAL", send_to: "vp@brand.example", send_cc_json: '["mike@brand.example"]' });
    expect(r.draft_body).toContain("Here is a one-pager that lays out a sample event we are planning");
    expect(JSON.parse(r.attachments_json)).toEqual([expect.objectContaining({ name: "The Learning Club - Build Your Own AI Agent - partner levels - Brand Co.pdf" })]);
    // The sheet attached is Brand Co's own: software, so no in-kind level; not marked large, so no Title.
    const sheet = sheets.at(-1)!;
    expect(sheet).toContain("<h1>Build Your Own AI Agent, with Brand Co</h1>");
    expect(sheet).toContain("Brand Co is the vector database every guest uses in the hands-on hour, with a starter account set up in the room");
    expect(sheet).not.toMatch(/Product partner|in kind|Title partner/);
    expect(sends.filter((x) => titleOf(x).startsWith("Brand Co "))).toHaveLength(1);
    expect(sends[0]!.to).toBe("sequoia@westpeek.ventures");
    expect(sends.some((x) => x.to.includes("brand.example"))).toBe(false);
    // Seen once: the next pass drafts nothing and sends nothing.
    expect(await processBrandReplies(e, MORNING, "west-peek", { drafter, mailbox, samples })).toContain("0 drafted");
    expect(sends.filter((x) => titleOf(x).startsWith("Brand Co "))).toHaveLength(1);
  });

  it("a stranger at an unrelated domain, or at a free-mail address not on our thread, is not taken", async () => {
    await deal("tld_quiet", "Quiet Co", "jo@quiet.example");
    const stray = (from: string, mid: string) => ({ from, messageId: `<${mid}>`, subject: "Re: Quiet Co + a small room in New York", text: `From: ${from}\r\nTo: sequoia@westpeek.ventures\r\n\r\nHow much is this to do?`, receivedAt: MORNING.toISOString() });
    const mailbox = vi.fn(async () => [stray("x@unrelated.example", "u-1@unrelated.example"), stray("someone@gmail.com", "g-1@gmail.example"), stray("someone@proton.me", "p-1@proton.example")]);
    expect(await processBrandReplies(env, MORNING, "west-peek", { drafter, mailbox })).toContain("0 drafted");
    expect(await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM tlc_brand_reply WHERE deal_id = 'tld_quiet'").first<{ n: number }>()).toEqual({ n: 0 });
    expect(sends).toHaveLength(0);
  });

  it("matches sent Gmail and RFC threads across domains, but rejects unrelated and free-mail strangers", async () => {
    const { dealsForSender } = await import("../src/worker/services/tlcBrandReply");
    await deal("tld_thread", "Thread Co", "jordan@thread.example");
    await env.WP_OS_DB.prepare("INSERT INTO external_effect_request (id,effect_type,destination,payload_json,requested_by_type,requested_by_id,gmail_thread_id,rfc_message_id) VALUES ('eer_thread','email.send','jordan@thread.example','{}','AI','aie_wynn','sent-thread','sent@thread.example')").run();
    await env.WP_OS_DB.prepare("INSERT INTO tlc_drip_message (id,deal_id,step,subject,body,state,effect_request_id) VALUES ('tdm_thread','tld_thread',0,'Thread','Hi','SENT','eer_thread')").run();
    for (const domain of ["unrelated.example", "gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com", "aol.com", "proton.me"]) {
      expect(await dealsForSender(env, `stranger@${domain}`)).toEqual([]);
    }
    expect((await dealsForSender(env, "other@gmail.com", { threadId: "sent-thread" })).map((d) => d.id)).toEqual(["tld_thread"]);
    expect((await dealsForSender(env, "other@agency.example", { text: "References: <older@example.test>\r\n <sent@thread.example>\r\n\r\nHow much?" })).map((d) => d.id)).toEqual(["tld_thread"]);
    expect((await dealsForSender(env, "colleague@thread.example")).map((d) => d.id)).toEqual(["tld_thread"]);
    expect(await recordBrandReplyText(env, { from: "other@agency.example", subject: "Re: Thread", text: "From: other@agency.example\r\nTo: sequoia@westpeek.ventures\r\nCc: jordan@thread.example\r\nIn-Reply-To: <sent@thread.example>\r\n\r\nWhat kind of people will be in the room?", messageId: "agency-question@example.test", now: MORNING })).toEqual({ matched: 1, stop: "REPLIED" });
    expect(await env.WP_OS_DB.prepare("SELECT state, send_to FROM tlc_brand_reply WHERE deal_id = 'tld_thread'").first()).toEqual({ state: "NOTIFIED", send_to: "other@agency.example" });
    expect(sends).toHaveLength(1);
    expect(sends[0]!.to).toBe("sequoia@westpeek.ventures");
  });

  it("a follow-up gets no pass at the executor's owner check: her yes or the hands-off answer rule, nothing else (24 Dec 2026)", async () => {
    const { executeExternalEffect } = await import("../src/worker/effects/executor");
    const { requestApproval, decideApproval } = await import("../src/worker/services/approvals");
    const { actorForFirmUser } = await import("../src/worker/services/authorize");
    const { approvedFor } = await import("../src/worker/services/learningClub");
    const actor = { type: "AI" as const, aiEmployeeId: "aie_wynn", roles: [], firmScopes: ["west-peek"] };
    await deal("tld_door", "Door Co", "jordan@door.example");
    await env.WP_OS_DB.prepare("INSERT INTO external_effect_request (id,effect_type,destination,payload_json,requested_by_type,requested_by_id,outside_job) VALUES ('eer_door','email.send','jordan@door.example',?1,'AI','aie_wynn','tlc_brand_sales')").bind(JSON.stringify({ subject: "Re: a room", text: "Hi again" })).run();
    const card = await requestApproval(env, actor, { action_key: "effect.email.send", object_type: "external_effect_request", object_id: "eer_door", title: "Follow-up", summary: "Hi again", payload: {}, submit: true });
    await decideApproval(env, (await actorForFirmUser(env, "fu_scooter_taylor"))!, card.id, "approved", "Another partner approved");
    await env.WP_OS_DB.prepare("INSERT INTO tlc_drip_message (id,deal_id,step,subject,body,state,effect_request_id,approval_card_id) VALUES ('tdm_door','tld_door',1,'Follow-up','Hi again','AWAITING_APPROVAL','eer_door',?1)").bind(card.id).run();
    sendGuard.passes = true;
    try {
      await expect(executeExternalEffect(approvedFor(env, card.id, "jordan@door.example"), actor, "eer_door", card.id)).rejects.toThrow("TLC_BRAND_OWNER_APPROVAL_REQUIRED");
    } finally { sendGuard.passes = false; }
    expect(sends).toHaveLength(0);
  });

  it("refuses an unapproved brand email at the executor (named stop, nothing sent); a follow-up never goes, and an answer goes only on the brand's thread", async () => {
    const { executeExternalEffect } = await import("../src/worker/effects/executor");
    const { requestApproval, decideApproval } = await import("../src/worker/services/approvals");
    const { actorForFirmUser } = await import("../src/worker/services/authorize");
    const { approvedFor } = await import("../src/worker/services/learningClub");
    const actor = { type: "AI" as const, aiEmployeeId: "aie_wynn", roles: [], firmScopes: ["west-peek"] };
    await env.WP_OS_DB.prepare("INSERT INTO external_effect_request (id,effect_type,destination,payload_json,requested_by_type,requested_by_id,outside_job) VALUES ('eer_guard','email.send','jordan@thread.example',?1,'AI','aie_wynn','tlc_brand_sales')").bind(JSON.stringify({ subject: "Follow-up", text: "Hi again" })).run();
    await expect(executeExternalEffect(env, actor, "eer_guard", undefined)).rejects.toThrow();
    expect(sends).toHaveLength(0);
    const card = await requestApproval(env, actor, { action_key: "effect.email.send", object_type: "external_effect_request", object_id: "eer_guard", title: "Follow-up", summary: "Hi again", payload: {}, submit: true });
    await decideApproval(env, (await actorForFirmUser(env, "fu_scooter_taylor"))!, card.id, "approved", "Another partner approved");
    await expect(executeExternalEffect(approvedFor(env, card.id, "jordan@thread.example"), actor, "eer_guard", card.id)).rejects.toThrow("TLC_BRAND_OWNER_APPROVAL_REQUIRED");
    expect(sends).toHaveLength(0);
    await env.WP_OS_DB.prepare("INSERT INTO tlc_drip_message (id,deal_id,step,subject,body,state,effect_request_id,approval_card_id) VALUES ('tdm_guard','tld_thread',1,'Follow-up','Hi again','AWAITING_APPROVAL','eer_guard',?1)").bind(card.id).run();
    // FOLLOW-UPS ARE RETIRED (owner, 24 Dec 2026): a follow-up does not go, whoever approved its card.
    await expect(executeExternalEffect(approvedFor(env, card.id, "jordan@thread.example"), actor, "eer_guard", card.id)).rejects.toThrow("follow-ups are off");
    expect(sends).toHaveLength(0);
    // WYNN NEVER DROPS THE THREAD (owner, 13 Nov 2026): an answer she approved that is not a reply on the brand's conversation is refused.
    const hers = async (id: string, payload: Record<string, string>) => {
      await env.WP_OS_DB.prepare("INSERT INTO external_effect_request (id,effect_type,destination,payload_json,requested_by_type,requested_by_id,outside_job) VALUES (?1,'email.send','jordan@thread.example',?2,'AI','aie_wynn','tlc_brand_sales')").bind(id, JSON.stringify(payload)).run();
      const made = await requestApproval(env, actor, { action_key: "effect.email.send", object_type: "external_effect_request", object_id: id, title: "Answer", summary: "Hi again", payload: {}, submit: true });
      await decideApproval(env, (await actorForFirmUser(env, "fu_sequoia_taylor"))!, made.id, "approved", "approved");
      return made.id;
    };
    const bare = await hers("eer_guard_bare", { subject: "Answer", text: "Hi again" });
    await expect(executeExternalEffect(approvedFor(env, bare, "jordan@thread.example"), actor, "eer_guard_bare", bare)).rejects.toThrow("TLC_BRAND_THREAD_REQUIRED");
    expect(sends).toHaveLength(0);
    // The same answer as a reply on the conversation (Gmail's thread and the Message-ID it answers) sends.
    const threaded = await hers("eer_guard_threaded", { subject: "Re: First", text: "Hi again", gmail_thread_id: "thread1", in_reply_to: "first@mail.example" });
    await executeExternalEffect(approvedFor(env, threaded, "jordan@thread.example"), actor, "eer_guard_threaded", threaded);
    expect(sends).toHaveLength(1);
    expect(sends[0]!.to).toBe("jordan@thread.example");
    expect(sends[0]!.inReplyTo).toBe("<first@mail.example>");
  });
});

describe("a bare no is an opt-out only when it is the whole reply", () => {
  const read = (text: string) => classifyBrandReply({ subject: "Re: x", text }, new Date("2027-01-06T15:00:00Z"));
  it("the one word, with or without a signature under it", () => {
    for (const text of ["no", "No.", "No!\n\n--\nPat Example\nHead of Marketing", "No\n\nSent from my iPhone", "no\n\nThanks,\nPat", "No.\n\nPat Example"]) {
      expect(read(text), JSON.stringify(text)).toEqual({ kind: "NO", unsubscribe: true });
    }
  });
  it("a name right under it makes the rest a signature, with no sign-off needed", () => {
    for (const text of [
      "No.\n\nJane Doe\nMarketing Director, Acme\n555 0100",
      "No.\n\nJane Doe\nSenior Director of Developer Marketing\nand Community Partnerships\nAcme\n555 0100",
      "No\n\nJane Doe\nacme.example/?ref=sig",
    ]) {
      expect(read(text), JSON.stringify(text)).toEqual({ kind: "NO", unsubscribe: true });
    }
  });
  it("a question under the name is not a signature", () => {
    expect(read("No\n\nJane Doe\nWhat does it cost?")).not.toEqual({ kind: "NO", unsubscribe: true });
  });
  it("not when anything more follows it", () => {
    for (const text of ["No\nbut send me the price", "No.\n\nWe never say that here, what does it cost?", "No\nSend details"]) {
      expect(read(text), JSON.stringify(text)).not.toEqual({ kind: "NO", unsubscribe: true });
    }
  });
});
