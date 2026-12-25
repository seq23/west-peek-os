import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { gmailReadStub } from "./helpers/gmailMailbox";
import { DRIP_DEPS } from "./helpers/tlcSamplesPdf";
import { contactsAreChecked } from "./helpers/namedContacts";
import type { Env } from "../src/worker/env";
import { runDrip } from "../src/worker/services/learningClub";
import { BRAND_MAILING_ADDRESS } from "../src/shared/tlc/brandFooter";
import { FOLLOW_UPS_WAIT } from "../src/shared/tlc/approvalEmail";
// @ts-expect-error — a plain .mjs script with no type declarations.
import { loadSponsorPlan, planEmails } from "../scripts/ops/load-sponsor-plan.mjs";
// @ts-expect-error — a plain .mjs script with no type declarations.
import { compareSponsorPlan } from "../scripts/ops/compare-sponsor-plan.mjs";

/**
 * The sponsor plan loader and its word-for-word compare, run against the real schema and the real send pass.
 * Made-up brands, people and words only: the real ones are private and never enter this repository.
 */

let t: TestDb;
let env: Env;
const sends: string[] = [];
const EVENT = "tlc_2027-03";
const DOC = `# Made-up plan

## Email 1, made-up people

Every email ends: Sam Sender / Made-up Company / 1 Made-up Lane / Not for you? Reply "no thanks" and we stop. / ${BRAND_MAILING_ADDRESS}

### Quill, Pat Example. Subject: A made-up question for Quill

Hi Pat,

A made-up first line about Quill's ink.

Would that suit you?

### Fern, Lee Sample. Subject: A made-up question for Fern

Hi Lee,

A made-up first line about Fern.

### Nobody, Kit Unknown. Subject: Never loaded

Hi Kit,

No address for this one.

## Follow-ups

A made-up follow-up that is never loaded.
`;
const person = (brand: string, first: string) => ({ brand, name: `${first} Example`, email: `${first.toLowerCase()}@${brand.toLowerCase()}.example`, source: `https://${brand.toLowerCase()}.example/team` });
const CONTACTS = { priceUsd: 1200, keepUsd: 300, contacts: [person("Quill", "Pat"), person("Fern", "Lee")] };
const run = async (q: string) => (await env.WP_OS_DB.prepare(q).all()).results as any[];
const load = (more: object = {}) => loadSponsorPlan({ run, event: EVENT, doc: DOC, contacts: CONTACTS, apply: true, ...more });
const counts = async () => (await run("SELECT (SELECT COUNT(*) FROM tlc_deal) AS deals, (SELECT COUNT(*) FROM tlc_words) AS words, (SELECT COUNT(*) FROM tlc_setting WHERE key = 'sponsor_plan') AS price"))[0];
const wipe = async () => {
  for (const q of ["DELETE FROM tlc_words", "DELETE FROM tlc_drip_message", "DELETE FROM tlc_pitch_followup", "DELETE FROM tlc_brand_reply_version", "DELETE FROM tlc_brand_reply", "DELETE FROM tlc_samples_revision", "DELETE FROM tlc_samples","DELETE FROM tlc_deal","DELETE FROM tlc_setting WHERE key = 'sponsor_plan'"]) await run(q).catch((e: Error) => { throw new Error(`${q}: ${e.message}`); });
};

