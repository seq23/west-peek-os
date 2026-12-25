/**
 * THE PLAN'S REPLY ANSWERS AND THE ONE-PAGE SHEET. A model reads the whole reply and picks which stored answer goes;
 * when it cannot, nothing is written or sent. The sheet goes with the first answer, is the first time the second
 * partner is asked, and is locked while the agreement does not say what it says. Every brand, word and price here is
 * made up.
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
import { HELD_EXTRA, HELD_NO_FIT, HELD_UNREAD } from "../src/worker/services/tlcPlanReply";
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

type Pick = { answers: string[]; anything_else?: boolean } | "down" | "garbled";
const reader = (pick: Pick) => ({
  name: "stub",
  read: async (_env: Env, input: { purpose?: string }) => {
    if (input.purpose !== "tlc_sponsor_reply_read") return { ok: true, detail: "", text: inboundRead({ we_owe: "an answer", intent: "question" }) };
    if (pick === "down") return { ok: false, detail: "the model is down", text: "" };
    if (pick === "garbled") return { ok: true, detail: "", text: "they sound keen, send the price" };
    return { ok: true, detail: "", text: JSON.stringify({ answers: pick.answers, anything_else: pick.anything_else ?? false }) };
  },
});
const rendered: string[] = [];
const deps = (pick: Pick, pageCount = 1): BrandReplyDeps => ({
  read: [reader(pick)] as BrandReplyDeps["read"],
  mailbox: null,
  samples: {
    renderPdf: async (html: string) => {
      rendered.push(html);
      return { pdfBase64: Buffer.from("%PDF-1.4 made up").toString("base64"), pageCount, reason: "" };
    },
  } as BrandReplyDeps["samples"],
});

type Draft = { id: string; state: string; round: string | null; kind: string | null; draft_body: string; held_reason: string | null; attachments_json: string | null };
let n = 0;
async function reply(b: { id: string; email: string }, pick: Pick, text = "Tell me about it?", pageCount = 1) {
  const deal = await sql("SELECT * FROM tlc_deal WHERE id = ?1", b.id).first();
  n += 1;
  await takeBrandReply(env, deal as never, { messageId: `msg-${n}`, subject: "Re: A made-up subject", text, receivedAt: new Date().toISOString(), from: b.email }, deps(pick, pageCount));
  return (await sql("SELECT * FROM tlc_brand_reply WHERE deal_id = ?1 ORDER BY rowid DESC LIMIT 1", b.id).first<Draft>())!;
}
const draft = (id: string) => sql("SELECT * FROM tlc_brand_reply WHERE id = ?1", id).first<Draft>();
const files = (d: Draft) => (JSON.parse(d.attachments_json ?? "[]") as { name?: string }[]);
const toBrand = (b: { email: string }) => sends.filter((s) => s.to.includes(b.email));
const toHim = () => sends.filter((s) => s.to.includes("scooter@"));
const approve = (id: string, who: string) => decideBrandReplyInApp(env, id, who, { decision: "approve" }, deps("down"));

describe("a model reads the reply and the plan's stored answer is drafted", () => {
  const cases: [string, string][] = [
    ["TELL_ME_MORE", "ANS_MORE"], ["WHEN_AND_WHERE", "ANS_WHEN"], ["HOW_MUCH", "ANS_PRICE"],
    ["DONE_BEFORE", "ANS_DONE_BEFORE"], ["IF_IT_DOES_NOT_HAPPEN", "ANS_NO_HAPPEN"], ["YES", "ANS_YES"],
  ];
  it.each(cases)("%s is answered with %s and only that", async (pick, slot) => {
    const b = await brand(`Case${slot.replace(/_/g, "")}`);
    const d = await reply(b, { answers: [pick] });
    expect(d.held_reason).toBeNull();
    expect(d.state).toBe("DRAFTED");
    expect(d.draft_body).toContain(ANSWERS[slot]!);
    for (const [other, body] of Object.entries(ANSWERS)) if (other !== slot) expect(d.draft_body).not.toContain(body);
    expect(toBrand(b)).toHaveLength(0);
  });

  it("two questions get two answers in one draft", async () => {
    const d = await reply(await brand("Twoasks"), { answers: ["HOW_MUCH", "WHEN_AND_WHERE"] });
    expect(d.draft_body).toContain(ANSWERS.ANS_PRICE!);
    expect(d.draft_body).toContain(ANSWERS.ANS_WHEN!);
  });

  it.each([["down" as const], ["garbled" as const]])("a reading that is %s writes nothing, attaches nothing and cannot be approved", async (pick) => {
    const b = await brand(`Unread${pick}`);
    const d = await reply(b, pick);
    expect(d.held_reason).toBe(HELD_UNREAD);
    expect(d.draft_body).toBe("");
    expect(files(d)).toHaveLength(0);
    const out = await approve(d.id, SHE);
    expect(out.ok).toBe(false);
    expect(toBrand(b)).toHaveLength(0);
    expect((await draft(d.id))!.state).not.toBe("SENT");
  });

  it("with every model down, nothing is sent to the brand", async () => {
    const b = await brand("Alldown");
    const deal = await sql("SELECT * FROM tlc_deal WHERE id = ?1", b.id).first();
    const dead = { read: [{ name: "stub", read: async () => ({ ok: false, detail: "down", text: "" }) }], mailbox: null } as unknown as BrandReplyDeps;
    await takeBrandReply(env, deal as never, { messageId: "msg-alldown", subject: "Re: x", text: "How much is it?", receivedAt: new Date().toISOString(), from: b.email }, dead);
    expect(toBrand(b)).toHaveLength(0);
    const rows = await sql("SELECT state FROM tlc_brand_reply WHERE deal_id = ?1 AND state IN ('SENT','SENDING')", b.id).all();
    expect(rows.results).toHaveLength(0);
  });

  it("a question no stored answer covers is held for her, and so is one with something extra", async () => {
    expect((await reply(await brand("Nofit"), { answers: [] })).held_reason).toBe(HELD_NO_FIT);
    const extra = await brand("Extraask");
    const d = await reply(extra, { answers: ["HOW_MUCH"], anything_else: true });
    expect(d.held_reason).toBe(HELD_EXTRA);
    // Nothing goes by itself, and the card she approves from says why to look twice.
    expect(toBrand(extra)).toHaveLength(0);
    expect((await listReplyQueue(env)).find((q) => q.id === d.id)?.held_reason).toBe(HELD_EXTRA);
  });

  it("an answer that is not stored for the brand is not made up", async () => {
    const d = await reply(await brand("Missing", { ANS_PRICE: null }), { answers: ["HOW_MUCH"] });
    expect(d.held_reason).toContain("no approved ANS_PRICE answer");
    expect(d.draft_body).toBe("");
  });

  it("a yes when both evenings are sold says so", async () => {
    for (const [i, month] of [[1, "2027-04"], [2, "2027-05"]] as const) {
      await sql("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token, switch_deadline, go_no_go_date) VALUES (?1, ?2, ?3, 'EVENING', 'x', 'x', 'TOPIC_READY', '[]', ?4, '2027-03-01', '2027-03-15')", `tlc_${month}`, month, `${month}-15`, String(i).padEnd(32, "d")).run();
      await sql("INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, why_fit, stage, drip_step, next_send_at, firm_scope) VALUES (?1, ?2, ?3, 'Pat Example', ?4, 'https://x.example', 'x', 'AGREED', 0, '2027-06-01', 'west-peek')", `tld_sold${i}`, `tlc_${month}`, `Sold${i}`, `pat@sold${i}.example`).run();
    }
    const d = await reply(await brand("Latecomer"), { answers: ["YES"] });
    expect(d.draft_body).toContain(ANSWERS.ANS_TWO_SOLD!);
    expect(d.draft_body).not.toContain(ANSWERS.ANS_YES!);
    await sql("UPDATE tlc_deal SET stage = 'PITCHED' WHERE id IN ('tld_sold1','tld_sold2')").run();
  });
});

describe("the sheet goes with the answer, and Scooter is first asked then", () => {
  it("priced answer: her yes moves it to both partners, his yes sends it with the sheet, and only then", async () => {
    const b = await brand("Fullpath");
    rendered.length = 0;
    const d = await reply(b, { answers: ["HOW_MUCH"] });
    expect(files(d).map((f) => f.name)).toEqual(["West-Peek-Sponsor-Sheet-Fullpath.pdf"]);
    expect(rendered).toHaveLength(1);
    expect(rendered[0]).toContain("For Fullpath");
    expect(rendered[0]).toContain("$1,000");
    await sendReplyApprovals(env, new Date());
    expect(toHim()).toHaveLength(0);
    expect((await approve(d.id, SHE)).ok).toBe(true);
    expect((await draft(d.id))!.round).toBe("PARTNERS");
    expect(toHim().length).toBeGreaterThan(0);
    expect(toBrand(b)).toHaveLength(0);
    await approve(d.id, SHE);
    expect(toBrand(b)).toHaveLength(0);
    await approve(d.id, HE);
    expect((await draft(d.id))!.state).toBe("SENT");
    expect(toBrand(b)).toHaveLength(1);
    expect(toBrand(b)[0]!.raw).toContain("West-Peek-Sponsor-Sheet-Fullpath.pdf");

    // The sheet has gone once: the next answer carries no file and no price, so it is her yes alone.
    sends.length = 0;
    const next = await reply(b, { answers: ["WHEN_AND_WHERE"] }, "When is it?");
    expect(next.held_reason).toBeNull();
    expect(files(next)).toHaveLength(0);
    await sendReplyApprovals(env, new Date());
    expect((await approve(next.id, SHE)).ok).toBe(true);
    expect(toHim()).toHaveLength(0);
    expect(toBrand(b)).toHaveLength(1);
  });

  it("asking for the pack gets the one-page sheet, never the old pack", async () => {
    const b = await brand("Packask");
    const d = await reply(b, { answers: ["TELL_ME_MORE"] }, "Can you send your sample pack?");
    expect(files(d).map((f) => f.name)).toEqual(["West-Peek-Sponsor-Sheet-Packask.pdf"]);
    expect((await sql("SELECT COUNT(*) AS n FROM tlc_samples WHERE deal_id = ?1", b.id).first<{ n: number }>())!.n).toBe(0);
    await sql("UPDATE tlc_brand_reply SET attachments_json = ?2 WHERE id = ?1", d.id, JSON.stringify([...files(d), { key: "old/pack.pdf", name: "Old-Pack.pdf", contentType: "application/pdf" }])).run();
    const out = await approve(d.id, SHE);
    expect(out.ok).toBe(false);
    expect(out.detail).toContain("only the one-page sheet");
    expect(toBrand(b)).toHaveLength(0);
  });

  it("an answer cannot go before the sheet has, without the sheet", async () => {
    const b = await brand("Sheetless");
    const d = await reply(b, { answers: ["TELL_ME_MORE"] });
    await sql("UPDATE tlc_brand_reply SET attachments_json = NULL WHERE id = ?1", d.id).run();
    expect((await approve(d.id, SHE)).ok).toBe(false);
    expect(toBrand(b)).toHaveLength(0);
  });
});

describe("the refund answer and the sheet are locked until the agreement says what they say", () => {
  const locked = async (name: string, words: Record<string, string> = {}, pick = "HOW_MUCH") => {
    const b = await brand(name, words);
    const d = await reply(b, { answers: [pick] });
    expect(d.held_reason).toBe(SHEET_LOCK_REASON);
    expect(d.draft_body).not.toBe("");
    expect(files(d)).toHaveLength(0);
    await sendReplyApprovals(env, new Date());
    const out = await approve(d.id, SHE);
    expect(out.ok).toBe(false);
    expect(out.detail).toContain(SHEET_LOCK_REASON);
    expect((await draft(d.id))!.round).not.toBe("PARTNERS");
    expect(toHim()).toHaveLength(0);
    expect(toBrand(b)).toHaveLength(0);
  };

  it("an agreement that differs locks both, and matching it again lifts the lock", async () => {
    const real = made.pins.agreement;
    made.pins.agreement = "0".repeat(64);
    try {
      await locked("Lockprice");
      await locked("Lockrefund", {}, "IF_IT_DOES_NOT_HAPPEN");
    } finally {
      made.pins.agreement = real;
    }
    const d = await reply(await brand("Unlocked"), { answers: ["IF_IT_DOES_NOT_HAPPEN"] });
    expect(d.held_reason).toBeNull();
    expect(files(d)).toHaveLength(1);
  });

  it("a stored sheet or refund answer that is not the pinned one is locked", async () => {
    await locked("Badsheet", { SHEET: sheetWords("Badsheet").replace(made.PAY, "Pay whenever.") });
    await locked("Badrefund", { ANS_NO_HAPPEN: "We keep the money." });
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
  it("a refused sheet or one that runs to two pages is not attached, and nothing can be approved", async () => {
    const two = await brand("Twopages");
    const d = await reply(two, { answers: ["HOW_MUCH"] }, "How much?", 2);
    expect(d.held_reason).toContain("2 pages, not one");
    expect(files(d)).toHaveLength(0);
    expect((await approve(d.id, SHE)).ok).toBe(false);

    const leak = await brand("Leaky", { SHEET: sheetWords("Leaky", "Twopages is in too.") });
    const l = await reply(leak, { answers: ["HOW_MUCH"] });
    expect(l.held_reason).toContain("names Twopages");
    expect(files(l)).toHaveLength(0);
    expect((await approve(l.id, SHE)).ok).toBe(false);
    expect(toBrand(two)).toHaveLength(0);
    expect(toBrand(leak)).toHaveLength(0);
  });
});
