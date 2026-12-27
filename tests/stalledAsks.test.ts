/**
 * The list of stalled partner asks (scripts/ops/stalled-asks.mjs). Run against the real schema (every migration), with
 * GitHub and the sites faked: what must hold is that an unread query is never "none", a preview sent by hand is never
 * "lost", nothing can be written, and no word of a partner's mail reaches the output.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error — a plain .mjs script with no type declarations.
import { inline, pageStatus, readingOf, readStalled, render, selectOnlyDb } from "../scripts/ops/stalled-asks-list.mjs";
import { PARTNER_EMAILS } from "../src/shared/registry/partners";
import handSent from "../src/shared/hand-sent-previews.json";
import { createTestDb, disposeTestDb, type TestDb } from "./helpers/db";

const ROOT = path.join(import.meta.dirname, "..");
const NOW = new Date("2026-12-26T12:00:00.000Z");
const GREEN = "2026-12-20T10:00:00.000Z";
const PARTNER = PARTNER_EMAILS[0]!;
const HAND = handSent.sent[0]!;
const SECRET = "Zyxwv-private-words";

let t: TestDb;
const sql = async (text: string, ...values: unknown[]) => void (await t.db.prepare(text).bind(...values).run());
const query = async (text: string) => (await t.db.prepare(text).all()).results;

async function card(id: string, o: { state?: string; block?: string; by?: string | null; updated?: string; kind?: string } = {}) {
  await sql(
    `INSERT INTO work_card (id, title, state, created_by, created_at, updated_at, kind, block_reason, block_who, requested_by_email, block_trying, block_stopped, block_needed, block_actions_json)
     VALUES (?1, ?2, ?3, 'fu_test', '2026-12-01T00:00:00.000Z', ?4, ?5, ?6, ?7, ?8, ?2, ?2, ?2, '["answer"]')`,
    id, SECRET, o.state ?? "BLOCKED", o.updated ?? "2026-12-22T00:00:00.000Z", o.kind ?? "WEB_PROPERTY_CHANGE",
    o.block === undefined ? "a_question_for_you" : o.block, "SCOOTER", o.by === undefined ? PARTNER : o.by,
  );
}

async function web(id: string, o: { pr?: number; green?: string; landed?: string | null; head?: string | null; pages?: string } = {}) {
  await sql(
    `INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, pr_url, check_state, check_green_at, preview_only, head_sha, landed_at, merge_sha, changed_pages_json)
     VALUES (?1, 'seq23/site', 'site.example', ?2, ?3, 'GREEN', ?4, 1, ?5, ?6, ?7, ?8)`,
    id, SECRET, `https://github.com/seq23/site/pull/${o.pr ?? 1}`, o.green ?? GREEN, o.head ?? null, o.landed ?? null, o.landed ? "abc" : null, o.pages ?? '["/new"]',
  );
}

async function sent(cardId: string, cause: string, at: string) {
  await sql("INSERT INTO work_card_notice (id, work_card_id, kind, cause, sent_to, sent, sent_at) VALUES (?1, ?2, 'PREVIEW', ?3, ?4, 1, ?5)",
    `n_${cardId}_${at}`, cardId, cause, PARTNER, at);
}

async function message(id: string, o: { card?: string | null; decision?: object | null; reading?: object; at?: string; from?: string } = {}) {
  await sql(
    "INSERT INTO inbound_message (id, message_id, r2_key, from_address, subject, received_at, work_card_id) VALUES (?1, ?2, ?1, ?3, ?4, ?5, ?6)",
    id, `<${id}>`, o.from ?? PARTNER, SECRET, o.at ?? "2026-12-21T00:00:00.000Z", o.card ?? null,
  );
  if (o.card && (o.decision !== undefined || o.reading)) {
    await sql(
      "INSERT INTO partner_understood (inbound_message_id, work_card_id, partner_email, state, brief_json) VALUES (?1, ?2, ?3, 'SENT', ?4)",
      id, o.card, PARTNER, JSON.stringify({ words: SECRET, decision: o.decision ?? null, reading: o.reading }),
    );
  }
}

/** GitHub says `prs[number]` ("open" or "merged"), and nothing at all for a number it was not told. */
function github(prs: Record<number, "open" | "merged">) {
  vi.stubGlobal("fetch", async (url: string) => {
    const state = prs[Number(/pulls\/(\d+)/.exec(url)?.[1])];
    if (!state) return new Response("no", { status: 500 });
    return Response.json(state === "open" ? { state: "open" } : { state: "closed", merged: true, merge_commit_sha: "abc" });
  });
}
const page = async () => 200;
const read = (o: Record<string, unknown> = {}) => readStalled({ query, page, now: NOW, ...o });
type Item = { id: string; owes?: string; follow?: string };
const ids = (items: Item[]) => items.map((i) => i.id);