beforeAll(async () => {
  t = await createTestDb();
  const account = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs } as Partial<Env>), RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: account, WP_OS_NEVERBOUNCE_API_KEY: "nb_test" } as Env;
  await contactsAreChecked(t.db);
  const mailbox = gmailReadStub({ sentMail: true });
  vi.stubGlobal("fetch", async (url: string | URL | Request) => {
    const read = mailbox(String(url));
    if (read) return read;
    const u = String(url);
    if (u.startsWith("https://api.neverbounce.com/")) return new Response(JSON.stringify({ status: "success", result: "valid" }), { status: 200 });
    if (u === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
    if (u.includes("api.resend.com") || u.includes("messages/send")) sends.push(u);
    return new Response("{}", { status: 200 });
  });
  await run(`INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token, switch_deadline, go_no_go_date) VALUES ('${EVENT}', '2027-03', '2027-03-18', 'EVENING', 'A made-up evening', 'Made up', 'TOPIC_READY', '[]', 'tok_made_up', '2027-02-01', '2027-02-18')`);
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

describe("the loader", () => {
  it("reads each brand's email with the file's own closing lines, and never a follow-up", () => {
    const [quill, , nobody] = planEmails(DOC);
    expect(quill).toMatchObject({ brand: "Quill", person: "Pat Example", subject: "A made-up question for Quill" });
    expect(quill!.body).toBe(`Hi Pat,\n\nA made-up first line about Quill's ink.\n\nWould that suit you?\n\nSam Sender\nMade-up Company\n1 Made-up Lane\n\nNot for you? Reply "no thanks" and we stop.\n\n${BRAND_MAILING_ADDRESS}`);
    expect(nobody!.body).not.toContain("follow-up");
  });

  it("writes nothing on a dry run, and says what it would load and who has no address", async () => {
    await wipe();
    const out = await load({ apply: false });
    expect(out.code).toBe(0);
    expect(out.lines).toContain("Quill: would load email 1");
    expect(out.lines.join("\n")).toContain("3 brands in the plan: 2 to load, 0 already loaded, 0 refused, 1 with no address (Nobody).");
    expect(await counts()).toEqual({ deals: 0, words: 0, price: 0 });
  });

  it("loads email 1 only, adds nothing on a second run, and the stored words match the plan word for word", async () => {
    await wipe();
    expect((await load()).code).toBe(0);
    expect(await counts()).toEqual({ deals: 2, words: 2, price: 1 });
    const again = await load();
    expect(again.code).toBe(0);
    expect(again.lines.join("\n")).toContain("0 loaded, 2 already loaded");
    expect(await counts()).toEqual({ deals: 2, words: 2, price: 1 });
    expect(await run("SELECT DISTINCT slot FROM tlc_words")).toEqual([{ slot: "E1" }]);
    const same = await compareSponsorPlan({ run, event: EVENT, doc: DOC, contacts: CONTACTS });
    expect(same.code).toBe(0);
    expect(same.lines).toContain("2 match, 0 do not.");
  });

  it("files each loaded email 1 for a partner's yes, in the plan's exact words, and sends nothing", async () => {
    await wipe();
    await load();
    await run(`INSERT INTO tlc_setting (key, value) VALUES ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = 'on'`);
    await run(`INSERT OR IGNORE INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')`);
    // A weekday morning after sending may start: the pass files what is due for a partner.
    for (const at of ["2027-01-05T15:01:00.000Z", "2027-01-05T15:03:00.000Z"]) await runDrip(env, new Date(at), "west-peek", DRIP_DEPS);
    const cards = await run("SELECT d.brand, m.step, c.state, c.summary FROM tlc_drip_message m JOIN tlc_deal d ON d.id = m.deal_id JOIN approval_card c ON c.id = m.approval_card_id ORDER BY d.brand, m.step");
    expect(cards.map((c) => [c.brand, c.step, c.state])).toEqual([["Fern", 0, "pending_review"], ["Quill", 0, "pending_review"]]);
    for (const c of cards) {
      const email = planEmails(DOC).find((e: { brand: string }) => e.brand === c.brand)!;
      expect(c.summary).toBe(`${email.subject}\n\n${email.body}\n\n(${FOLLOW_UPS_WAIT})`);
    }
    expect(sends.filter((u) => u.includes("messages/send")), "nothing to a brand without a yes").toEqual([]);
  });

  it("never overwrites stored words, and the compare says they differ", async () => {
    await wipe();
    await load();
    await run("UPDATE tlc_words SET body = replace(body, 'ink', 'paper') WHERE slot = 'E1'");
    const out = await load();
    expect(out.code).toBe(2);
    expect(out.lines).toContain("Quill: NOT loaded, different words are already stored for it");
    expect((await run("SELECT COUNT(*) AS n FROM tlc_words WHERE body LIKE '%paper%'"))[0].n).toBe(1);
    const compared = await compareSponsorPlan({ run, event: EVENT, doc: DOC, contacts: CONTACTS });
    expect(compared.code).toBe(2);
    expect(compared.lines).toContain("Quill: the words differ");
  });

  it("does not load a brand that asked us to stop", async () => {
    await wipe();
    await run("INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, stop_reason, firm_scope) VALUES ('tld_old', 'tlc_2027-03', 'Quill', 'Old Person', 'old@quill.example', 'https://quill.example', 'UNSUBSCRIBED', 'west-peek')");
    const out = await load();
    expect(out.code).toBe(2);
    expect(out.lines).toContain("Quill: NOT loaded, this brand or address asked us to stop");
    expect(await counts()).toMatchObject({ deals: 2, words: 1 });
  });

  it("does not load a shared inbox", async () => {
    await wipe();
    const out = await load({ contacts: { ...CONTACTS, contacts: [{ ...person("Quill", "Pat"), email: "Info@quill.example" }] } });
    expect(out.code).toBe(2);
    expect(out.lines).toContain("Quill: NOT loaded, the address is a shared inbox, not a named person");
    expect(await counts()).toMatchObject({ deals: 0, words: 0 });
  });

  it("stops by name when the database cannot be read, and says nothing was loaded", async () => {
    const out = await load({ run: async () => { throw new Error("network down"); } });
    expect(out.code).toBe(2);
    expect(out.lines.join("\n")).toMatch(/^NAMED STOP \[SPONSOR_PLAN_NOT_LOADED\] network down/);
    const compared = await compareSponsorPlan({ run: async () => { throw new Error("network down"); }, event: EVENT, doc: DOC, contacts: CONTACTS });
    expect(compared.code).toBe(2);
    expect(compared.lines.join("\n")).toContain("NAMED STOP [COMPARE_NOT_READ]");
  });

  it("leaves a half-added brand held when its words fail to save, and finishes it on the next run", async () => {
    await wipe();
    const broken = async (q: string) => { if (q.startsWith("INSERT OR IGNORE INTO tlc_words")) throw new Error("write refused"); return run(q); };
    expect((await load({ run: broken })).code).toBe(2);
    expect(await run("SELECT brand, hold_reason FROM tlc_deal")).toEqual([{ brand: "Quill", hold_reason: "PLAN_LOADING" }]);
    expect((await load()).code).toBe(0);
    expect(await counts()).toEqual({ deals: 2, words: 2, price: 1 });
    expect((await run("SELECT COUNT(*) AS n FROM tlc_deal WHERE hold_reason IS NOT NULL"))[0].n).toBe(0);
  });

  it("does not pass a compare that had nothing to compare", async () => {
    const out = await compareSponsorPlan({ run, event: EVENT, doc: DOC, contacts: { ...CONTACTS, contacts: [] } });
    expect(out.code).toBe(2);
    expect(out.lines.join("\n")).toContain("NOTHING_COMPARED");
  });
});

/** A made-up long list in the private file's shape: rows joined to email blocks by address. */
type Listed = { brand: string; first: string; evening: number; seat: string; to?: string; source?: string; check?: string };
const listed = (p: Listed) => ({ ...p, address: `${p.first.toLowerCase()}@${p.brand.toLowerCase()}.example`, at: p.source ?? `https://${p.brand.toLowerCase()}.example/team` });
const PEOPLE: Listed[] = [
  { brand: "Quill", first: "Pat", evening: 1, seat: "Ink", check: "a made-up thing to look at first" },
  { brand: "Fern", first: "Lee", evening: 1, seat: "Tea" },
  { brand: "Moss", first: "Ash", evening: 1, seat: "Desks", to: "" },
  { brand: "Reed", first: "Bo", evening: 1, seat: "Chairs", source: "not published" },
  { brand: "Sage", first: "Cy", evening: 1, seat: "Lamps" },
  { brand: "Vale", first: "Di", evening: 1, seat: "Rugs" },
  { brand: "Birch", first: "El", evening: 2, seat: "Ink" },
];
const listOf = (people: Listed[]) => `# Made-up long list

## Companies

| # | Company | Person | Title | Email | Source | Why | Notes | Evening, seat |
|---|---|---|---|---|---|---|---|---|
${people.map((p, i) => `| ${i + 1} | ${p.brand} | ${p.first} Example | Maker | ${listed(p).address} | ${listed(p).at} | made up | made up | ${p.evening}, ${p.seat} |`).join("\n")}

## Emails

Every email ends with this:

\`\`\`
Sam Sender
Made-up Company

Not for you? Reply "no thanks" and we stop.
\`\`\`

${people.map((p) => `### ${p.brand}: ${p.first} Example

${p.to === "" ? "No published address." : `To: ${listed(p).address}`}
Subject: A made-up question for ${p.brand}
${p.check ? `Check: ${p.check}\n` : ""}
\`\`\`
Hi ${p.first},

A made-up first line about ${p.brand}.
\`\`\`
`).join("\n")}
## Sent by hand

