/**
 * THE PLAN'S REPLIES AND THE ONE-PAGE SHEET. A reply on the plan is held for Wren with no answer written, so nothing
 * goes to the brand. The send door refuses an empty answer, any file but the sheet, a first answer without the sheet,
 * and everything while the agreement does not say what the sheet says. Every brand, word and price here is made up.
 */
import { contactsAreChecked } from "./helpers/namedContacts";
import { inboundRead } from "./helpers/aiShapes";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { gmailReadStub } from "./helpers/gmailMailbox";
import type { Env } from "../src/worker/env";

/** The pins of the real sheet are of private words, so these are of made-up ones. The agreement's pin stays real. */
const made = vi.hoisted(() => ({
  PROTECTED: "Your money is protected: if the evening is not held you get it all back.",
  PAY: "You sign the agreement, get an invoice and a W-9, and are confirmed when payment arrives.",
  REFUND: "If the evening is not held, every dollar comes back to you.",
  pins: {} as { agreement: string; protected: string; pay: string; refundAnswer: string },
}));
vi.mock("../src/shared/tlc/sheetPins", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/shared/tlc/sheetPins")>();
  const { createHash } = await import("node:crypto");
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  Object.assign(made.pins, { agreement: real.SHEET_PINS.agreement, protected: hash(made.PROTECTED), pay: hash(made.PAY), refundAnswer: hash(made.REFUND) });
  return { ...real, SHEET_PINS: made.pins };
});

import { decideBrandReplyInApp, listReplyQueue, sendReplyApprovals, takeBrandReply, type BrandReplyDeps } from "../src/worker/services/tlcBrandReply";
import { makeSheet, NO_SHEET, NOT_WRITTEN, planSendRefusal, WAITING_FOR_WREN } from "../src/worker/services/tlcPlanReply";
import { sendApprovalReminders } from "../src/worker/services/tlcApprovalReminder";
import { SHEET_LOCK_REASON } from "../src/shared/tlc/sheetPins";
import { sheetLockRefusal, sheetRefusal } from "../src/shared/tlc/sponsorSheet";
import { BRAND_MAILING_ADDRESS } from "../src/shared/tlc/brandFooter";
import { sponsorshipAgreement } from "../src/shared/tlc/learningClub";

const SHE = "fu_sequoia_taylor";
const HE = "fu_scooter_taylor";
const PRICE = 1000;
const ANSWERS: Record<string, string> = {
  ANS_MORE: "Here is more about the made-up evening.",
  ANS_WHEN: "The made-up evening is in the spring, and we have it handled.",
  ANS_PRICE: "The made-up level is $1,000 for the evening.",
  ANS_DONE_BEFORE: "We have run made-up evenings.",
  ANS_NO_HAPPEN: made.REFUND,
  ANS_YES: "Wonderful, here is what happens next.",
  ANS_TWO_SOLD: "Both made-up evenings are taken.",
};
const sheetWords = (brand: string, extra = "") => [
  "The made-up sponsor sheet",
  `For ${brand}`,
  "",
  "Twenty-five founders use your product in one evening.",
  "",
  "What you get",
  "- A made-up table",
  `- One level: $1,000 for the evening`,
  "",
  made.PROTECTED,
  made.PAY,
  ...(extra ? ["", extra] : []),
  "",
  "Reply to this email with any question.",
  "",
  "A made-up signature",
].join("\n");