beforeAll(async () => {
  t = await createTestDb();
  await t.db.prepare("PRAGMA foreign_keys = OFF").run();
  await card("wc_never");
  await web("wc_never", { pr: 1 });
  await card(HAND.card_id);
  await web(HAND.card_id, { pr: 2, green: new Date(Date.parse(HAND.sent_at) - 60_000).toISOString() });
  await card(handSent.sent[1]!.card_id);
  await web(handSent.sent[1]!.card_id, { pr: 6, green: new Date(Date.parse(handSent.sent[1]!.sent_at) + 60_000).toISOString() });
  await card("wc_record");
  await web("wc_record", { pr: 3, head: "h1" });
  await sent("wc_record", "head:h1", "2026-12-20T11:00:00.000Z");
  await card("wc_older");
  await web("wc_older", { pr: 4, head: "h2" });
  await sent("wc_older", "head:h1", "2026-12-19T00:00:00.000Z");
  await card("wc_merged");
  await web("wc_merged", { pr: 5 });
  await sent("wc_merged", GREEN, "2026-12-20T11:00:00.000Z");

  // Closed cards and the messages about them.
  await card("wc_landed", { state: "DONE", block: undefined });
  await web("wc_landed", { pr: 7, landed: "2026-12-22T00:00:00.000Z" });
  await card("wc_closed_unlanded", { state: "DONE" });
  await web("wc_closed_unlanded", { pr: 8 });
  await card("wc_old_done", { state: "DONE", kind: "PARTNER_ASK", updated: "2026-12-10T00:00:00.000Z" });

  await message("inm_live_done", { card: "wc_landed", decision: { kind: "approve" } });
  await message("inm_live_unlanded", { card: "wc_closed_unlanded", decision: null, reading: { live: "go_live" } });
  await message("inm_live_open", { card: "wc_record", decision: { kind: "question", landNow: { part: "all" } } });
  await message("inm_after_close", { card: "wc_old_done", decision: { kind: "change" } });
  await message("inm_no_card", {});
  await card("wc_folded_into", { by: null, state: "OPEN", block: undefined, kind: "PARTNER_ASK" });
  await card("wc_folded", { by: null, state: "CANCELLED", block: undefined, kind: "PARTNER_ASK" });
  await sql("UPDATE work_card SET merged_into_card_id = 'wc_folded_into' WHERE id = 'wc_folded'");
  await message("inm_folded", { card: "wc_folded", decision: { kind: "question" } });
  await message("inm_unread_closed", { card: "wc_landed" });
  await message("inm_thanks", { card: "wc_record", decision: { kind: "nothing" } });
  await message("inm_stranger", { from: "someone@else.example" });
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => await disposeTestDb(t));

const OPEN_PRS = { 1: "open", 2: "open", 3: "open", 4: "open", 5: "merged", 6: "open", 7: "merged", 8: "open" } as const;

describe("previews", () => {
  it("sorts each build by what is on record, and a preview sent by hand is never lost", async () => {
    github(OPEN_PRS);
    const { previews, open, notRead } = await read();
    expect(notRead).toEqual([]);
    expect(ids(previews.SENT_BY_HAND)).toEqual([HAND.card_id]);
    // The hand send covers only builds up to the moment it was sent.
    expect(ids(previews.NEVER_SENT).sort()).toEqual(["wc_never", handSent.sent[1]!.card_id].sort());
    expect(ids(previews.OLDER_BUILD_ONLY)).toEqual(["wc_older"]);
    expect(ids(previews.ON_RECORD).sort()).toEqual(["wc_merged", "wc_record"]);
    const owes = Object.fromEntries((open as Item[]).map((c) => [c.id, c.owes]));
    expect(owes["wc_never"]).toBe("the system: send the preview of this build");
    expect(owes["wc_older"]).toBe("the system: send the preview of this build");
    expect(owes[HAND.card_id]).toBe("SCOOTER: answer the card's question");
    expect(owes["wc_merged"]).toBe("the system: merged already, confirm it is live and close with proof");
    expect(owes["wc_record"]).toBe("check first: inm_live_open was read as put it live");
  });
});

describe("partner messages", () => {
  it("lists what was asked and not shown done, and accounts for every message", async () => {
    github(OPEN_PRS);
    const { asks } = await read();
    const follow = Object.fromEntries((asks.waiting as Item[]).map((a) => [a.id, a.follow]));
    expect(follow).toEqual({
      inm_live_unlanded: "CLOSED_NOT_LANDED",
      inm_live_open: "CARD_OPEN",
      inm_after_close: "SENT_AFTER_IT_CLOSED",
      inm_no_card: "NO_CARD",
    });
    expect(ids(asks.followed).sort()).toEqual(["inm_live_done", "inm_unread_closed"]);
    // A message folded into another card is counted on that card, and the card is in the list.
    expect(ids(asks.openOther)).toEqual(["inm_folded"]);
    expect(ids((await read()).open)).toContain("wc_folded_into");
    expect(asks.nothing).toBe(1);
    expect(asks.messages).toBe(asks.waiting.length + asks.openOther.length + asks.followed.length + asks.nothing);
    const text = render(await read());
    expect(text).toMatch(/Needs a read: no saved reading says what it asks \(1\)\n- inm_no_card/);
    expect(text).toContain("never read (check if one looks missed): inm_unread_closed -> wc_landed");
    // Each row says what the live system says now: the pull request, and what the changed page answers.
    expect(text).toMatch(/- inm_live_unlanded .* · site#8 OPEN · site\.example: 1 of 1 changed pages, 1 answer 200 · next:/);
    expect(text).toContain("wc_never (BLOCKED, 25 days)");
  });

  it("says one day, not one days", () => {
    const text = render({
      notRead: [],
      open: [{ id: "wc_x", kind: "k", partner: "p", state: "OPEN", age: 1, liveProof: null, sites: [], owes: "o" }],
      previews: { ON_RECORD: [{ id: "wc_y", cardState: "OPEN", age: 2 }] },
      asks: { messages: 0, nothing: 0, followed: [], waiting: [], openOther: [] },
      now: NOW,
    });
    expect(text).toContain("wc_x · k · p · OPEN · 1 day\n");
    expect(text).toContain("wc_y (OPEN, 2 days)");
  });

  it("takes the meaning from the saved reading only", () => {
    expect(readingOf(null).verdict).toBe("NEEDS_READ");
    expect(readingOf("not json").verdict).toBe("NEEDS_READ");
    expect(readingOf(JSON.stringify({ words: "land it now", decision: null })).verdict).toBe("NEEDS_READ");
    expect(readingOf(JSON.stringify({ reading: { live: "preview_only" } })).verdict).toBe("NEEDS_READ");
    expect(readingOf(JSON.stringify({ decision: { kind: "change", landNow: null } })).verdict).toBe("ASK");
    expect(readingOf(JSON.stringify({ decision: { kind: "stop" } })).verdict).toBe("ASK");
  });

  it("prints no title, subject, message word or address", async () => {
    github(OPEN_PRS);
    const text = render(await read());
    expect(text).toContain("wc_never");
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("@");
  });
});

describe("a read that fails", () => {
  it.each(["FROM inbound_message", "FROM work_card", "FROM web_property_change", "FROM web_property_change_part", "FROM work_card_notice"])(
    "is NOT READ, never an empty list: %s",
    async (table) => {
      github(OPEN_PRS);
      const broken = async (text: string) => {
        if (new RegExp(`${table}(\\s|$)`).test(text)) throw new Error("network down");
        return query(text);
      };
      const report = await read({ query: broken });
      expect(report.notRead.length).toBeGreaterThan(0);
      expect(report.open).toBeNull();
      const text = render(report);
      expect(text).toContain("Open cards: NOT READ");
      expect(text).not.toContain("(0)");
    },
  );

  it("a pull request GitHub will not answer for is not read, and nobody is said to owe it", async () => {
    github({ ...OPEN_PRS, 1: undefined as never });
    const report = await read();
    expect(report.notRead).toContain("site#1: GitHub did not answer");
    expect((report.open as Item[]).find((c) => c.id === "wc_never")!.owes).toBe("unknown: a pull request was not read");
  });

  it("a site that cannot be asked is not read", async () => {
    github(OPEN_PRS);
    const report = await read({ page: async () => null });
    expect(report.notRead).toContain("site.example: the site could not be asked");
  });

  it("a host name that does not exist is an answer, any other failure to ask is not read", async () => {
    const fails = (code: string) => async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code } });
    };
    expect(await pageStatus("https://gone.example/", fails("ENOTFOUND"))).toBe("NO_ADDRESS");
    expect(await pageStatus("https://slow.example/", fails("EAI_AGAIN"))).toBeNull();
    expect(await pageStatus("https://up.example/", async () => ({ status: 404 }))).toBe(404);
    github(OPEN_PRS);
    const report = await read({ page: async () => "NO_ADDRESS" });
    expect(report.notRead).toEqual([]);
    expect(render(report)).toMatch(/site\.example: 1 of 1 changed pages, 1 on a host name that does not exist/);
  });

  it("a preview record that cannot be read is neither sent nor never sent", async () => {
    github(OPEN_PRS);
    const report = await read({
      query: async (text: string) => {
        if (text.includes("SELECT n.sent_to")) throw new Error("timeout");
        return query(text);
      },
    });
    expect(report.previews.NEVER_SENT).toEqual([]);
    expect(report.previews.ON_RECORD).toEqual([]);
    expect(report.previews.NOT_READ.length).toBeGreaterThan(0);
    expect(report.notRead.length).toBeGreaterThan(0);
  });
});

