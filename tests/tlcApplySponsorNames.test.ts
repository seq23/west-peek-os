/**
 * The one-off loader that puts researched contacts on the deals the club holds for "no named partnership person"
 * (scripts/ops/apply-sponsor-names.mjs). It must use the app's own gates: the page shows the name with a fitting role,
 * the address is one the app's guess rules allow and NeverBounce did not reject, and nothing is written in a dry run.
 * Every name and domain here is made up.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createTestDb, disposeTestDb, type TestDb } from "./helpers/db";
// @ts-expect-error — a plain .mjs script with no type declarations.
import { runSponsorNames } from "../scripts/ops/sponsor-names-run.mjs";

const EVENT = "tlc_2027-03";
const DOMAIN = "quillfield.example.com";
const PAGE = `https://${DOMAIN}/team`;
const ON_PAGE = "Our team. Pat Example, Head of Partnerships.";
/** The page printing this person's address beside their name. */
const printed = (address: string) => `Pat Example, Head of Partnerships. <a href="mailto:${address}">Email</a>.`;
const INPUT = path.join(tmpdir(), `sponsor-names-${process.pid}.json`);

let t: TestDb;
let asked: string[] = [];

beforeAll(async () => {
  t = await createTestDb();
  await t.db
    .prepare(
      "INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES ('tlc_2027-03','2027-03','2027-03-18','EVENING','Test evening','A hands-on evening.','TOPIC_READY','[]',?1)",
    )
    .bind("d".repeat(32))
    .run();
});
afterAll(async () => {
  rmSync(INPUT, { force: true });
  await disposeTestDb(t);
});
beforeEach(async () => {
  asked = [];
  for (const table of ["tlc_drip_message", "external_effect_request", "approval_card", "tlc_deal", "tlc_address_check", "tlc_address_guess", "tlc_person_check"]) await t.db.prepare(`DELETE FROM ${table}`).run();
});

const run = async (q: string) => (await t.db.prepare(q).all()).results;

async function deal(id: string, brand: string, over: Record<string, string | null> = {}) {
  const row: Record<string, string | null> = {
    id,
    event_id: EVENT,
    brand,
    contact_name: "",
    contact_email: `held+${id}@example.com`,
    contact_source_url: "https://example.com/held",
    firm_scope: "west-peek",
    stage: "PROSPECT",
    hold_reason: "NEEDS_NAME",
    ...over,
  };
  const cols = Object.keys(row);
  await t.db
    .prepare(`INSERT INTO tlc_deal (${cols.join(",")}) VALUES (${cols.map((_, i) => `?${i + 1}`).join(",")})`)
    .bind(...cols.map((c) => row[c]))
    .run();
}
const stored = async (id: string) => (await t.db.prepare("SELECT contact_name, contact_email, contact_source_url, hold_reason, next_send_at FROM tlc_deal WHERE id = ?1").bind(id).first()) as any;

/** NeverBounce, answering per address. "down" is a 500. */
const nb = (verdict: (address: string) => string = () => "valid") =>
  (async (url: string) => {
    const address = new URL(url).searchParams.get("email")!;
    asked.push(address);
    const result = verdict(address);
    if (result === "down") return new Response("no", { status: 500 });
    return new Response(JSON.stringify({ status: "success", result }), { status: 200 });
  }) as unknown as typeof fetch;

const contact = (over: Record<string, string> = {}) => ({ brand: "Quill Field", name: "Pat Example", source_url: PAGE, domain: DOMAIN, guess_email: `pexample@${DOMAIN}`, ...over });

async function go(opts: { rows?: unknown[]; apply?: boolean; page?: string | null; verdict?: (a: string) => string; apiKey?: string; local?: boolean; raw?: string } = {}) {
  writeFileSync(INPUT, opts.raw ?? JSON.stringify(opts.rows ?? [contact()]));
  const out = await runSponsorNames({
    run,
    inputPath: INPUT,
    apply: opts.apply ?? true,
    local: opts.local ?? false,
    apiKey: opts.apiKey ?? "nb_test",
    fetchImpl: nb(opts.verdict),
    page: async () => (opts.page === undefined ? ON_PAGE : opts.page),
  });
  return { code: out.code as number, text: (out.lines as string[]).join("\n") };
}

