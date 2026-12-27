/**
 * OUR OWN FAULTS NEVER LAND ON A PARTNER (25 Dec 2026).
 *
 * Scooter emailed an ask, the Mac step failed on `git worktree add`, and he was told to "tell Porter what to do
 * differently". The four reasons that mean the system fell short stop on our side: no partner door, no question.
 *
 * D5: the partner who asked still hears, once, in one plain line: who has it and when he hears next, with one update at
 * 24 hours.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { SPEND_SETTING_LANE, SPEND_SETTING_NAME, blockCard, resurfaceStaleBlocks, retryFaultBlocksAfterDeploy } from "../src/worker/services/blocks";
import { setChiefSwitch } from "../src/worker/services/chiefReplies";
import { openWebPropertyChange } from "../src/worker/services/webPropertyChange";
import { MAX_WORK_ATTEMPTS, announceOutcome, sweepIdentity, sweepOnce, type SweepCard } from "../src/worker/services/workSweep";
import { OUR_SIDE_REASONS, STATUS_FAULT_REASONS, faultStatusEmail } from "../src/shared/work/blocks";

let t: TestDb;
let env: Env;
let mailDown = false;
const sent: Array<{ to: string; subject: string; text: string }> = [];
const NOW = new Date("2026-09-14T12:00:00.000Z");
const GIT = "Command failed: git worktree add /tmp/w origin/main\nfatal: '/tmp/w' already exists";
const SCOOTER = "scooter@westpeek.ventures";
const HOUR = 3_600_000;

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      if (mailDown) return new Response("down", { status: 500 });
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string };
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

async function scootersCard(title: string, owner = "aie_wyatt"): Promise<SweepCard> {
  const made = await createWorkCardInternal(env, sweepIdentity(), { title, owner_type: "AI", owner_id: owner, firm_scope: "west-peek" });
  await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = ?2 WHERE id = ?1").bind(made.id, SCOOTER).run();
  return (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(made.id).first<SweepCard>())!;
}

async function stored(id: string) {
  return (await env.WP_OS_DB.prepare("SELECT state, block_reason, block_who, block_needed, block_actions_json, next_action, block_raw, block_nag_at FROM work_card WHERE id = ?1")
    .bind(id)
    .first<{ state: string; block_reason: string; block_who: string; block_needed: string; block_actions_json: string; next_action: string; block_raw: string | null; block_nag_at: string | null }>())!;
}

const doors = (json: string): string[] => (JSON.parse(json) as Array<{ key: string }>).map((a) => a.key);
const toScooter = (from: number) => sent.slice(from).filter((m) => m.to === SCOOTER);
const PROMISE = /next update by (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) \d{1,2} (AM|PM) CT/;
/** The sender bolds numbers, so a time reads "**3** AM" in the text part. */
const plain = (text: string) => text.replaceAll("**", "");

/** Nothing else is waiting, so the sweep's five-at-a-time pick is the card under test. */
/** Cancelled cards are also aged past the hour, or this file alone trips the "something is looping" breaker. */
const settleOthers = async () => {
  await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE state IN ('OPEN','IN_PROGRESS','BLOCKED')").run();
  await env.WP_OS_DB.prepare("UPDATE work_card SET created_at = '2026-01-01T00:00:00.000Z'").run();
};

/** When the status line for this card went, by the send ledger. */
async function statusSentAt(cardId: string): Promise<number> {
  const row = await env.WP_OS_DB.prepare("SELECT sent_at FROM work_card_notice WHERE work_card_id = ?1 AND cause LIKE 'status:%' AND sent = 1")
    .bind(cardId)
    .first<{ sent_at: string }>();
  return Date.parse(row!.sent_at);
}

