import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { resendMissingPreview } from "../src/worker/services/webPropertyChange";
import { ringChiefs } from "../src/worker/services/workSweep";
import { SCOOTER_EMAIL } from "../src/worker/services/productions";
import handSent from "../src/shared/hand-sent-previews.json";

/**
 * A PREVIEW EMAIL THAT NEVER LEFT IS SENT AT THE HAND-OFF, AND ONE ALREADY SENT IS NEVER SENT TWICE (26 Dec 2026).
 *
 * A card can sit blocked on a partner's preview with no preview email on record. The sweep's hand-off to the
 * chief now sends it first, and only when the send record, the hand-sent list, the pull request and the green
 * time all say nothing went.
 */

let t: TestDb;
let env: Env;
const sent: Array<{ to: string; text: string }> = [];
let pull: { state: string; merged_at?: string | null } | null = { state: "open" };
let mailUp = true;

const SCOOTER = SCOOTER_EMAIL;
const CARD = "wc_preview_resend";
const HAND = handSent.sent[0]!;
const NOW = new Date("2026-12-26T13:00:00.000Z");
const PREVIEW = "https://work-wpc-test.topbarz-voting.pages.dev";
const OTHER = "wc_preview_resend_other";
// A hand-off is recorded once a day per card and the record cannot be deleted, so each ringChiefs case has its own card.
const FRESH = "wc_preview_resend_fresh";
const FAILS = "wc_preview_resend_fails";

async function seedBlocked(id: string, greenAt = "2026-12-25T08:04:12.000Z"): Promise<void> {
  await env.WP_OS_DB.prepare(
    `INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, created_by, kind, requested_by_email,
                            block_who, block_needed, block_reason, block_stopped, block_trying, block_actions_json, blocked_at, created_at)
     VALUES (?1, 'Change topbarz-voting: the voting page', 'x', 'AI', 'aie_porter', 'BLOCKED', 'NORMAL', 'INTERNAL', 'west-peek', 'test', 'WEB_PROPERTY_CHANGE', ?2,
             'SCOOTER', ?3, 'a_question_for_you', 'the preview', 'the voting page', '[{"key":"ANSWER","label":"Answer"}]', '2026-12-25T09:00:00.000Z', '2026-12-25T07:00:00.000Z')`,
  )
    .bind(id, SCOOTER, `PREVIEW READY. Look at it here: ${PREVIEW}\nReply "approved" to land it.`)
    .run();
  await env.WP_OS_DB.prepare(
    `INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase, pr_url, branch, check_state, check_green_at, preview_url, publish_ready, preview_only)
     VALUES (?1, 'topbarz-voting', 'topbarz-voting.pages.dev', 'the voting page', 'BUILD', 'https://github.com/seq23/topbarz-voting/pull/9', 'work/wpc-test', 'GREEN', ?2, ?3, 0, 1)`,
  )
    .bind(id, greenAt, PREVIEW)
    .run();
}