let t: TestDb;
let env: Env;
const sends: { to: string; subject: string; text: string; raw: string }[] = [];
const SERVICE_ACCOUNT = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const sql = (q: string, ...v: unknown[]) => t.db.prepare(q).bind(...v);
const set = (key: string, value: string) => sql("INSERT INTO tlc_setting (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value).run();

beforeAll(async () => {
  t = await createTestDb();
  env = {
    ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs } as Partial<Env>),
    RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT,
  } as Env;
  await contactsAreChecked(t.db);
  const mailbox = gmailReadStub({ sentMail: true });
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const read = mailbox(String(url));
    if (read) return read;
    const u = String(url);
    if (u.startsWith("https://api.neverbounce.com/")) return new Response(JSON.stringify({ status: "success", result: "valid" }), { status: 200 });
    if (u === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
    if (u.includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; cc?: string | string[]; bcc?: string | string[]; subject: string; text: string };
      sends.push({ to: [b.to, b.cc ?? [], b.bcc ?? []].flat().join(","), subject: b.subject, text: b.text, raw: String(init?.body) });
      return new Response(JSON.stringify({ id: `re_${sends.length}` }), { status: 200 });
    }
    if (u.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages/send")) {
      const raw = Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString();
      const to = [...raw.matchAll(/^(?:To|Cc|Bcc): (.*)$/gm)].map((m) => m[1]).join(",");
      sends.push({ to, subject: /^Subject: (.*)$/m.exec(raw)?.[1] ?? "", text: raw, raw });
      return new Response(JSON.stringify({ id: `gm_${sends.length}`, threadId: "th_1" }), { status: 200 });
    }
    if (u.startsWith("https://gmail.googleapis.com/")) return new Response(JSON.stringify({ id: "gm_x", threadId: "th_1", payload: { headers: [{ name: "Message-ID", value: "<m@x>" }] } }), { status: 200 });
    return new Response("{}", { status: 200 });
  });
  for (const [id, email, name] of [[SHE, "sequoia@westpeek.ventures", "Sequoia Taylor"], [HE, "scooter@westpeek.ventures", "Scooter Taylor"]]) {
    await sql("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES (?1, ?2, ?3, 'ACTIVE')", id, email, name).run();
  }
  await sql("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token, switch_deadline, go_no_go_date) VALUES ('tlc_2027-03', '2027-03', '2027-03-18', 'EVENING', 'Building with AI', 'a made-up angle', 'TOPIC_READY', '[]', ?1, '2027-02-01', '2027-02-15')", "202703".padEnd(32, "c")).run();
  await set("brand_send", "on");
  await set("sponsor_plan", JSON.stringify({ price_usd: PRICE, keep_usd: 100 }));
  await sql("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')").run();
});
beforeEach(() => {
  sends.length = 0;
  terms = { money: false, lock_in: false };
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

/** A made-up brand on the plan: its deal and its stored words. `words` overrides or drops (null) a slot. */
async function brand(name: string, words: Record<string, string | null> = {}) {
  const id = `tld_${name.toLowerCase()}`;
  const email = `pat@${name.toLowerCase()}.example`;
  await sql("INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, why_fit, stage, drip_step, next_send_at, firm_scope) VALUES (?1, 'tlc_2027-03', ?2, 'Pat Example', ?3, 'https://x.example', 'Makes a coding tool', 'PITCHED', 0, '2027-06-01', 'west-peek')", id, name, email).run();
  const all: Record<string, string | null> = { E1: "A made-up first email.", SHEET: sheetWords(name), ...ANSWERS, ...words };
  for (const [slot, body] of Object.entries(all)) {
    if (body !== null) await sql("INSERT INTO tlc_words (deal_id, slot, subject, body) VALUES (?1, ?2, ?3, ?4)", id, slot, slot === "E1" ? "A made-up subject" : null, body).run();
  }
  return { id, email, name };
}

const rendered: string[] = [];
/** What the stub model says when asked whether an answer talks money or locks the brand in. */
let terms = { money: false, lock_in: false };
const deps = (pageCount = 1, down = false): BrandReplyDeps => ({
  read: [{
    name: "stub",
    read: async (_env: unknown, input: { output?: { name: string } }) => {
      if (down) return { ok: false, detail: "the model is down", text: "" };
      return { ok: true, detail: "", text: input.output?.name === "sponsor_deal_terms" ? JSON.stringify(terms) : inboundRead({ we_owe: "an answer", intent: "question" }) };
    },
  }] as BrandReplyDeps["read"],
  mailbox: null,
  samples: {
    renderPdf: async (html: string) => {
      rendered.push(html);
      return { pdfBase64: Buffer.from("%PDF-1.4 made up").toString("base64"), pageCount, reason: "" };
    },
  } as BrandReplyDeps["samples"],
});

type Draft = { id: string; state: string; round: string | null; kind: string | null; draft_subject: string; draft_body: string; held_reason: string | null; attachments_json: string | null };
let n = 0;
async function reply(b: { id: string; email: string }, text = "Tell me about it?", down = false) {
  const deal = await sql("SELECT * FROM tlc_deal WHERE id = ?1", b.id).first();
  n += 1;
  await takeBrandReply(env, deal as never, { messageId: `msg-${n}`, subject: "Re: A made-up subject", text, receivedAt: new Date().toISOString(), from: b.email }, deps(1, down));
  return (await sql("SELECT * FROM tlc_brand_reply WHERE deal_id = ?1 ORDER BY rowid DESC LIMIT 1", b.id).first<Draft>())!;
}
const draft = (id: string) => sql("SELECT * FROM tlc_brand_reply WHERE id = ?1", id).first<Draft>();
const files = (d: Draft) => (JSON.parse(d.attachments_json ?? "[]") as { name?: string }[]);
const toBrand = (b: { email: string }) => sends.filter((s) => s.to.includes(b.email));
const toHim = () => sends.filter((s) => s.to.includes("scooter@"));
const approve = (id: string, who: string, down = false) => decideBrandReplyInApp(env, id, who, { decision: "approve" }, deps(1, down));

const storedFor = async (dealId: string) =>
  new Map((((await sql("SELECT slot, body FROM tlc_words WHERE deal_id = ?1", dealId).all<{ slot: string; body: string }>()).results) ?? []).map((r) => [r.slot, r.body]));
const sheetFor = async (b: { id: string }, pageCount = 1) => makeSheet(env, (await sql("SELECT * FROM tlc_deal WHERE id = ?1", b.id).first()) as never, await storedFor(b.id), deps(pageCount).samples);
/** A held reply as it stands once an answer has been written onto it (which Wren does, in the change after this one). */
async function written(b: { id: string; email: string }, attached: unknown[], text = "Tell me about it?") {
  const d = await reply(b, text);
  await sql("UPDATE tlc_brand_reply SET draft_body = ?2, held_reason = NULL, attachments_json = ?3 WHERE id = ?1", d.id, "Here is a made-up answer.", attached.length ? JSON.stringify(attached) : null).run();
  return (await draft(d.id))!;
}
const withSheet = async (b: { id: string; email: string }) => written(b, [await sheetFor(b)]);

describe("a reply on the plan is held for Wren with no answer written", () => {
  it("nothing is drafted or attached, and nothing can go to them", async () => {
    const b = await brand("Waiting");
    rendered.length = 0;
    const d = await reply(b, "How much, and when?");
    expect(d.held_reason).toBe(WAITING_FOR_WREN);
    expect(d.draft_body).toBe("");
    expect(files(d)).toHaveLength(0);
    expect(rendered).toHaveLength(0);
    const out = await approve(d.id, SHE);
    expect(out.ok).toBe(false);
    expect(out.detail).toContain(NOT_WRITTEN);
    // He cannot approve it round her either: the first round is hers.
    expect((await approve(d.id, HE)).ok).toBe(false);
    const noted = await decideBrandReplyInApp(env, d.id, SHE, { decision: "notes", note: "shorter" }, deps());
    expect(noted.ok).toBe(false);
    expect(noted.detail).toContain("waiting for Wren");
    expect((await draft(d.id))!.state).toBe("DRAFTED");
    expect(toBrand(b)).toHaveLength(0);
    expect(await planSendRefusal(env, { deal_id: b.id, draft_body: "  ", attachments_json: null })).toBe(NOT_WRITTEN);
  });

  it("her email and the screen both say it is waiting, and offer no answer to approve", async () => {
    const b = await brand("Saysso");
    const d = await reply(b);
    sends.length = 0;
    await sendReplyApprovals(env, new Date());
    const mine = sends.filter((s) => s.subject.includes("Saysso"));
    expect(mine.length).toBeGreaterThan(0);
    expect(mine[0]!.subject).toContain("waiting for Wren");
    expect(mine[0]!.raw).toContain("No answer is written");
    const item = (await listReplyQueue(env)).find((q) => q.id === d.id)! as { waiting?: boolean; body: string };
    expect(item.waiting).toBe(true);
    expect(item.body).toBe("");
  });

  it("she is not reminded to approve an answer that does not exist", async () => {
    const b = await brand("Nonag");
    const d = await reply(b);
    await sendReplyApprovals(env, new Date());
    const later = new Date(Date.now() + 7 * 86_400_000);
    while (later.getUTCDay() !== 2) later.setUTCDate(later.getUTCDate() + 1);
    later.setUTCHours(17, 0, 0, 0);
    const reminded: string[] = [];
    const remind = async () => {
      reminded.length = 0;
      await sendApprovalReminders(env, later, "west-peek", { send: async (_env, input) => (reminded.push(JSON.stringify(input)), true) });
      return reminded.filter((r) => r.includes("Nonag")).length;
    };
    expect(await remind()).toBe(0);
    // The same row with an answer on it is reminded, so the silence above is the hold's doing.
    await sql("UPDATE tlc_brand_reply SET draft_body = 'Here is a made-up answer.', held_reason = NULL WHERE id = ?1", d.id).run();
    expect(await remind()).toBe(1);
  });

  it("with the models down nothing is sent to them", async () => {
    const b = await brand("Modeldown");
    await reply(b, "How much?", true);
    await sendReplyApprovals(env, new Date());
    expect(toBrand(b)).toHaveLength(0);
  });
});

describe("the sheet goes with the first written answer, and only money or a lock-in goes to both partners", () => {
  it("the sheet at the standard price goes on her yes alone, and he hears nothing", async () => {
    const b = await brand("Fullpath");
    rendered.length = 0;
    const d = await withSheet(b);
    expect(files(d).map((f) => f.name)).toEqual(["West-Peek-Sponsor-Sheet-Fullpath.pdf"]);
    expect(rendered).toHaveLength(1);
    expect(rendered[0]).toContain("For Fullpath");
    expect(rendered[0]).toContain("$1,000");
    sends.length = 0;
    await sendReplyApprovals(env, new Date());
    expect(toHim()).toHaveLength(0);
    expect((await approve(d.id, SHE)).ok).toBe(true);
    expect((await draft(d.id))!.state).toBe("SENT");
    expect(toBrand(b)).toHaveLength(1);
    expect(toBrand(b)[0]!.raw).toContain("West-Peek-Sponsor-Sheet-Fullpath.pdf");
    expect(toHim()).toHaveLength(0);

    // The sheet has gone once: the next answer carries no file, and it is her yes alone again.
    sends.length = 0;
    const next = await written(b, [], "When is it?");
    await sendReplyApprovals(env, new Date());
    expect((await approve(next.id, SHE)).ok).toBe(true);
    expect(toHim()).toHaveLength(0);
    expect(toBrand(b)).toHaveLength(1);
  });

  it("a question about a two-evening deal goes to both partners, and nothing reaches the brand until both say yes", async () => {
    const b = await brand("Twonight");
    const d = await written(b, [await sheetFor(b)], "What would a two-evening deal cost?");
    terms = { money: true, lock_in: false };
    await sendReplyApprovals(env, new Date());
    expect(toHim()).toHaveLength(0);
    expect((await approve(d.id, SHE)).ok).toBe(true);
    expect((await draft(d.id))!.round).toBe("PARTNERS");
    expect(toHim().length).toBeGreaterThan(0);
    await approve(d.id, SHE);
    expect(toBrand(b)).toHaveLength(0);
    await approve(d.id, HE);
    expect((await draft(d.id))!.state).toBe("SENT");
    expect(toBrand(b)).toHaveLength(1);
  });

  it("with no model to read it, the answer goes to both partners and not to the brand", async () => {
    const b = await brand("Nomodel");
    const d = await withSheet(b);
    await sendReplyApprovals(env, new Date());
    expect((await approve(d.id, SHE, true)).ok).toBe(true);
    expect((await draft(d.id))!.round).toBe("PARTNERS");
    expect(toBrand(b)).toHaveLength(0);
  });

  it("an answer that locks them in, with no figure and no file, goes only after both yeses", async () => {
    const b = await brand("Lockin");
    const first = await withSheet(b);
    await sendReplyApprovals(env, new Date());
    await approve(first.id, SHE);
    expect((await draft(first.id))!.state).toBe("SENT");
    sends.length = 0;

    const d = await written(b, [], "Can we lock it?");
    await sql("UPDATE tlc_brand_reply SET draft_body = ?2 WHERE id = ?1", d.id, "Yes. Your date is confirmed.").run();
    const row = async () => ({ ...(await draft(d.id))!, deal_id: b.id });
    expect(await planSendRefusal(env, await row())).toEqual(expect.any(String));
    await sendReplyApprovals(env, new Date());
    expect((await approve(d.id, SHE)).ok).toBe(true);
    expect((await draft(d.id))!.round).toBe("PARTNERS");
    expect(toHim().length).toBeGreaterThan(0);
    await approve(d.id, SHE);
    expect(await planSendRefusal(env, await row())).toEqual(expect.any(String));
    expect(toBrand(b)).toHaveLength(0);
    await approve(d.id, HE);
    expect((await draft(d.id))!.state).toBe("SENT");
    expect(toBrand(b)).toHaveLength(1);
  });

  it("the lock opens on the recorded yeses of both partners, never on the round alone", async () => {
    const b = await brand("Forged");
    const first = await withSheet(b);
    await sendReplyApprovals(env, new Date());
    await approve(first.id, SHE);
    expect((await draft(first.id))!.state).toBe("SENT");
    const d = await written(b, [], "Can we lock it?");
    await sql("UPDATE tlc_brand_reply SET draft_body = ?2, round = 'PARTNERS' WHERE id = ?1", d.id, "Yes. Your date is confirmed.").run();
    const refusal = async () => planSendRefusal(env, { ...(await draft(d.id))!, deal_id: b.id });
    const record = (v: unknown) => sql("UPDATE tlc_brand_reply SET inputs_json = ?2 WHERE id = ?1", d.id, JSON.stringify(v)).run();
    expect(await refusal()).toEqual(expect.any(String));
    await record({ [SHE]: { approved: true } });
    expect(await refusal()).toEqual(expect.any(String));
    await record({ [SHE]: { approved: true }, [HE]: { approved: false } });
    expect(await refusal()).toEqual(expect.any(String));
    await record({ [SHE]: { approved: true }, [HE]: { approved: true } });
    expect(await refusal()).toBeNull();
  });

  it("no other file goes with it, and the old pack is never made", async () => {
    const b = await brand("Packask");
    const d = await written(b, [await sheetFor(b), { key: "old/pack.pdf", name: "Old-Pack.pdf", contentType: "application/pdf" }], "Can you send your sample pack?");
    expect((await sql("SELECT COUNT(*) AS n FROM tlc_samples WHERE deal_id = ?1", b.id).first<{ n: number }>())!.n).toBe(0);
    const out = await approve(d.id, SHE);
    expect(out.ok).toBe(false);
    expect(out.detail).toContain("only the one-page sheet");
    expect(toBrand(b)).toHaveLength(0);
  });

  it("an answer cannot go before the sheet has, without the sheet", async () => {
    const b = await brand("Sheetless");
    const d = await written(b, []);
    const out = await approve(d.id, SHE);
    expect(out.ok).toBe(false);
    expect(out.detail).toContain(NO_SHEET);
    expect(toBrand(b)).toHaveLength(0);
  });
});

describe("the sheet is locked until the agreement says what it says", () => {
  /** An answer with a good sheet on it, written before the drift: it must still be refused while locked. */
  const refused = async (b: { id: string; email: string }, d: Draft) => {
    const out = await approve(d.id, SHE);
    expect(out.ok).toBe(false);
    expect(out.detail).toContain(SHEET_LOCK_REASON);
    expect((await draft(d.id))!.round).not.toBe("PARTNERS");
    expect(toBrand(b)).toHaveLength(0);
  };

  it("words that break a fixed fact are refused at the send, and name the lock", async () => {
    const b = await brand("Factlock");
    await brand("Otherlock");
    const d = await withSheet(b);
    const words = (draft_body: string) => planSendRefusal(env, { ...d, draft_body, deal_id: b.id });
    expect(await words("Factlock gets a table for $1,000.")).toBeNull();
    expect(await words("The level is $500 for the evening.")).toContain("not the plan price");
    expect(await words("Otherlock is asking too.")).toContain("Otherlock");
    expect(await words("Shall we hop on a call?")).toContain("call");
  });

  it("an agreement that differs locks it, and matching it again lifts the lock", async () => {
    const b = await brand("Lockprice");
    const d = await withSheet(b);
    const real = made.pins.agreement;
    made.pins.agreement = "0".repeat(64);
    try {
      expect(await planSendRefusal(env, { ...d, deal_id: b.id })).toBe(SHEET_LOCK_REASON);
      await refused(b, d);
    } finally {
      made.pins.agreement = real;
    }
    expect(await planSendRefusal(env, { ...d, deal_id: b.id })).toBeNull();
    expect((await approve(d.id, SHE)).ok).toBe(true);
  });

  it.each([
    ["a stored sheet that is not the pinned one", "Badsheet", "SHEET", sheetWords("Badsheet").replace(made.PAY, "Pay whenever.")],
    ["a stored refund answer that is not the pinned one", "Badrefund", "ANS_NO_HAPPEN", "We keep the money."],
  ])("%s is locked", async (_what, name, slot, body) => {
    const b = await brand(name);
    const d = await withSheet(b);
    await sql("UPDATE tlc_words SET body = ?3 WHERE deal_id = ?1 AND slot = ?2", b.id, slot, body).run();
    await refused(b, d);
  });

  it("clauses 4, 6 and 7 of the agreement are the ones pinned: a change to any of them locks", async () => {
    const current = sponsorshipAgreement({ brand: "", topic: "", eventDate: "", cashUsd: 0, inKind: null, deliverables: null });
    expect(await sheetLockRefusal({}, current)).toBeNull();
    for (const clause of [4, 6, 7]) {
      const changed = current.replace(new RegExp(`^${clause}\\. `, "m"), `${clause}. Changed. `);
      expect(changed).not.toBe(current);
      expect(await sheetLockRefusal({}, changed)).toBe(SHEET_LOCK_REASON);
    }
  });
});

describe("the sheet is checked before it is ever made into a file", () => {
  const about = { brand: "Acme", priceUsd: PRICE, otherBrands: ["Globex"], doneBeforeAnswer: ANSWERS.ANS_DONE_BEFORE! };
  it("a good sheet passes", () => {
    expect(sheetRefusal(sheetWords("Acme"), about)).toBeNull();
  });
  it.each([
    ["another brand's name", "Globex joined last time.", "names Globex"],
    ["a street address", "Come to 1 Made Up Street, New York, NY 10001.", "postal address"],
    ["the mailing address", BRAND_MAILING_ADDRESS, "postal address"],
    ["an insurance claim", "The evening is fully insured.", "insurance claim"],
    ["the answer nobody asked for", "- Have you done this before? Yes.", "nobody asked"],
    ["a second price", "Or $500 for less.", "not the price on file"],
  ])("%s is refused", (_what, line, why) => {
    expect(sheetRefusal(sheetWords("Acme", line), about)).toContain(why);
  });
  it("another brand's heading and a sheet with no price are refused", () => {
    expect(sheetRefusal(sheetWords("Globex"), about)).toContain('not headed "For Acme"');
    expect(sheetRefusal(sheetWords("Acme").replace("$1,000", "a fee"), about)).toContain("no price");
    expect(sheetRefusal(sheetWords("Acme"), { ...about, priceUsd: 0 })).toContain("price");
  });
  it("a sheet that runs to two pages or names another brand is never made into a file", async () => {
    const two = await brand("Twopages");
    expect(await sheetFor(two, 2)).toContain("2 pages, not one");
    const leak = await brand("Leaky", { SHEET: sheetWords("Leaky", "Twopages is in too.") });
    rendered.length = 0;
    expect(await sheetFor(leak)).toContain("names Twopages");
    expect(rendered).toHaveLength(0);
  });
});