describe("putting a researched contact on a held sponsor deal", () => {
  it("a dry run writes nothing, asks NeverBounce nothing and says what it would do", async () => {
    await deal("tld_1", "Quill Field");
    const out = await go({ apply: false });
    expect(out.code).toBe(0);
    expect(out.text).toContain("DRY RUN");
    expect(out.text).toContain(`pexample@${DOMAIN}`);
    expect(out.text).toContain("not checked");
    expect(out.text).toContain("would-write 1");
    expect(asked).toEqual([]);
    expect((await stored("tld_1")).hold_reason).toBe("NEEDS_NAME");
    expect(await run("SELECT * FROM tlc_person_check")).toEqual([]);
  });

  it("writes the researched address when NeverBounce does not reject it, records the person check, and a rerun does nothing", async () => {
    await deal("tld_1", "Quill Field");
    const out = await go();
    expect(out.code).toBe(0);
    expect(asked).toEqual([`pexample@${DOMAIN}`]);
    const d = await stored("tld_1");
    expect(d).toMatchObject({ contact_name: "Pat Example", contact_email: `pexample@${DOMAIN}`, contact_source_url: PAGE, hold_reason: null });
    expect(d.next_send_at).toBeTruthy();
    expect((await run("SELECT * FROM tlc_person_check")).length).toBeGreaterThan(0);

    asked = [];
    const again = await go();
    expect(again.code).toBe(0);
    expect(again.text).toContain("nothing-to-do 1");
    expect(asked).toEqual([]);
  });

  it("holds the brand, before spending a NeverBounce check, when the page does not show the name with a fitting role", async () => {
    await deal("tld_1", "Quill Field");
    const out = await go({ page: "Pat Example wrote this recipe." });
    expect(out.text).toContain("page check fail");
    expect(out.text).toContain("held 1");
    expect(asked).toEqual([]);
    expect((await stored("tld_1")).hold_reason).toBe("NEEDS_NAME");
  });

  it("an unreadable source page is unsure, never a pass", async () => {
    await deal("tld_1", "Quill Field");
    const out = await go({ page: null });
    expect(out.code).toBe(2);
    expect(out.text).toContain("NAMED STOP [NOT_ALL_SETTLED]");
    expect(out.text).toContain("unsure 1");
    expect(asked).toEqual([]);
    expect((await stored("tld_1")).hold_reason).toBe("NEEDS_NAME");
  });

  it("never asks about or writes a shared inbox, even when the research named it", async () => {
    await deal("tld_1", "Quill Field");
    const out = await go({ rows: [contact({ name: "Press Person", guess_email: `press@${DOMAIN}` })], page: "Press Person, Head of Partnerships." });
    expect(out.code).toBe(0);
    expect(asked).not.toContain(`press@${DOMAIN}`);
    expect((await stored("tld_1")).contact_email).toBe(`press.person@${DOMAIN}`);
  });

  it("an address NeverBounce calls invalid is never chosen: the next pattern is", async () => {
    await deal("tld_1", "Quill Field");
    await go({ verdict: (a) => (a === `pat@${DOMAIN}` ? "valid" : "invalid") });
    expect(asked[0]).toBe(`pexample@${DOMAIN}`);
    expect((await stored("tld_1")).contact_email).toBe(`pat@${DOMAIN}`);
  });

  it("holds the brand when every address is invalid", async () => {
    await deal("tld_1", "Quill Field");
    const out = await go({ verdict: () => "invalid" });
    expect(out.text).toContain("held 1");
    expect(asked.length).toBeGreaterThan(1);
    expect((await stored("tld_1"))).toMatchObject({ hold_reason: "NEEDS_NAME", contact_email: "held+tld_1@example.com" });
  });

  it("on a domain that accepts everything, uses the app's one pattern and says the researched one was not told apart", async () => {
    await deal("tld_1", "Quill Field");
    const out = await go({ verdict: () => "catchall" });
    expect((await stored("tld_1")).contact_email).toBe(`pat.example@${DOMAIN}`);
    expect(out.text).toContain("accepts every address");
  });

  it("writes the address the page prints, whatever its pattern, and never a guess in its place", async () => {
    await deal("tld_1", "Quill Field");
    const address = `pjexample@${DOMAIN}`;
    const out = await go({ rows: [contact({ guess_email: address })], page: printed(address) });
    expect(out.code).toBe(0);
    expect(asked).toEqual([address]);
    expect((await stored("tld_1")).contact_email).toBe(address);
    expect(out.text).toContain("the page prints this address");
  });

  it("a dry run shows the printed address, not the first pattern", async () => {
    await deal("tld_1", "Quill Field");
    const address = `pjexample@${DOMAIN}`;
    const out = await go({ apply: false, rows: [contact({ guess_email: address })], page: printed(address) });
    expect(out.text).toContain(address);
    expect(out.text).not.toContain(`pat.example@${DOMAIN}`);
    expect(asked).toEqual([]);
  });

  it.each(["catchall", "unknown"])("writes the printed address on a %s answer, never a guess, and says the send gate will stop it", async (verdict) => {
    await deal("tld_1", "Quill Field");
    const address = `pjexample@${DOMAIN}`;
    const out = await go({ rows: [contact({ guess_email: address })], page: printed(address), verdict: () => verdict });
    expect(out.text).toContain("written 1");
    expect(out.text).toContain("the send gate stops the deal");
    expect(asked).toEqual([address]);
    expect((await stored("tld_1")).contact_email).toBe(address);
  });

  it("the page's address wins over the researched pattern guess, on the company's domain or not", async () => {
    for (const address of [`p.example@${DOMAIN}`, `pat.example@other.example.com`]) {
      await t.db.prepare("DELETE FROM tlc_deal").run();
      await deal("tld_1", "Quill Field");
      const researched = address.endsWith(DOMAIN) ? `pexample@${DOMAIN}` : address;
      const out = await go({ rows: [contact({ guess_email: researched })], page: printed(address) });
      expect((await stored("tld_1")).contact_email).toBe(address);
      expect(out.text).toContain("the page prints this address");
    }
    expect(asked).not.toContain(`pexample@${DOMAIN}`);
  });

  it("writes a printed address on an accept-everything domain when it is the one the app would work out", async () => {
    await deal("tld_1", "Quill Field");
    const address = `pat.example@${DOMAIN}`;
    await go({ rows: [contact({ guess_email: address })], page: printed(address), verdict: () => "catchall" });
    expect((await stored("tld_1")).contact_email).toBe(address);
  });

  it("a printed address NeverBounce calls invalid holds the brand, and no guess is written in its place", async () => {
    await deal("tld_1", "Quill Field");
    const address = `pjexample@${DOMAIN}`;
    const opts = { rows: [contact({ guess_email: address })], page: printed(address), verdict: (a: string) => (a === address ? "invalid" : "valid") };
    const out = await go(opts);
    expect(out.text).toContain("held 1");
    expect(asked).toEqual([address]);
    expect(await stored("tld_1")).toMatchObject({ hold_reason: "NEEDS_NAME", contact_email: "held+tld_1@example.com" });
    expect((await go({ ...opts, apply: false })).text).toContain("held 1");
  });

  it("NeverBounce not answering about a printed address is unsure, and no guess is tried", async () => {
    await deal("tld_1", "Quill Field");
    const address = `pjexample@${DOMAIN}`;
    const out = await go({ rows: [contact({ guess_email: address })], page: printed(address), verdict: (a) => (a === address ? "down" : "valid") });
    expect(out.code).toBe(2);
    expect(out.text).toContain("unsure 1");
    expect(asked).toEqual([address]);
    expect((await stored("tld_1")).hold_reason).toBe("NEEDS_NAME");
  });

  it("does not take an address for printed when it is only part of a longer one", async () => {
    await deal("tld_1", "Quill Field");
    for (const longer of [`joann.pjexample@${DOMAIN}`, `pjexample@${DOMAIN}.au`]) {
      const out = await go({ apply: false, rows: [contact({ guess_email: `pjexample@${DOMAIN}` })], page: printed(longer) });
      expect(out.text).not.toContain("the page prints this address");
    }
  });

  it("NeverBounce not answering is unsure and writes nothing", async () => {
    await deal("tld_1", "Quill Field");
    const out = await go({ verdict: () => "down" });
    expect(out.code).toBe(2);
    expect(out.text).toContain("unsure 1");
    expect((await stored("tld_1")).hold_reason).toBe("NEEDS_NAME");
  });

  it("leaves a stopped or already emailed deal alone", async () => {
    await deal("tld_1", "Quill Field", { stop_reason: "UNSUBSCRIBED" });
    await t.db.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) SELECT 'tlc_2027-04','2027-04','2027-04-15',slot,topic,angle,status,sponsor_categories_json,?1 FROM tlc_event WHERE id = ?2 AND NOT EXISTS (SELECT 1 FROM tlc_event WHERE id = 'tlc_2027-04')").bind("e".repeat(32), EVENT).run();
    await deal("tld_2", "Quill Field", { event_id: "tlc_2027-04", first_sent_at: "2026-12-01T00:00:00.000Z" });
    const out = await go();
    expect(out.text).toContain("nothing-to-do 1");
    expect(asked).toEqual([]);
    expect((await stored("tld_1")).hold_reason).toBe("NEEDS_NAME");
    expect((await stored("tld_2")).hold_reason).toBe("NEEDS_NAME");
  });

  it("says held, not written, when the address is already another brand's in that club", async () => {
    await deal("tld_1", "Quill Field");
    await deal("tld_2", "Other Brand", { hold_reason: null, contact_email: `pexample@${DOMAIN}` });
    const out = await go();
    expect(out.text).toContain("not written");
    expect((await stored("tld_1")).hold_reason).toBe("NEEDS_NAME");
  });

  it("a brand with no deal at all stops the run as not settled", async () => {
    const out = await go({ rows: [contact({ brand: "Nobody Knows" })] });
    expect(out.code).toBe(2);
    expect(out.text).toContain("no-such-brand 1");
  });

  it("stops by name, writing nothing, without a key, against local data, or on a bad input file", async () => {
    await deal("tld_1", "Quill Field");
    const cases: [Parameters<typeof go>[0], string][] = [
      [{ apiKey: "" }, "NO_NEVERBOUNCE_KEY"],
      [{ local: true }, "LOCAL_APPLY"],
      [{ raw: "not json" }, "CONTACTS_UNREAD"],
      [{ rows: [] }, "CONTACTS_UNREAD"],
      [{ rows: [{ brand: "Quill Field" }] }, "CONTACTS_UNREAD"],
    ];
    for (const [opts, stop] of cases) {
      const out = await go(opts);
      expect(out.code).toBe(2);
      expect(out.text).toContain(`NAMED STOP [${stop}]`);
    }
    expect(asked).toEqual([]);
    expect((await stored("tld_1")).hold_reason).toBe("NEEDS_NAME");
  });

  it("the command itself starts under vite-node and refuses a flag it does not know", () => {
    let out = "", code = 0;
    try {
      out = execFileSync("npx", ["--no-install", "vite-node", "scripts/ops/apply-sponsor-names.mjs", "--send"], { encoding: "utf8", timeout: 60_000 });
    } catch (err: any) {
      code = err.status;
      out = String(err.stdout);
    }
    expect(code).toBe(2);
    expect(out).toContain("NAMED STOP [UNKNOWN_FLAG]");
  });
});

