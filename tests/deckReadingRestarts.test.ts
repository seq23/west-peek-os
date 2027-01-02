import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";

/**
 * A deck no model finished reading is tried again (29 Dec 2026). The daily run of 28 Dec read 0 of 7: every one was
 * marked FAILED on that single try, and nothing ever selects a FAILED deck again.
 */

const read = vi.hoisted(() => vi.fn());
vi.mock("../src/worker/services/deckReader", async (original) => ({
  ...(await original<typeof import("../src/worker/services/deckReader")>()),
  readDeck: read,
}));

const { runDeckReading } = await import("../src/worker/services/deckQueue");
const { companyKnowledge, deckStillBeingRead } = await import("../src/worker/services/employeeWork");

const READING = { company_name: null, sector: "Climate", one_liner: null, website: null, stage: null, raising: null, claims: [], missing: [] };
const NO_MODEL = { ok: false as const, retry: true, detail: "no lane could open the file" };

let t: TestDb;
let env: Env;

async function queue(id: string, createdAt = new Date().toISOString()): Promise<void> {
  await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO canonical_company (id, canonical_name, created_by) VALUES ('co_x', 'Example Co', 'test')").run();
  await env.WP_OS_DOCUMENTS!.put(`decks/${id}`, "JVBERi0=");
  await env.WP_OS_DB.prepare(
    "INSERT INTO pending_deck (id, company_id, filename, object_key, bytes, created_at) VALUES (?1, 'co_x', 'deck.pdf', ?2, 5, ?3)",
  )
    .bind(id, `decks/${id}`, createdAt)
    .run();
}
const row = (id: string) =>
  env.WP_OS_DB.prepare("SELECT state, detail FROM pending_deck WHERE id = ?1").bind(id).first<{ state: string; detail: string | null }>();

beforeEach(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_DOCUMENTS: t.docs });
  read.mockReset();
});
afterEach(async () => {
  await disposeTestDb(t);
});

describe("a deck no model finished reading", () => {
  it("stays queued and is read by a later run", async () => {
    await queue("d1");
    read.mockResolvedValueOnce(NO_MODEL).mockResolvedValue({ ok: true, reading: READING });

    expect(await runDeckReading(env)).toMatchObject({ read: 0, failed: 0, retrying: 1 });
    expect(await row("d1")).toEqual({ state: "PENDING", detail: NO_MODEL.detail });

    expect(await runDeckReading(env)).toMatchObject({ read: 1, failed: 0, retrying: 0 });
    expect((await row("d1"))!.state).toBe("READ");
  });

  it("does not hold the analyst's card while it waits, and says the deck is unread", async () => {
    await queue("d1");
    read.mockResolvedValue(NO_MODEL);
    expect(await deckStillBeingRead(env, "Deck: Example Co", "card")).not.toBeNull();
    await runDeckReading(env);
    expect(await deckStillBeingRead(env, "Deck: Example Co", "card")).toBeNull();
    expect((await companyKnowledge(env, "Deck: Example Co", "card")).join("\n")).toMatch(/could NOT be read: no lane/);
  });

  it("is given up after a week, with the reason", async () => {
    await queue("d1", new Date(Date.now() - 8 * 86_400_000).toISOString());
    read.mockResolvedValue(NO_MODEL);
    expect(await runDeckReading(env)).toMatchObject({ failed: 1, retrying: 0 });
    expect(await row("d1")).toEqual({ state: "FAILED", detail: NO_MODEL.detail });
  });

  it.each(["READ", "FAILED"])("records a late %s result on the completed assessment", async (state) => {
    await env.WP_OS_DB.prepare(
      "INSERT INTO work_card (id, title, description, state, created_by) VALUES ('wc_deck', 'Example assessment', 'Initial assessment.', 'DONE', 'test')",
    ).run();
    await queue("d1", new Date(Date.now() - 8 * 86_400_000).toISOString());
    await env.WP_OS_DB.prepare("UPDATE pending_deck SET work_card_id = 'wc_deck' WHERE id = 'd1'").run();
    read.mockResolvedValue(state === "READ"
      ? { ok: true, reading: { ...READING, claims: ["A synthetic pilot is underway."] } }
      : NO_MODEL);

    await runDeckReading(env);

    expect((await row("d1"))?.state).toBe(state);
    const card = await env.WP_OS_DB.prepare("SELECT state, description, next_action FROM work_card WHERE id = 'wc_deck'").first();
    expect(card).toEqual({
      state: "DONE",
      description: expect.stringContaining(state === "READ" ? "A synthetic pilot is underway." : NO_MODEL.detail),
      next_action: null,
    });
    expect(card?.description).toMatch(/^Initial assessment\./);
  });

  it("never keeps a newly arrived deck out of the run", async () => {
    for (let i = 0; i < 8; i += 1) await queue(`old${i}`, new Date(Date.now() - 3_600_000).toISOString());
    read.mockResolvedValue(NO_MODEL);
    await runDeckReading(env);
    await queue("new");
    read.mockReset();
    read.mockResolvedValue({ ok: true, reading: READING });
    await runDeckReading(env);
    expect((await row("new"))!.state).toBe("READ");
  });

  it("read late, never replaces what a newer deck said, and still fills what is empty", async () => {
    await queue("older", new Date(Date.now() - 3_600_000).toISOString());
    read.mockResolvedValueOnce(NO_MODEL);
    await runDeckReading(env);
    await queue("newer");
    // The newer deck goes first; the older one is read after it, in the same run.
    read
      .mockResolvedValueOnce({ ok: true, reading: { ...READING, sector: "Fintech" } })
      .mockResolvedValueOnce({ ok: true, reading: { ...READING, sector: "Climate", website: "https://example.com" } });
    expect(await runDeckReading(env)).toMatchObject({ read: 2 });
    expect(await env.WP_OS_DB.prepare("SELECT sector, website FROM canonical_company WHERE id = 'co_x'").first()).toEqual({
      sector: "Fintech",
      website: "https://example.com",
    });
  });

  it("still failing, never hides a newer deck that was read", async () => {
    await queue("older", new Date(Date.now() - 3_600_000).toISOString());
    read.mockResolvedValueOnce(NO_MODEL);
    await runDeckReading(env);
    await queue("newer");
    read.mockResolvedValueOnce({ ok: true, reading: READING }).mockResolvedValueOnce(NO_MODEL);
    expect(await runDeckReading(env)).toMatchObject({ read: 1, retrying: 1 });
    expect((await companyKnowledge(env, "Deck: Example Co", "card")).join("\n")).not.toMatch(/could NOT be read/);
  });
});