describe("a fault on our side is never the requester's to clear", () => {
  it.each([...OUR_SIDE_REASONS])("%s: ENGINEER, a plain retry only, one status line and no question", async (reason) => {
    const card = await scootersCard(`Our fault: ${reason}`);
    const before = sent.length;
    // An explicit partner `who` does not hand our fault to them either.
    await blockCard(env, card, { reason, trying: card.title, employee: "Wyatt", who: "SCOOTER", detail: GIT });
    await announceOutcome(env, card, "BLOCKED", GIT);
    const row = await stored(card.id);
    expect(row.block_who).toBe("ENGINEER");
    expect(doors(row.block_actions_json)).toEqual(["RETRY"]);
    expect(row.block_needed).toMatch(/Nothing is needed from you/);
    expect(row.block_raw, "the diagnosis is kept for whoever repairs it").toContain("git worktree add");
    await announceOutcome(env, card, "BLOCKED", GIT);
    const mails = sent.slice(before);
    expect(mails.map((m) => m.to)).toEqual([SCOOTER]);
    expect(mails[0]!.text).toContain("Porter");
    expect(plain(mails[0]!.text)).toMatch(PROMISE);
    expect(mails[0]!.text).not.toContain("?");
    expect(mails[0]!.text).not.toContain("git worktree");
  });

  it("a failing Mac command found by the sweep blocks on our side and Scooter gets one status line", async () => {
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE state IN ('OPEN','IN_PROGRESS')").run();
    const card = await scootersCard("Add the new page");
    const before = sent.length;
    const failing = async () => ({ finished: false, blocked: false, detail: GIT, steps: [{ action: "failed", detail: GIT }] });
    for (let i = 0; i < MAX_WORK_ATTEMPTS; i++) await sweepOnce(env, new Date(NOW.getTime() + i * 60_000), { general: failing });
    const row = await stored(card.id);
    expect(row.state).toBe("BLOCKED");
    expect(row.block_who).toBe("ENGINEER");
    expect(doors(row.block_actions_json)).toEqual(["RETRY"]);
    expect(row.next_action).not.toMatch(/differently/);
    const mails = toScooter(before);
    expect(mails).toHaveLength(1);
    expect(plain(mails[0]!.text)).toMatch(PROMISE);
    expect(mails[0]!.text).not.toContain("?");
  });

  it("a real question to a partner still offers Answer", async () => {
    const card = await scootersCard("Which date?");
    await blockCard(env, card, { reason: "a_question_for_you", trying: card.title, employee: "Wyatt", who: "SCOOTER", detail: "Which date do you want?" });
    const row = await stored(card.id);
    expect(row.block_who).toBe("SCOOTER");
    expect(row.block_needed).toContain("Which date do you want?");
    expect(doors(row.block_actions_json)).toContain("ANSWER");
  });

  it("a deploy re-runs our own stop, never an older one that still asks a partner", async () => {
    const ours = await scootersCard("Our stop");
    const asked = await scootersCard("An older question");
    for (const card of [ours, asked]) await blockCard(env, card, { reason: "the_brief_is_missing", trying: card.title, employee: "Wyatt", detail: "x" });
    await env.WP_OS_DB.prepare("UPDATE work_card SET block_who = 'SCOOTER' WHERE id = ?1").bind(asked.id).run();
    const released = await retryFaultBlocksAfterDeploy({ ...env, WP_OS_VERSION_METADATA: { id: "v", tag: "", timestamp: "2099-01-01T00:00:00.000Z" } });
    expect(released).toContain(ours.id);
    expect(released).not.toContain(asked.id);
  });
});

