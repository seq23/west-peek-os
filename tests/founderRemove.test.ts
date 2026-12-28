/**
 * A delete-my-info request reaches the founder records: the submission row, the deck and the queued copy of the deck.
 * Only the asked-for person's, and anything that could not be read is said, never reported as done.
 * Every founder and company here is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { fileFounderSubmission, type FounderHandoff } from "../src/worker/services/founderDoor";
import { intakeDealFromEmail } from "../src/worker/services/dealIntake";
// @ts-expect-error a plain node script, no types
import { removeFounder, wranglerObjects } from "../scripts/ops/founder-remove.mjs";

let t: TestDb;
let env: Env;

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_DOCUMENTS: t.docs });
});
afterAll(async () => {
  await disposeTestDb(t);
});

const run = async (sql: string) => (await t.db.prepare(sql).all()).results;
const objects = {
  get: async (key: string) => {
    const o = await t.docs.get(key);
    return o ? Buffer.from(await o.arrayBuffer()) : null;
  },
  delete: async (key: string) => {
    await t.docs.delete(key);
  },
};

let n = 0;
async function apply(
  who: string,
  company: string,
  deck: string | null,
  fields: Record<string, unknown> = {},
  filename = `${company}.pdf`,
) {
  n += 1;
  const id = `sub_rm_${String(n).padStart(6, "0")}`;
  const handoff: FounderHandoff = {
    submission_id: id,
    form: "founder_apply",
    host: "westpeek.ventures",
    lane: "checked",
    test: false,
    fields: { name: "Invented Person", email: who, company, ...fields },
    ...(deck ? { deck: { filename, content: btoa(deck) } } : {}),
  };
  expect(await fileFounderSubmission(env, handoff)).toMatchObject({ ok: true });
  return id;
}

const rowsFor = async (id: string) => (await run(`SELECT submission_id FROM founder_submission WHERE submission_id = '${id}'`)).length;
const companyOf = async (id: string) =>
  ((await run(`SELECT company_id FROM founder_submission WHERE submission_id = '${id}'`)) as { company_id: string }[])[0]!.company_id;
const queuedFor = async (company: string) =>
  (await run(`SELECT object_key FROM pending_deck WHERE company_id = '${company}'`)) as { object_key: string }[];
const hasDeck = async (id: string) => (await t.docs.head(`founder-decks/${id}.pdf`)) !== null;

describe("removing one founder", () => {
  it("lists without removing, then removes the row, the deck and the queued copy, and nobody else's", async () => {
    const gone = await apply("Gone@Invented.example", "Amber Kite", "%PDF-1.4 their deck");
    // The other person mentions the address: that is not their application.
    const kept = await apply("kept@invented.example", "Blue Harbor", "%PDF-1.4 another deck", {
      description: "Co-founder is gone@invented.example",
    });
    const goneCompany = await companyOf(gone);
    const keptCompany = await companyOf(kept);
    const [copy] = await queuedFor(goneCompany);
    expect(copy).toBeDefined();

    const dry = await removeFounder({ run, objects, email: "gone@invented.example" });
    expect(dry.code).toBe(0);
    expect(dry.lines.join("\n")).toContain("would remove the submission, its deck, 1 queued copy");
    expect(await rowsFor(gone)).toBe(1);
    expect(await hasDeck(gone)).toBe(true);

    const done = await removeFounder({ run, objects, email: " gone@invented.example ", apply: true });
    expect(done.code).toBe(0);
    expect(await rowsFor(gone)).toBe(0);
    expect(await hasDeck(gone)).toBe(false);
    expect(await queuedFor(goneCompany)).toEqual([]);
    expect(await t.docs.head(copy!.object_key)).toBeNull();
    // The company is a business record: it stays, and is named.
    expect(done.lines.join("\n")).toContain(`company ${goneCompany}`);

    expect(await rowsFor(kept)).toBe(1);
    expect(await hasDeck(kept)).toBe(true);
    expect((await queuedFor(keptCompany)).length).toBe(1);
  });

  it("leaves a different file queued on the same company", async () => {
    const first = await apply("one@invented.example", "Cedar Loom", "%PDF-1.4 first founder");
    const second = await apply("two@invented.example", "Cedar Loom", "%PDF-1.4 second founder, another file");
    const company = await companyOf(first);
    expect(await companyOf(second)).toBe(company);
    expect((await queuedFor(company)).length).toBe(2);
    const out = await removeFounder({ run, objects, email: "one@invented.example", apply: true });
    expect(out.code).toBe(0);
    expect(out.lines.join("\n")).toContain("left queued copy");
    expect((await queuedFor(company)).length).toBe(1);
    expect(await hasDeck(second)).toBe(true);
    expect(await rowsFor(second)).toBe(1);
  });

  it("keeps both queued copies when two founders sent the same file, and says a person decides", async () => {
    const first = await apply("twin-a@invented.example", "Garnet Pier", "%PDF-1.4 the shared deck");
    const second = await apply("twin-b@invented.example", "Garnet Pier", "%PDF-1.4 the shared deck");
    const company = await companyOf(first);
    const copies = await queuedFor(company);
    expect(copies.length).toBe(2);

    const out = await removeFounder({ run, objects, email: "twin-a@invented.example", apply: true });
    expect(out.code).toBe(2);
    const said = out.lines.join("\n");
    expect(said).toContain(`NOT SETTLED: kept queued copies`);
    expect(said).toContain(`submission ${second} could own it too`);
    for (const copy of copies) {
      expect(said).toContain(copy.object_key);
      expect(await t.docs.head(copy.object_key)).not.toBeNull();
    }
    expect((await queuedFor(company)).length).toBe(2);
    // What is certainly theirs still goes.
    expect(await rowsFor(first)).toBe(0);
    expect(await hasDeck(first)).toBe(false);
    expect(await rowsFor(second)).toBe(1);
    expect(await hasDeck(second)).toBe(true);
    // Everything that stays is named.
    for (const kept of ["sector, one-liner, website or other name", "description included", "deck reader's own card", "email the form sent"]) {
      expect(said).toContain(kept);
    }
  });

  it("keeps a copy of the same file queued under another name", async () => {
    const first = await apply("name-a@invented.example", "Heron Vale", "%PDF-1.4 one file two names");
    await apply("name-b@invented.example", "Heron Vale", "%PDF-1.4 one file two names", {}, "another-name.pdf");
    const company = await companyOf(first);
    const out = await removeFounder({ run, objects, email: "name-a@invented.example", apply: true });
    expect(out.code).toBe(2);
    expect(out.lines.join("\n")).toContain("the same file under another name");
    const after = await run(`SELECT filename FROM pending_deck WHERE company_id = '${company}'`);
    expect(after).toEqual([{ filename: "another-name.pdf" }]);
  });

  it("keeps a copy that the same file arriving by email could own", async () => {
    const id = await apply("mailed@invented.example", "Iris Ford", "%PDF-1.4 also forwarded");
    const company = await companyOf(id);
    const content = btoa("%PDF-1.4 also forwarded");
    await intakeDealFromEmail(env, {
      company: "Iris Ford",
      from: "partner@invented.example",
      isDeck: true,
      raw: "Forwarding their deck",
      attachments: [{ filename: "Iris Ford.pdf", mediaType: "application/pdf", dataBase64: content, bytes: atob(content).length }],
    } as Parameters<typeof intakeDealFromEmail>[1]);
    expect((await queuedFor(company)).length).toBe(2);
    const out = await removeFounder({ run, objects, email: "mailed@invented.example", apply: true });
    expect(out.code).toBe(2);
    expect(out.lines.join("\n")).toContain("could own it too");
    expect((await queuedFor(company)).length).toBe(2);
  });

  it("removes both of one person's submissions when they sent two different decks", async () => {
    const first = await apply("again@invented.example", "Juniper Hall", "%PDF-1.4 version one");
    const second = await apply("again@invented.example", "Juniper Hall", "%PDF-1.4 version two");
    const company = await companyOf(first);
    const out = await removeFounder({ run, objects, email: "again@invented.example", apply: true });
    expect(out.code).toBe(0);
    expect(await queuedFor(company)).toEqual([]);
    expect(await rowsFor(first)).toBe(0);
    expect(await rowsFor(second)).toBe(0);
  });

  it("keeps the row and stops by name when a deck cannot be read or deleted", async () => {
    const id = await apply("stuck@invented.example", "Delta Fern", "%PDF-1.4 stuck deck");
    const unreadable = { ...objects, get: async () => Promise.reject(new Error("storage did not answer")) };
    const read = await removeFounder({ run, objects: unreadable, email: "stuck@invented.example", apply: true });
    expect(read.code).toBe(2);
    expect(read.lines.join("\n")).toContain("FOUNDER_REMOVE_NOT_FINISHED");
    expect(await rowsFor(id)).toBe(1);

    const undeletable = { ...objects, delete: async () => Promise.reject(new Error("delete refused")) };
    const del = await removeFounder({ run, objects: undeletable, email: "stuck@invented.example", apply: true });
    expect(del.code).toBe(2);
    expect(del.lines.join("\n")).toContain("0 removed, 1 not settled");
    expect(await rowsFor(id)).toBe(1);
    expect(await hasDeck(id)).toBe(true);
  });

  it("asks a person when the stored deck is already gone but a copy with its name is still queued", async () => {
    const id = await apply("lost@invented.example", "Ember Quay", "%PDF-1.4 lost deck");
    await t.docs.delete(`founder-decks/${id}.pdf`);
    const out = await removeFounder({ run, objects, email: "lost@invented.example", apply: true });
    expect(out.code).toBe(2);
    expect(out.lines.join("\n")).toContain("remove it by hand");
    expect(await rowsFor(id)).toBe(1);
  });

  it("waits for a filing that is still running", async () => {
    const id = await apply("busy@invented.example", "Fox Meadow", null);
    const claimed = new Date().toISOString();
    await t.db.prepare("UPDATE founder_submission SET status = 'RECEIVED', claimed_at = ?2 WHERE submission_id = ?1").bind(id, claimed).run();
    const out = await removeFounder({ run, objects, email: "busy@invented.example", apply: true });
    expect(out.code).toBe(2);
    expect(await rowsFor(id)).toBe(1);
    const later = await removeFounder({ run, objects, email: "busy@invented.example", apply: true, now: Date.parse(claimed) + 600_000 });
    expect(later.code).toBe(0);
    expect(await rowsFor(id)).toBe(0);
  });

  it("never says done when the database will not answer, and needs a whole address", async () => {
    const dead = async () => Promise.reject(new Error("D1 is down"));
    const out = await removeFounder({ run: dead, objects, email: "gone@invented.example", apply: true });
    expect(out.code).toBe(2);
    expect(out.lines[0]).toContain("FOUNDER_REMOVE_UNREADABLE");
    expect((await removeFounder({ run: dead, objects, email: "invented.example" })).lines[0]).toContain("NO_EMAIL");
  });

  it("reads 'no such object' as missing and any other wrangler failure as unknown", async () => {
    const failing = (stderr: string) => () => {
      throw Object.assign(new Error("wrangler failed"), { stderr });
    };
    expect(await wranglerObjects(failing("✘ [ERROR] The specified key does not exist.")).get("founder-decks/x.pdf")).toBeNull();
    await expect(wranglerObjects(failing("Authentication error [code: 10000]")).get("founder-decks/x.pdf")).rejects.toThrow();
  });
});