describe("a company name longer than D1's 50-byte pattern limit", () => {
  const name = "Example Northern Lantern Orchard Robotics and Storage Cooperative";

  it("is found by its whole name, past the pattern limit", async () => {
    await env.WP_OS_DB.prepare("INSERT INTO canonical_company (id, canonical_name, sector, created_by) VALUES ('co_long', ?1, 'Robotics', 'test')")
      .bind(`${name} Holdings`)
      .run();
    expect(new TextEncoder().encode(name).length).toBeGreaterThan(50);
    for (const title of [`Deck: ${name} Holdings`, `Scouted: ${name.toUpperCase()} HOLDINGS`]) {
      expect((await companyKnowledge(env, title, "card")).join("\n")).toMatch(/sector Robotics/);
    }
    expect(await companyKnowledge(env, "Deal flow: Lantern Orchard", "card")).toEqual([]);
  });

  it("is never taken for a company that only starts with the same words", async () => {
    await env.WP_OS_DB.prepare(
      "INSERT INTO canonical_company (id, canonical_name, sector, created_by) VALUES ('co_bio', 'Example Quill Bio', 'Biotech', 'test'), ('co_quill', 'Example Quill', 'Software', 'test'), ('co_stack', 'Example Stack Deck', 'Design', 'test')",
    ).run();
    await env.WP_OS_DB.prepare("INSERT INTO pending_deck (id, work_card_id, company_id, object_key, filename, bytes, state) VALUES ('d_bio', NULL, 'co_bio', 'decks/d_bio', 'bio.pdf', 10, 'PENDING')").run();
    const known = (await companyKnowledge(env, "Deck: Example Quill", "card")).join("\n");
    expect(known).toMatch(/sector Software/);
    expect(known).not.toMatch(/sector Biotech/);
    expect(await deckStillBeingRead(env, "Deck: Example Quill", "card")).toBeNull();
    await env.WP_OS_DB.prepare("DELETE FROM canonical_company WHERE id = 'co_quill'").run();
    expect(await companyKnowledge(env, "Deal flow: Example Quill", "card")).toEqual([]);
    // A name that itself ends in "Deck" is still its own company.
    expect((await companyKnowledge(env, "Deck: Example Stack Deck", "card")).join("\n")).toMatch(/sector Design/);
  });
});

describe("a deck whose file is the trouble", () => {
  it("is FAILED at once", async () => {
    await queue("d1");
    await env.WP_OS_DOCUMENTS!.delete("decks/d1");
    expect(await runDeckReading(env)).toMatchObject({ failed: 1, retrying: 0 });
    expect((await row("d1"))!.state).toBe("FAILED");
  });
});