describe("the status line for a fault", () => {
  it("names who has it and when he hears next, for every fault reason", () => {
    const lines = STATUS_FAULT_REASONS.map(
      (reason) => faultStatusEmail({ title: "Add the new page", reason, blockWho: reason === "the_push_was_refused" ? "SEQUOIA" : "ENGINEER", cardId: "wc_1", followUp: false, now: NOW }).tldr,
    );
    expect(lines).toMatchInlineSnapshot(`
      [
        "The tool doing the work turned it down. Porter is fixing it; next update by Tuesday 8 AM CT. Nothing for you to do.",
        "None of our tools was free to take it on. Porter is fixing it; next update by Tuesday 8 AM CT. Nothing for you to do.",
        "The work was tried and did not finish. Porter is fixing it; next update by Tuesday 8 AM CT. Nothing for you to do.",
        "The work stopped part way. Porter is fixing it; next update by Tuesday 8 AM CT. Nothing for you to do.",
        "What came out was not good enough to send. Porter is fixing it; next update by Tuesday 8 AM CT. Nothing for you to do.",
        "A note the work needs from our side is missing. Porter is fixing it; next update by Tuesday 8 AM CT. Nothing for you to do.",
        "The finished work could not be saved. Sequoia is fixing it; next update by Tuesday 8 AM CT. Nothing for you to do.",
        "The finished file would not open correctly. Porter is fixing it; next update by Tuesday 8 AM CT. Nothing for you to do.",
        "A part of our system was checked and is not working. Porter is fixing it; next update by Tuesday 8 AM CT. Nothing for you to do.",
      ]
    `);
    for (const line of lines) expect(line).not.toContain("?");
  });

  it.each([...STATUS_FAULT_REASONS])("%s: the partner who asked gets one mail", async (reason) => {
    const card = await scootersCard(`Stopped: ${reason}`);
    const before = sent.length;
    await blockCard(env, card, { reason, trying: card.title, employee: "Wyatt", detail: GIT });
    await announceOutcome(env, card, "BLOCKED", GIT);
    await announceOutcome(env, card, "BLOCKED", GIT);
    const mails = toScooter(before);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.subject).toContain("we're on it");
    expect(plain(mails[0]!.text)).toMatch(PROMISE);
    expect(mails[0]!.text).not.toContain("?");
  });

  it("leaves a spend-setting stop to its own mail: it waits on the setting, so no status line promises a fixer", async () => {
    await settleOthers();
    const card = await scootersCard("The spend setting");
    await blockCard(env, card, { reason: "a_lane_refused_the_work", laneKind: "LEVER", lane: SPEND_SETTING_NAME, laneKey: SPEND_SETTING_LANE, trying: card.title, employee: "Wyatt", detail: GIT });
    const before = sent.length;
    await announceOutcome(env, card, "BLOCKED", GIT);
    expect(toScooter(before)).toHaveLength(1);
    expect(toScooter(before)[0]!.text).not.toMatch(PROMISE);
    const line = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card_notice WHERE work_card_id = ?1 AND cause LIKE 'status:%'").bind(card.id).first<{ n: number }>();
    expect(line?.n).toBe(0);
  });

  it.each(["stopped_part_way", "a_lane_refused_the_work"] as const)("%s is followed by one update at 24 hours and nothing after it", async (reason) => {
    await settleOthers();
    const card = await scootersCard(`Follow up once: ${reason}`);
    await blockCard(env, card, { reason, trying: card.title, employee: "Wyatt", detail: GIT });
    await announceOutcome(env, card, "BLOCKED", GIT);
    const at = await statusSentAt(card.id);
    expect(Date.parse((await stored(card.id)).block_nag_at!)).toBe(at + 24 * HOUR);
    const before = sent.length;
    await resurfaceStaleBlocks(env, new Date(at + 23 * HOUR));
    expect(toScooter(before)).toHaveLength(0);
    await resurfaceStaleBlocks(env, new Date(at + 25 * HOUR));
    expect(toScooter(before)).toHaveLength(1);
    expect(toScooter(before)[0]!.text).toContain("Porter is still fixing it");
    expect(toScooter(before)[0]!.text).not.toContain("?");
    for (const days of [3, 8, 15, 40]) await resurfaceStaleBlocks(env, new Date(at + days * 24 * HOUR));
    expect(toScooter(before)).toHaveLength(1);
  });

  it("sends nothing late for a card that stopped before status lines existed", async () => {
    await settleOthers();
    const card = await scootersCard("An old stop");
    await blockCard(env, card, { reason: "stopped_part_way", trying: card.title, employee: "Wyatt", detail: GIT });
    const before = sent.length;
    await env.WP_OS_DB.prepare("UPDATE work_card SET block_nag_at = ?2 WHERE id = ?1").bind(card.id, NOW.toISOString()).run();
    await resurfaceStaleBlocks(env, new Date(NOW.getTime() + HOUR));
    expect(toScooter(before)).toHaveLength(0);
  });

  it("tries a failed first line again, and times the update from the send that went", async () => {
    await settleOthers();
    const card = await scootersCard("Mail was down");
    await blockCard(env, card, { reason: "stopped_part_way", trying: card.title, employee: "Wyatt", detail: GIT });
    const before = sent.length;
    mailDown = true;
    await announceOutcome(env, card, "BLOCKED", GIT);
    mailDown = false;
    expect(toScooter(before)).toHaveLength(0);
    // The failed try is made a day old: the update must not be timed from it.
    await env.WP_OS_DB.prepare("UPDATE work_card_notice SET sent_at = '2026-01-01T00:00:00.000Z' WHERE work_card_id = ?1").bind(card.id).run();
    const retried = Date.now();
    await resurfaceStaleBlocks(env, new Date(retried));
    expect(toScooter(before)).toHaveLength(1);
    expect(plain(toScooter(before)[0]!.text)).toMatch(PROMISE);
    expect(await statusSentAt(card.id)).toBeGreaterThanOrEqual(retried - 60_000);
    await resurfaceStaleBlocks(env, new Date(retried + HOUR));
    expect(toScooter(before)).toHaveLength(1);
  });

  it("keeps the update on time when the card stops again the same way", async () => {
    await settleOthers();
    const card = await scootersCard("Stopped twice");
    await blockCard(env, card, { reason: "stopped_part_way", trying: card.title, employee: "Wyatt", detail: GIT });
    await announceOutcome(env, card, "BLOCKED", GIT);
    const at = await statusSentAt(card.id);
    const before = sent.length;
    await blockCard(env, card, { reason: "stopped_part_way", trying: card.title, employee: "Wyatt", detail: GIT });
    await announceOutcome(env, card, "BLOCKED", GIT);
    expect(toScooter(before)).toHaveLength(0);
    expect(Date.parse((await stored(card.id)).block_nag_at!)).toBe(at + 24 * HOUR);
  });

  it("promises no time when the chief's reminders are off, and sends no update", async () => {
    await settleOthers();
    await setChiefSwitch(env, "aie_walker", "reminders_off", true, "test");
    try {
      const card = await scootersCard("Quiet chief", "aie_walker");
      const before = sent.length;
      await blockCard(env, card, { reason: "stopped_part_way", trying: card.title, employee: "Walker", detail: GIT });
      await announceOutcome(env, card, "BLOCKED", GIT);
      expect(toScooter(before)).toHaveLength(1);
      expect(toScooter(before)[0]!.text).not.toMatch(PROMISE);
      await resurfaceStaleBlocks(env, new Date((await statusSentAt(card.id)) + 25 * HOUR));
      expect(toScooter(before)).toHaveLength(1);
    } finally {
      await setChiefSwitch(env, "aie_walker", "reminders_off", false, "test");
    }
  });

  /** A card of the given kind, re-read so the in-memory card carries it. */
  async function ofKind(title: string, kind: string): Promise<SweepCard> {
    const card = await scootersCard(title);
    await env.WP_OS_DB.prepare("UPDATE work_card SET kind = ?2 WHERE id = ?1").bind(card.id, kind).run();
    return (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(card.id).first<SweepCard>())!;
  }

  it("never holds the status line for her preview: it is not a deliverable", async () => {
    await settleOthers();
    const card = await scootersCard("Preview first site fix");
    // Her tick on his card: a held copy would go to her, and he would hear nothing.
    await env.WP_OS_DB.prepare("UPDATE work_card SET preview_first = 1, preview_owner_id = 'fu_sequoia_taylor' WHERE id = ?1").bind(card.id).run();
    const held = { ...card, preview_first: 1, preview_owner_id: "fu_sequoia_taylor" };
    const before = sent.length;
    await blockCard(env, held, { reason: "stopped_part_way", trying: card.title, employee: "Wyatt", detail: GIT });
    await announceOutcome(env, held, "BLOCKED", GIT);
    expect(toScooter(before)).toHaveLength(1);
    expect(plain(toScooter(before)[0]!.text)).toMatch(PROMISE);
  });

  it("carries none of a site job's missing keys on the status line", async () => {
    await settleOthers();
    const card = await ofKind("Site fix waiting on a key", "WEB_PROPERTY_CHANGE");
    const ask = { target_repo: "seq23/west-peek-os", property_host: null, drive_folder_id: null, drive_folder_url: null, ask: "Fix the page" };
    await openWebPropertyChange(env, { cardId: card.id, ask: ask as never, firmScope: "west-peek" });
    await env.WP_OS_DB.prepare("UPDATE web_property_change SET missing_secrets_json = ?2 WHERE work_card_id = ?1")
      .bind(card.id, JSON.stringify([{ name: "DROPBOX_APP_KEY", vendor_url: null, searched: [] }]))
      .run();
    const before = sent.length;
    await blockCard(env, card, { reason: "stopped_part_way", trying: card.title, employee: "Porter", detail: GIT });
    await announceOutcome(env, card, "BLOCKED", GIT);
    expect(toScooter(before)).toHaveLength(1);
    expect(toScooter(before)[0]!.text).not.toMatch(/Being set up on our side|DROPBOX_APP_KEY/);
  });

  it("tells him once for a Productions job stopped by our fault", async () => {
    await settleOthers();
    const card = await ofKind("Press list", "PRODUCTIONS_PRESS");
    const before = sent.length;
    await blockCard(env, card, { reason: "stopped_part_way", trying: card.title, employee: "Wyatt", detail: GIT });
    const told = await announceOutcome(env, card, "BLOCKED", GIT);
    expect(told.emailed).toBe(SCOOTER);
    expect(toScooter(before)).toHaveLength(1);
    expect(plain(toScooter(before)[0]!.text)).toMatch(PROMISE);
  });

  it("tells him once when the sweep finds a Productions job failing on our side", async () => {
    await settleOthers();
    const card = await ofKind("Press follow ups", "PRODUCTIONS_PRESS");
    const before = sent.length;
    const failing = async () => ({ finished: false, blocked: false, detail: GIT, progressed: false });
    for (let i = 0; i < MAX_WORK_ATTEMPTS; i++) await sweepOnce(env, new Date(NOW.getTime() + i * 60_000), { productions: failing });
    const row = await stored(card.id);
    expect(row.state).toBe("BLOCKED");
    expect(row.block_who).toBe("ENGINEER");
    expect(toScooter(before)).toHaveLength(1);
    expect(plain(toScooter(before)[0]!.text)).toMatch(PROMISE);
  });
});