Nothing here is loaded.
`;
const LIST = listOf(PEOPLE);
const CHECKED: Record<string, string> = { "pat@quill.example": "valid", "lee@fern.example": "valid", "ash@moss.example": "valid", "bo@reed.example": "valid", "di@vale.example": "catchall", "el@birch.example": "valid" };
const checkAddresses = async (answers: Record<string, string> = CHECKED) => {
  await run("DELETE FROM tlc_address_check");
  for (const [email, result] of Object.entries(answers)) await run(`INSERT INTO tlc_address_check (email, result, source, checked_at) VALUES ('${email}', '${result}', 'neverbounce', '2026-12-24T00:00:00.000Z')`);
};
const loadList = (more: object = {}) => load({ doc: undefined, list: LIST, evening: 1, apply: true, ...more });
const fileCards = async () => {
  await run(`INSERT INTO tlc_setting (key, value) VALUES ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = 'on'`);
  await run(`INSERT OR IGNORE INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')`);
  for (const at of ["2027-01-05T15:01:00.000Z", "2027-01-05T15:03:00.000Z"]) await runDrip(env, new Date(at), "west-peek", DRIP_DEPS);
  return run("SELECT d.brand, m.step, c.state, c.summary FROM tlc_drip_message m JOIN tlc_deal d ON d.id = m.deal_id JOIN approval_card c ON c.id = m.approval_card_id ORDER BY d.brand, m.step");
};

