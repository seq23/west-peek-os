import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, type TestDb } from "./helpers/db";
// @ts-expect-error — a plain .mjs script with no type declarations.
import { checkSponsorAddresses, GIVE_UP_AFTER } from "../scripts/ops/sponsor-address-check.mjs";

/**
 * The one-shot address check before the sponsor plan is loaded, against the real schema, with a fake NeverBounce.
 * Made-up companies and people only.
 */

let t: TestDb;
let dir: string;
let contactsFile: string;
let listFile: string;
const statements: string[] = [];
let asked: string[] = [];

const run = async (q: string) => {
  statements.push(q);
  return (await t.db.prepare(q).all()).results as any[];
};
const file = (name: string, text: string) => {
  const p = path.join(dir, name);
  writeFileSync(p, text);
  return p;
};
const person = (who: string, company: string, email = `${who}@${company}.example`) => ({ brand: company, name: `${who} Example`, email, source: `https://${company}.example/team` });
const contactsOf = (...contacts: object[]) => file("contacts.json", JSON.stringify({ price_usd: 1200, keep_usd: 300, contacts }));

/** The long list: two loadable people, one with no published source, one with no address, one at a role inbox. */
const row = (n: number, company: string, address: string, source: string) =>
  `| ${n} | ${company} | P Example | Lead | ${address} | ${source} | https://why.example | topic | 1, seat ${n} |`;
const email = (company: string, to: string) => `### ${company}: P Example\n${to ? `To: ${to}\n` : ""}Subject: A made-up question\n\n\`\`\`\nHi,\n\nMade up.\n\`\`\`\n`;
const LIST = [
  "# Made-up list", "",
  "| # | Company | Person | Title | Address | Address source | Reason source | Topic | Evening and seat |",
  row(1, "Moss", "mo@moss.example", "https://moss.example/team"),
  row(2, "Reed", "Ray@Reed.example", "https://reed.example/team"),
  row(3, "Sage", "sid@sage.example", "not published"),
  row(4, "Teak", "press@teak.example", "https://teak.example/team"),
  "", "## Emails", "", "Every email ends with this:", "```", "Sam Sender", "```", "",
  email("Moss", "mo@moss.example"), email("Reed", "ray@reed.example"), email("Sage", "sid@sage.example"),
  email("Teak", "press@teak.example"), email("Umber", ""),
].join("\n");

const nb = (answer: (address: string) => object | Response | Error = () => ({ status: "success", result: "valid" })) =>
  (async (url: string) => {
    const address = new URL(url).searchParams.get("email")!;
    asked.push(address);
    const a = answer(address);
    if (a instanceof Error) throw a;
    return a instanceof Response ? a : new Response(JSON.stringify(a), { status: 200 });
  }) as unknown as typeof fetch;

const check = (more: object = {}) => checkSponsorAddresses({ run, contacts: contactsFile, list: listFile, apiKey: "nb_test", fetchImpl: nb(), ...more });
const storedRows = async () => (await t.db.prepare("SELECT email, result, source FROM tlc_address_check ORDER BY email").all()).results as any[];
const text = (out: { lines: string[] }) => out.lines.join("\n");

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await disposeTestDb(t);
});
beforeEach(async () => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), "nbcheck-"));
  contactsFile = contactsOf(person("ann", "quill"), person("bo", "fern"), person("mo", "moss", "MO@moss.example"), person("hello", "ivy"));
  listFile = file("list.md", LIST);
  await t.db.prepare("DELETE FROM tlc_address_check").run();
  statements.length = 0;
  asked = [];
});