describe("it cannot write", () => {
  it("refuses anything but one SELECT", () => {
    const db = selectOnlyDb(async () => []);
    for (const text of ["UPDATE work_card SET state = 'DONE'", "DELETE FROM work_card", "SELECT 1; DELETE FROM work_card", "WITH x AS (SELECT 1) DELETE FROM work_card"]) {
      expect(() => db.prepare(text)).toThrow("STALLED_ASKS_WRITE_REFUSED");
    }
    expect(db.prepare("SELECT 1").bind().run).toBeUndefined();
  });

  it("writes values in as literals that cannot leave their quotes", () => {
    expect(inline("SELECT '?' WHERE a = ?2 AND b = ?1", ["x'; DROP TABLE t", 3])).toBe("SELECT '?' WHERE a = 3 AND b = 'x''; DROP TABLE t'");
    expect(() => inline("SELECT ?1", [{}])).toThrow("STALLED_ASKS_BAD_VALUE");
  });
});

/** The command itself, as it is run, with `npx wrangler` replaced by a stand-in on PATH. */
describe("the command", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  const run = (npx: string, ...args: string[]) => {
    const dir = mkdtempSync(path.join(tmpdir(), "stalled-"));
    dirs.push(dir);
    writeFileSync(path.join(dir, "npx"), `#!/bin/sh\nfor a in "$@"; do last="$a"; done\nprintf '%s\\n----\\n' "$last" >> "${dir}/log"\n${npx}\n`);
    chmodSync(path.join(dir, "npx"), 0o755);
    const out = spawnSync(path.join(ROOT, "node_modules/.bin/vite-node"), ["scripts/ops/stalled-asks.mjs", ...args], {
      cwd: ROOT, encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    });
    const log = existsSync(path.join(dir, "log")) ? readFileSync(path.join(dir, "log"), "utf8") : "";
    return { ...out, asked: log.split("\n----\n").filter(Boolean) };
  };

  it("runs under vite-node, asks production only SELECTs and exits 0 when all was read", () => {
    const out = run(`echo '[{"results":[]}]'`);
    expect(out.status).toBe(0);
    expect(out.stdout).toContain("Partner cards still open (0)");
    expect(out.asked.length).toBe(5);
    for (const text of out.asked) expect(text).toMatch(/^SELECT\b/);
  }, 60_000);

  it("exits 2 and says NOT READ when the database cannot be reached", () => {
    const out = run("exit 1");
    expect(out.status).toBe(2);
    expect(out.stdout).toContain("Open cards: NOT READ");
    expect(out.stderr).toContain("STALLED_ASKS_NOT_READ");
  }, 60_000);

  it("takes no options: there is no apply mode", () => {
    const out = run(`echo '[{"results":[]}]'`, "--apply");
    expect(out.status).toBe(2);
    expect(out.stderr).toContain("STALLED_ASKS_NO_OPTIONS");
    expect(out.asked).toEqual([]);
  }, 60_000);

  it("is the script the package names", () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["asks:stalled"]).toBe("vite-node scripts/ops/stalled-asks.mjs");
  });
});