describe("the loader, with the long list", () => {
  const start = async () => { await wipe(); await checkAddresses(); };

  it("says what it would load on a dry run, counting who it leaves out and why, and writes nothing", async () => {
    await start();
    const out = await loadList({ apply: false });
    expect(out.code).toBe(0);
    expect(out.lines).toContain("Quill: would load email 1");
    expect(out.lines).toContain("Quill: check before approving: a made-up thing to look at first");
    expect(out.lines).toContain("Fern: would load email 1");
    expect(out.lines).toContain("7 brands in the list: 2 to load, 0 already loaded, 0 refused, 1 with no address (Moss), 1 with no published source (Reed), 2 with an address not verified (Sage, Vale), 1 for another evening.");
    expect(await counts()).toEqual({ deals: 0, words: 0, price: 0 });
  });

  it("loads email 1 only for this evening, with the seat as the category, asks no address service, and adds nothing twice", async () => {
    await start();
    const before = await run("SELECT * FROM tlc_address_check ORDER BY email");
    expect((await loadList()).code).toBe(0);
    expect(await run("SELECT brand, category, contact_email, contact_source_url, hold_reason FROM tlc_deal ORDER BY brand")).toEqual([
      { brand: "Fern", category: "Tea", contact_email: "lee@fern.example", contact_source_url: "https://fern.example/team", hold_reason: null },
      { brand: "Quill", category: "Ink", contact_email: "pat@quill.example", contact_source_url: "https://quill.example/team", hold_reason: null },
    ]);
    expect(await run("SELECT slot, COUNT(*) AS n FROM tlc_words GROUP BY slot")).toEqual([{ slot: "E1", n: 2 }]);
    expect((await loadList()).lines.join("\n")).toContain("0 loaded, 2 already loaded");
    expect(await counts()).toEqual({ deals: 2, words: 2, price: 1 });
    expect(await run("SELECT * FROM tlc_address_check ORDER BY email")).toEqual(before);

    const same = await compareSponsorPlan({ run, event: EVENT, list: LIST });
    expect(same.code).toBe(0);
    expect(same.lines).toContain("2 match, 0 do not, 4 listed addresses are not stored for this evening.");

    const cards = await fileCards();
    expect(cards.map((c) => [c.brand, c.step, c.state])).toEqual([["Fern", 0, "pending_review"], ["Quill", 0, "pending_review"]]);
    expect(cards[1]!.summary).toBe(`A made-up question for Quill\n\nHi Pat,\n\nA made-up first line about Quill.\n\nSam Sender\nMade-up Company\n\nNot for you? Reply "no thanks" and we stop.\n\n${BRAND_MAILING_ADDRESS}\n\n(${FOLLOW_UPS_WAIT})`);
    expect(sends.filter((u) => u.includes("messages/send"))).toEqual([]);
  });

  it("files only one of two brands after the same seat", async () => {
    await start();
    const two = listOf([PEOPLE[0]!, { brand: "Fern", first: "Lee", evening: 1, seat: "ink" }]);
    expect((await loadList({ list: two })).code).toBe(0);
    expect((await counts()).deals).toBe(2);
    expect(await fileCards()).toHaveLength(1);
  });

  it("refuses to guess which of the four evenings it was told", async () => {
    for (const evening of [undefined, Number.NaN, 0, 5]) {
      await start();
      const out = await loadList({ evening });
      expect(out.code).toBe(2);
      expect(out.lines.join("\n")).toContain("NAMED STOP [WHICH_EVENING]");
      expect(await counts()).toEqual({ deals: 0, words: 0, price: 0 });
    }
  });

  it("stops at 10 brands in an evening, and the dry run says so too", async () => {
    for (const apply of [false, true]) {
      await start();
      for (let i = 0; i < 9; i++) await run(`INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, firm_scope) VALUES ('tld_full_${i}', '${EVENT}', 'Full ${i}', 'Old Person', 'old${i}@full.example', 'https://full.example', 'west-peek')`);
      const out = await loadList({ apply });
      expect(out.code).toBe(2);
      expect(out.lines).toContain("Fern: NOT loaded, the evening already has 10 brands in play");
      expect((await counts()).deals).toBe(apply ? 10 : 9);
    }
  });

  it("says a listed person's stored words differ, and does not pass when nobody on the list is stored", async () => {
    await start();
    await loadList();
    await run("UPDATE tlc_words SET body = replace(body, 'first line', 'other line') WHERE slot = 'E1'");
    const differs = await compareSponsorPlan({ run, event: EVENT, list: LIST });
    expect(differs.code).toBe(2);
    expect(differs.lines).toContain("Quill: the words differ");
    await start();
    const none = await compareSponsorPlan({ run, event: EVENT, list: LIST });
    expect(none.code).toBe(2);
    expect(none.lines.join("\n")).toContain("NOTHING_COMPARED");
  });

  it("stops by name on a list with two emails for one brand", async () => {
    await start();
    const out = await loadList({ list: listOf([PEOPLE[0]!, { brand: "Quill", first: "Lee", evening: 1, seat: "Tea" }]) });
    expect(out.code).toBe(2);
    expect(out.lines.join("\n")).toContain("the list has two emails for Quill");
    expect(await counts()).toMatchObject({ deals: 0, words: 0 });
  });
});
