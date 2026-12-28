import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";

/**
 * WALKER'S MONDAY UPDATE, WORD FOR WORD (27 Dec 2026). Wren's note was built on the same code, so this snapshot, taken
 * before that change, is the proof that what Walker is asked, what Wren reads and what Scooter gets did not move.
 */

type Ask = { purpose: string; prompt: string; employeeId: string };
type Answer = { ok: boolean; text: string };
const read = vi.fn<(env: unknown, input: Ask) => Promise<Answer>>();
vi.mock("../src/worker/services/partnerUnderstood", async (original) => ({
  ...(await original<object>()),
  confidentialSeatRead: (env: unknown, input: Ask) => read(env, input),
}));

import { partnerByName } from "../src/shared/registry/partners";
import { runLookAhead } from "../src/worker/services/chiefLookAhead";

const scooter = partnerByName("Scooter")!;
const to = scooter.email.toLowerCase();
const MONDAY = new Date("2026-12-28T15:00:00Z");
const NOTE = {
  send: true,
  notLive: ["The new /nye page, waiting on your word: https://preview.example.test/nye"],
  todo: ["Confirm the Austin dinner date"],
  changed: ["The deck notes were filed"],
  due: ["Venue deposit (due 2026-12-30)"],
};

let t: TestDb;
let env: Env;
const posted: Array<{ to: string[]; subject: string; text: string }> = [];

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_SECRET_HANDOFF_KEY: btoa("x".repeat(32)),
  } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith("https://api.github.com/")) return new Response(JSON.stringify({ state: "open" }), { status: 200 });
    if (!String(url).includes("api.resend.com")) throw new Error(`unexpected fetch in test: ${String(url)}`);
    posted.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ id: `re_${posted.length}` }), { status: 200 });
  });
  read.mockImplementation(async (_env, input) => ({
    ok: true,
    text: JSON.stringify(input.purpose === "Walker's look-ahead note" ? NOTE : { approve: true, why: "useful and true" }),
  }));

  const ask = (id: string, subject: string, status: string, at: string, kind = "ask", remind: string | null = null) =>
    t.db.prepare("INSERT INTO chief_asks (id, chief, partner, subject, status, kind, remind_at, proof, created_at, updated_at) VALUES (?1, 'walker', ?2, ?3, ?4, ?5, ?6, ?8, ?7, ?7)")
      .bind(id, to, subject, status, kind, remind, at, status === "DONE" ? "https://example.test/deck" : null).run();
  await ask("g1", "Austin dinner date", "OPEN", "2026-12-27T18:00:00.000Z");
  await ask("g2", "Deck notes filed", "DONE", "2026-12-27T12:00:00.000Z");
  await ask("g3", "Venue deposit", "OPEN", "2026-12-27T11:00:00.000Z", "reminder", "2026-12-30T15:00:00.000Z");
  await t.db.batch([
    t.db.prepare(
      "INSERT INTO email_thread (token, object_type, object_id, employee, to_address, subject, provider, created_at) VALUES ('wpt_golden', 'work_card', 'wc_look_x', 'Porter', ?1, 'The site change is live', 'resend', '2026-12-27T13:00:00.000Z')",
    ).bind(to),
    t.db.prepare(
      `INSERT INTO preview_approval (id, employee, what, subject, body_text, recipient, proposed_recipient, lane_reason, owner_firm_user_id, token_sha256, expires_at, created_at)
       VALUES ('pa_golden', 'Walker', 'an email to the venue', 'Holding the date', 'Body', 'venue@example.test', 'venue@example.test', 'DEFAULT_OUTSIDE_FIRM', ?1, 'h_golden', '2027-01-30T00:00:00.000Z', '2026-12-27T14:00:00.000Z')`,
    ).bind(scooter.firmUserId),
    t.db.prepare(
      `INSERT INTO work_card (id, title, state, kind, requested_by_email, block_reason, block_needed, created_by, updated_at, block_trying, block_stopped, block_who, block_actions_json)
       VALUES ('wc_look_wait', 'Change the NYE page', 'BLOCKED', 'WEB_PROPERTY_CHANGE', ?1, 'a_question_for_you', 'PREVIEW READY: your word on the preview', 'test', '2026-12-27T17:00:00.000Z', 'Change the site', 'A preview is waiting', 'SCOOTER', '[{"key":"ANSWER","label":"Answer it"}]')`,
    ).bind(to),
    t.db.prepare(
      `INSERT INTO web_property_change (work_card_id, target_repo, phase, publish_ready, preview_only, pr_url, pr_number, check_state, check_green_at, preview_url)
       VALUES ('wc_look_wait', 'joinwestpeek', 'BUILD', 0, 1, 'https://github.com/seq23/joinwestpeek/pull/7', 7, 'GREEN', '2026-12-27T16:00:00.000Z', 'https://preview.example.test/nye')`,
    ),
    t.db.prepare("INSERT INTO work_card_notice (id, work_card_id, kind, cause, sent_to, sent, sent_at) VALUES ('wcn_golden', 'wc_look_wait', 'PREVIEW', 'first', ?1, 1, '2026-12-27T17:00:00.000Z')").bind(to),
    t.db.prepare("INSERT INTO work_card (id, title, state, requested_by_email, created_by, due_at, updated_at) VALUES ('wc_look_due', 'Sign the venue form', 'OPEN', ?1, 'test', '2026-12-31T18:00:00.000Z', '2026-12-27T10:00:00.000Z')").bind(to),
    t.db.prepare("INSERT INTO work_card (id, title, state, requested_by_email, created_by, updated_at) VALUES ('wc_look_done', 'Filed the dinner list', 'DONE', ?1, 'test', '2026-12-27T09:00:00.000Z')").bind(to),
    t.db.prepare("INSERT INTO web_property_change (work_card_id, target_repo, phase, publish_ready, preview_only, live_proof) VALUES ('wc_look_done', 'joinwestpeek', 'BUILD', 0, 1, 'curl https://example.test/dinner -> 200')"),
  ]);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

describe("Walker's note is the same words as before Wren's was built", () => {
  it("asks the same, is read the same and reaches Scooter the same", async () => {
    expect(await runLookAhead(env, MONDAY)).toBe("sent");
    const asked = read.mock.calls.map(([, i]) => ({ purpose: i.purpose, employeeId: i.employeeId, prompt: i.prompt }))
      .filter((a) => a.purpose.includes("Walker's look-ahead note"));
    expect(asked).toHaveLength(2);
    expect(asked).toMatchSnapshot("walker prompts");
    const toHim = posted.filter((p) => p.to.includes(scooter.email));
    expect(toHim).toHaveLength(1);
    expect({ to: toHim[0]!.to, subject: toHim[0]!.subject, text: toHim[0]!.text }).toMatchSnapshot("walker letter");
  });
});