describe("correcting a contact this run wrote, when the page prints another address", () => {
  const OLD = `pat.example@${DOMAIN}`;
  const NEW = `pjexample@${DOMAIN}`;
  const rows = [contact({ guess_email: NEW })];
  /** A deal as an earlier run leaves it: the input's name and page, on a name pattern, nothing sent. */
  const written = (over: Record<string, string | null> = {}) =>
    deal("tld_1", "Quill Field", { contact_name: "Pat Example", contact_email: OLD, contact_source_url: PAGE, hold_reason: null, ...over });
  const email = async () => (await stored("tld_1")).contact_email;

  it("replaces the guess an earlier run wrote with the printed address, reads it back, and a rerun does nothing", async () => {
    await deal("tld_1", "Quill Field");
    await go();
    const guess = await email();
    expect(guess).toBe(`pexample@${DOMAIN}`);

    asked = [];
    const dry = await go({ apply: false, rows, page: printed(NEW) });
    expect(dry.text).toContain("would-correct 1");
    expect(asked).toEqual([]);
    expect(await email()).toBe(guess);

    const out = await go({ rows, page: printed(NEW) });
    expect(out.code).toBe(0);
    expect(out.text).toContain("corrected 1");
    expect(out.text).toContain(`it replaces ${guess}`);
    expect(asked).toEqual([NEW]);
    expect(await email()).toBe(NEW);

    expect((await go({ rows, page: printed(NEW) })).text).toContain("nothing-to-do 1");
  });

  /** An unsent email to the old address, already approved. */
  const draft = async () => {
    await t.db.prepare("INSERT INTO external_effect_request (id, effect_type, destination, payload_json, state, requested_by_type, requested_by_id) VALUES ('eer_1','email.send',?1,'{}','APPROVED','SYSTEM','test')").bind(OLD).run();
    await t.db.prepare("INSERT INTO approval_card (id, action_key, object_type, object_id, title, requested_by_type, requested_by_id, required_approver_roles_json, state) VALUES ('apc_1', (SELECT key FROM action_type LIMIT 1), 'tlc_drip_message', 'tdm_1', 't', 'SYSTEM', 'test', '[]', 'approved')").run();
    await t.db.prepare("INSERT INTO tlc_drip_message (id, deal_id, step, subject, body, state, effect_request_id, approval_card_id) VALUES ('tdm_1','tld_1',0,'s','b','AWAITING_APPROVAL','eer_1','apc_1')").run();
  };

  it("takes the yes back from an unsent email to the old address", async () => {
    await written();
    await draft();
    const out = await go({ rows, page: printed(NEW) });
    expect(out.text).toContain("1 unsent draft to the old address withdrawn");
    const [drip] = (await run("SELECT state, held_reason FROM tlc_drip_message")) as any[];
    expect(drip.state).toBe("HELD");
    expect(drip.held_reason).toMatch(/^WITHDRAWN /);
    expect(await run("SELECT state FROM external_effect_request")).toEqual([{ state: "DENIED" }]);
    expect(await run("SELECT state FROM approval_card")).toEqual([{ state: "rejected" }]);
    expect(await email()).toBe(NEW);
  });

  it.each([
    ["another address a person typed", { contact_email: `hello.pat@${DOMAIN}` }],
    ["another source page", { contact_source_url: `https://${DOMAIN}/about` }],
    ["another name", { contact_name: "Sam Sample" }],
    ["a deal already emailed", { first_sent_at: "2026-12-01T00:00:00.000Z" }],
  ])("never touches a contact it did not write: %s", async (_what, over) => {
    await written(over);
    const before = await email();
    const out = await go({ rows, page: printed(NEW) });
    expect(out.text).toContain("nothing-to-do 1");
    expect(asked).toEqual([]);
    expect(await email()).toBe(before);
  });

  it("leaves its own earlier address when the page prints that one too", async () => {
    await written();
    const out = await go({ rows, page: `${printed(NEW)} or ${OLD}` });
    expect(out.text).toContain("nothing-to-do 1");
    expect(await email()).toBe(OLD);
  });

  it("keeps the old address, saying so, when NeverBounce refuses the printed one, does not answer, or the address is another brand's", async () => {
    await written();
    const down = await go({ rows, page: printed(NEW), verdict: () => "down" });
    expect(down.code).toBe(2);
    expect(down.text).toContain("unsure 1");
    const refused = await go({ rows, page: printed(NEW), verdict: () => "invalid" });
    expect(refused.text).toContain("held 1");
    expect(refused.text).toContain(`the deal still carries ${OLD}`);
    expect(await email()).toBe(OLD);

    await t.db.prepare("DELETE FROM tlc_address_check").run();
    await deal("tld_2", "Other Brand", { hold_reason: null, contact_email: NEW });
    const taken = await go({ rows, page: printed(NEW) });
    expect(taken.text).toContain("not written");
    expect(await email()).toBe(OLD);
  });

  it("a correction that cannot be written leaves the draft and its yes alone", async () => {
    await written();
    await draft();
    await deal("tld_2", "Other Brand", { hold_reason: null, contact_email: NEW });
    expect((await go({ rows, page: printed(NEW) })).text).toContain("already another brand's in that club");
    expect(await run("SELECT state FROM tlc_drip_message")).toEqual([{ state: "AWAITING_APPROVAL" }]);
    expect(await run("SELECT state FROM approval_card")).toEqual([{ state: "approved" }]);
  });
});
