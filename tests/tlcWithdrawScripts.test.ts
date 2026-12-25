import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";

/**
 * THE WITHDRAW SCRIPTS, ON A COPY (24 Dec 2026). Each file in scripts/ops is run against a test database holding made-up
 * rows under the record ids the scripts name. The dry run counts, the apply changes only those rows, the undo puts them
 * back, and the skipped reply stays skipped. They are never run on the live database by a build.
 */

let t: TestDb;
let env: Env;
const HELD = "WITHDRAWN 2026-12-24: sponsor plan under review";
const IDS = ["2a82a98c-3d1e-4c97-9dbe-b0bc71734257", "836252e6-f146-44c1-b4d8-542ff9bc59a5", "5798f3fe-fdf9-496f-94b8-5a3bae6d213d", "2e6841fc-5028-4405-aa17-48285fa133ca", "a66976e8-4a65-457b-a875-cc3b2b11ff11", "ce81650e-3311-4c83-8d55-356522702ba5", "208c1a91-1248-4b7d-8fd5-7aed4654d586", "4299672a-e6e5-4ee7-9905-928001644b1f"].map((i) => `tld_${i}`);
const REPLY = "tbr_7b2737b4-37a3-43c6-994f-812259a02ac6";

const statements = (name: string): string[] =>
  readFileSync(join(__dirname, "..", "scripts", "ops", `${name}.sql`), "utf8")
    .split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n")
    .split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter(Boolean);
async function run(name: string): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  for (const s of statements(name)) rows.push(...((await env.WP_OS_DB.prepare(s).all<Record<string, unknown>>()).results ?? []));
  return rows;
}
const counts = async (name: string): Promise<number[]> => (await run(name)).map((r) => Number(r.rows_that_would_change));
const all = async (q: string) => (await env.WP_OS_DB.prepare(q).all<Record<string, unknown>>()).results;
const deals = () => all("SELECT id, hold_reason, next_send_at, updated_at FROM tlc_deal ORDER BY id");
const replyState = async () => (await all(`SELECT state FROM tlc_brand_reply WHERE id = '${REPLY}'`))[0]?.state;
const notice = async () => String((await all("SELECT value FROM tlc_setting WHERE key = 'send_pause_notice'"))[0]?.value);

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  const put = (q: string, ...a: unknown[]) => env.WP_OS_DB.prepare(q).bind(...a).run();
  await put("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token, switch_deadline, go_no_go_date) VALUES ('tlc_2027-03', '2027-03', '2027-03-18', 'EVENING', 'Building with AI', 'a made-up angle', 'PLANNING', '[]', 'tok', '2027-02-01', '2027-02-15')");
  // The eight named drafts, one of them already emailed (it must be left alone), and one draft the scripts do not name.
  for (const [n, id] of [...IDS, "tld_not_named"].entries()) {
    await put("INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, stage, firm_scope, next_send_at, first_sent_at, updated_at) VALUES (?1, 'tlc_2027-03', ?2, 'Pat Example', ?3, 'https://x.example', 'PROSPECT', 'west-peek', '2027-01-06T14:00:00.000Z', ?4, '2026-12-01T00:00:00.000Z')",
      id, `Made Up ${n}`, `pat${n}@brand.example`, n === 7 ? "2026-12-02T00:00:00.000Z" : null);
  }
  await put("INSERT INTO tlc_brand_reply (id, deal_id, brand_message_id, their_subject, their_text, received_at, intent, draft_subject, draft_body, state) VALUES (?1, ?2, 'm1', 's', 't', '2026-12-20T00:00:00.000Z', 'QUESTION', 's', 'b', 'DRAFTED')", REPLY, IDS[7]);
  await put("INSERT INTO tlc_setting (key, value, set_by, set_at) VALUES ('send_pause_notice', ?1, 'test', '2026-12-20T00:00:00.000Z') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    JSON.stringify({ key: "a|b", ref: "TLP-3NGLXN", at: "2026-12-20T00:00:00.000Z", pitch: "a", playbook: "b" }));
});
afterAll(async () => { await disposeTestDb(t); });

describe("the withdraw scripts, on a copy", () => {
  it("the dry run counts seven drafts and one reply and changes nothing", async () => {
    const before = await deals();
    expect(await counts("tlc-old-plan-withdraw-dry-run")).toEqual([7, 1]);
    expect(await deals()).toEqual(before);
    expect(await replyState()).toBe("DRAFTED");
  });

  it("the apply holds only the named unsent drafts, skips the reply, and is safe to run twice", async () => {
    const before = await deals();
    await run("tlc-old-plan-withdraw");
    await run("tlc-old-plan-withdraw");
    const after = await deals();
    const held = after.filter((d) => d.hold_reason === HELD);
    expect(held.map((d) => d.id).sort()).toEqual(IDS.slice(0, 7).sort());
    expect(held.every((d) => d.next_send_at === null)).toBe(true);
    expect(after.find((d) => d.id === IDS[7])).toEqual(before.find((d) => d.id === IDS[7]));
    expect(after.find((d) => d.id === "tld_not_named")).toEqual(before.find((d) => d.id === "tld_not_named"));
    expect(await replyState()).toBe("SKIPPED");
    expect(await counts("tlc-old-plan-withdraw-dry-run")).toEqual([0, 0]);
  });

  it("the undo puts the drafts back exactly and leaves the reply skipped and a later change alone", async () => {
    await env.WP_OS_DB.prepare("UPDATE tlc_deal SET hold_reason = 'a later decision' WHERE id = ?1").bind(IDS[0]).run();
    await run("tlc-old-plan-withdraw-undo");
    const after = await deals();
    expect(after.find((d) => d.id === IDS[0])?.hold_reason).toBe("a later decision");
    for (const id of IDS.slice(1, 7)) expect(after.find((d) => d.id === id)).toMatchObject({ hold_reason: null, next_send_at: "2027-01-06T14:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z" });
    expect(await replyState()).toBe("SKIPPED");
  });

  it("closing the pause notice counts one, never reminds it again, and undoes exactly", async () => {
    const before = await notice();
    expect(await counts("tlc-old-pause-close-dry-run")).toEqual([1]);
    await run("tlc-old-pause-close");
    await run("tlc-old-pause-close");
    expect(JSON.parse(await notice())).toMatchObject({ ref: "CLOSED-TLP-3NGLXN", remindedAt: "9999-12-31T00:00:00.000Z", key: "a|b" });
    expect(await counts("tlc-old-pause-close-dry-run")).toEqual([0]);
    await run("tlc-old-pause-close-undo");
    expect(await notice()).toBe(before);
  });
});