const toScooter = () => sent.filter((m) => m.to === SCOOTER);

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
  } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      if (!mailUp) return new Response("refused", { status: 500 });
      const body = JSON.parse(String(init?.body)) as { to: string[]; text: string };
      sent.push({ to: body.to[0]!, text: body.text });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    if (String(url).startsWith("https://api.github.com/repos/seq23/topbarz-voting/pulls/")) {
      return pull ? new Response(JSON.stringify(pull), { status: 200 }) : new Response("rate limited", { status: 403 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_porter', 'aie_wren', 'aie_walker')").run();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

beforeEach(async () => {
  sent.length = 0;
  pull = { state: "open" };
  mailUp = true;
  await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE kind = 'PARTNER_SESSION'").run();
  for (const id of [CARD, OTHER, FRESH, FAILS, HAND.card_id]) {
    await env.WP_OS_DB.prepare("DELETE FROM work_card_notice WHERE work_card_id = ?1").bind(id).run();
    await env.WP_OS_DB.prepare("DELETE FROM web_property_change WHERE work_card_id = ?1").bind(id).run();
    await env.WP_OS_DB.prepare("DELETE FROM work_card WHERE id = ?1").bind(id).run();
  }
});

/** The words the chief was handed for this card, newest hand-off last. */
async function chiefWords(id: string): Promise<string> {
  const row = await env.WP_OS_DB.prepare(
    `SELECT s.request_text AS words FROM event_record e JOIN partner_session s ON s.work_card_id = json_extract(e.payload_json, '$.chief_card')
      WHERE e.object_id = ?1 AND e.event_type = 'work_card.stuck_chief_handed' ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1`,
  ).bind(id).first<{ words: string }>();
  return row?.words ?? "";
}

describe("a missing preview email is sent at the hand-off, once", () => {
  it("sends it when none is on record, calls the card a normal wait, and a second sweep sends nothing", async () => {
    await seedBlocked(CARD);
    await seedBlocked(OTHER);
    await env.WP_OS_DB.prepare("UPDATE work_card SET blocked_at = '2026-12-25T10:00:00.000Z' WHERE id = ?1").bind(OTHER).run();
    await env.WP_OS_DB.prepare("UPDATE web_property_change SET pr_url = NULL WHERE work_card_id = ?1").bind(OTHER).run();

    await ringChiefs(env, NOW, 10);
    expect(toScooter()).toHaveLength(1);
    expect(toScooter()[0]!.text).toContain(PREVIEW);
    const words = await chiefWords(CARD);
    expect(words).toMatch(/^NORMAL PARTNER WAIT/);
    expect(words, "the partner's other open asks travel with the wait").toContain(`Their other open asks, check each is moving: "Change topbarz-voting: the voting page" (${OTHER}, BLOCKED).`);

    await ringChiefs(env, new Date(NOW.getTime() + 60_000), 10);
    await resendMissingPreview(env, CARD, new Date(NOW.getTime() + 25 * 3600_000));
    expect(toScooter(), "once on record it is never sent again").toHaveLength(1);
  });

  it("sends nothing when a send for this build is already on record", async () => {
    await seedBlocked(CARD);
    await env.WP_OS_DB.prepare(
      "INSERT INTO work_card_notice (id, work_card_id, kind, cause, sent_to, sent, sent_at) VALUES (?1, ?2, 'PREVIEW', 'x', ?3, 1, '2026-12-25T08:05:00.000Z')",
    ).bind(`wcn_${crypto.randomUUID()}`, CARD, SCOOTER).run();
    expect(await resendMissingPreview(env, CARD, NOW)).toBeNull();
    expect(toScooter()).toHaveLength(0);
  });

  it("sends nothing for a preview a person sent by hand, and does send for a build that went green after it", async () => {
    await seedBlocked(HAND.card_id);
    expect(await resendMissingPreview(env, HAND.card_id, NOW)).toBeNull();
    expect(toScooter()).toHaveLength(0);
    await env.WP_OS_DB.prepare("UPDATE web_property_change SET check_green_at = '2026-12-26T12:00:00.000Z' WHERE work_card_id = ?1").bind(HAND.card_id).run();
    expect((await resendMissingPreview(env, HAND.card_id, NOW))?.sent).toBe(true);
    expect(toScooter()).toHaveLength(1);
  });

  it.each([
    ["merged", { state: "closed", merged_at: "2026-12-26T00:00:00Z" }],
    ["unreadable", null],
  ])("sends nothing for a pull request that is %s", async (_name, answer) => {
    pull = answer;
    await seedBlocked(CARD);
    expect(await resendMissingPreview(env, CARD, NOW)).toBeNull();
    expect(toScooter()).toHaveLength(0);
  });

  it("gives a fresh green build ten minutes for its first send, and hands nothing to the chief meanwhile", async () => {
    await seedBlocked(FRESH, "2026-12-26T12:55:00.000Z");
    await ringChiefs(env, NOW, 10);
    expect(toScooter()).toHaveLength(0);
    expect(await chiefWords(FRESH), "not handed while the first send may be on its way").toBe("");
  });

  it("a send that fails leaves a stuck card for the chief, never a wait", async () => {
    mailUp = false;
    await seedBlocked(FAILS);
    await ringChiefs(env, NOW, 10);
    expect(toScooter()).toHaveLength(0);
    expect(await chiefWords(FAILS)).toMatch(/^STUCK CARD/);
  });
});