describe("the sponsor address check", () => {
  it("without --apply asks nothing, writes nothing, and counts what it would ask and spend", async () => {
    const out = await check();
    expect(out.code).toBe(0);
    expect(asked).toEqual([]);
    expect(await storedRows()).toEqual([]);
    expect(text(out)).toContain("read: 9 people, 7 different addresses");
    expect(text(out)).toContain("not checked: role inbox 2, no published source 1, not an address 0, person with no address 1");
    expect(text(out)).toContain("would ask NeverBounce about 4 addresses: up to 4 credits");
    expect(statements.filter((q) => !q.startsWith("SELECT"))).toEqual([]);
  });

  it("with --apply asks each loadable address once, stores each answer, and never buys a stored one again", async () => {
    const answers: Record<string, string> = { "ann@quill.example": "valid", "bo@fern.example": "invalid", "mo@moss.example": "catchall", "ray@reed.example": "unknown" };
    const first = await check({ apply: true, fetchImpl: nb((a) => ({ status: "success", result: answers[a] })) });
    expect(first.code).toBe(0);
    expect(asked.sort()).toEqual(Object.keys(answers).sort());
    expect(await storedRows()).toEqual(Object.entries(answers).map(([e, result]) => ({ email: e, result, source: "neverbounce" })));
    expect(text(first)).toContain("already stored: 0 (valid 0, invalid 0, disposable 0, catchall 0, unknown 0)");
    expect(text(first)).toContain("checked now: 4 (valid 1, invalid 1, disposable 0, catchall 1, unknown 1)");
    expect(text(first)).toContain("stored valid, of these files' addresses: 1 of 4");

    asked = [];
    const again = await check({ apply: true });
    expect(again.code).toBe(0);
    expect(asked).toEqual([]);
    expect(text(again)).toContain("already stored: 4 (valid 1, invalid 1, disposable 0, catchall 1, unknown 1)");
    expect(text(again)).toContain("checked now: 0");
    expect(text(again)).toContain("stored valid, of these files' addresses: 1 of 4");
  });

  it("writes nothing but the answers: no email, no deal, no follow-up", async () => {
    await check({ apply: true });
    const writes = statements.filter((q) => !q.startsWith("SELECT"));
    expect(writes).toHaveLength(4);
    for (const q of writes) expect(q).toMatch(/^INSERT INTO tlc_address_check /);
  });

  it("prints counts only, never an address, a name or a company", async () => {
    for (const apply of [false, true, true]) {
      const out = await check({ apply });
      expect(text(out)).not.toMatch(/@|example|quill|fern|moss|reed|sage|teak|umber|ivy|\bann\b|Sender/i);
    }
  });

  it.each([
    ["a refused key", () => ({ status: "auth_failure", message: "bad key for ann@quill.example" }), "auth_failure"],
    ["a server error", () => new Response("", { status: 503 }), "HTTP 503"],
    ["no network", () => new Error("ECONNRESET ann@quill.example"), "no answer (network or timeout)"],
  ])(`with %s it stores nothing, gives up after ${GIVE_UP_AFTER} and does not exit 0`, async (_name, answer, why) => {
    const out = await check({ apply: true, fetchImpl: nb(answer) });
    expect(out.code).toBe(2);
    expect(asked).toHaveLength(GIVE_UP_AFTER);
    expect(await storedRows()).toEqual([]);
    expect(text(out)).toContain(`NAMED STOP [NEVERBOUNCE_NOT_ASKED] 4 have no stored answer (NeverBounce said: ${why})`);
    expect(text(out)).not.toMatch(/@|quill/);
  });

  it("one address with no answer is left unstored, the others are still checked, and the run is not done", async () => {
    const out = await check({ apply: true, fetchImpl: nb((a) => (a === "bo@fern.example" ? new Error("timeout") : { status: "success", result: "valid" })) });
    expect(out.code).toBe(2);
    expect(asked).toHaveLength(4);
    expect(await storedRows()).toHaveLength(3);
    expect(text(out)).toContain("checked now: 3");
    expect(text(out)).toContain("1 have no stored answer");
  });

  it("with no key it asks nothing", async () => {
    const out = await check({ apply: true, apiKey: undefined });
    expect(out.code).toBe(2);
    expect(asked).toEqual([]);
    expect(text(out)).toContain("NAMED STOP [NO_NEVERBOUNCE_KEY]");
  });

  it("refuses to buy answers into the local database, where the next real run would not see them", async () => {
    const out = await check({ apply: true, local: true });
    expect(out.code).toBe(2);
    expect(asked).toEqual([]);
    expect(statements).toEqual([]);
    expect(text(out)).toContain("NAMED STOP [LOCAL_APPLY]");
  });

  it("when the stored answers cannot be read it buys nothing, and never prints the failed statement", async () => {
    for (const apply of [false, true]) {
      const out = await check({ apply, run: async (q: string) => { throw new Error(`Command failed: ${q}`); } });
      expect(out.code).toBe(2);
      expect(asked).toEqual([]);
      expect(text(out)).toContain("NAMED STOP [STORE_UNREAD] the stored answers could not be read");
      // A read that failed is not "nothing stored": no count of what it would buy.
      expect(text(out)).not.toMatch(/already stored|would ask/);
      expect(text(out)).not.toContain("@");
    }
  });

  it("when a bought answer cannot be stored it stops before buying more", async () => {
    const out = await check({ apply: true, run: async (q: string) => { if (q.startsWith("INSERT")) throw new Error(`Command failed: ${q}`); return run(q); } });
    expect(out.code).toBe(2);
    expect(asked).toHaveLength(1);
    expect(text(out)).toContain("NAMED STOP [ANSWER_NOT_STORED] 1 answer was bought and could not be stored");
    expect(text(out)).not.toContain("@");
  });

  it("when the database stops answering between addresses it stops asking", async () => {
    let selects = 0;
    const out = await check({ apply: true, run: async (q: string) => { if (q.startsWith("SELECT") && ++selects > 2) throw new Error("gone"); return run(q); } });
    expect(out.code).toBe(2);
    expect(asked).toHaveLength(1);
    expect(text(out)).toContain("NAMED STOP [STORE_UNREAD] the database stopped answering");
  });

  it("a file it cannot read, or one that holds nobody, is a stop that quotes nothing from the file", async () => {
    const cases: [object, string][] = [
      [{ contacts: file("bad.json", '{"contacts": [ann@quill.example') }, "CONTACTS_UNREAD"],
      [{ contacts: file("nosource.json", JSON.stringify({ price_usd: 1200, keep_usd: 300, contacts: [{ brand: "Quill", name: "Ann", email: "ann@quill.example" }] })) }, "CONTACTS_UNREAD"],
      [{ list: file("bad.md", "## Emails\n\nQuill ann@quill.example") }, "LIST_UNREAD"],
      [{ contacts: path.join(dir, "not-there.json") }, "CONTACTS_UNREAD"],
      [{ contacts: undefined, list: undefined }, "NO_INPUT"],
    ];
    for (const [more, name] of cases) {
      const out = await check({ apply: true, ...more });
      expect(out.code, name).toBe(2);
      expect(text(out)).toContain(`NAMED STOP [${name}]`);
      expect(text(out)).not.toMatch(/quill|@/i);
    }
    const nobody = await checkSponsorAddresses({ run, contacts: contactsOf(), apply: true, apiKey: "nb_test", fetchImpl: nb() });
    expect(nobody.code).toBe(2);
    expect(text(nobody)).toContain("NAMED STOP [NOTHING_READ]");
    expect(asked).toEqual([]);
  });

  it("the command itself starts under vite-node and stops without input", () => {
    let out = "", code = 0;
    try {
      out = execFileSync(path.resolve("node_modules/.bin/vite-node"), ["scripts/ops/check-sponsor-addresses.mjs", "--apply"], { encoding: "utf8", timeout: 60_000 });
    } catch (err: any) {
      code = err.status;
      out = String(err.stdout);
    }
    expect(code).toBe(2);
    expect(out).toContain("NAMED STOP [NO_INPUT]");
  });
});
