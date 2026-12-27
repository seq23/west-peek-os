import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import handSentPreviews from "../src/shared/hand-sent-previews.json";
import { closeUnreadLandNow, holdWidePart, isLandNow, soundsLikeLandNow, takeLandNow } from "../src/worker/services/landNow";
import { releaseMergedLandings, runWebPropertyChangeCard } from "../src/worker/services/webPropertyChange";
import { reportRun, type SeatRunRow } from "../src/worker/ai/subscriptionSeats";
import { sweepTick, type SweepCard } from "../src/worker/services/workSweep";
import { sendUnderstoodReplies } from "../src/worker/services/partnerUnderstood";

/** "Land it now" (26 Dec 2026): a tracked job that ends in live, or it is not finished. */
const SCOOTER = "scooter@westpeek.ventures";
const SHA = "abc1234def5678abc1234def5678abc1234def56";
const PR = (n: number) => `https://github.com/seq23/join-west-peek-main/pull/${n}`;

let t: TestDb;
let env: Env;
let github: "OPEN" | "MERGED" = "OPEN";
/** The files each PR number changes; a PR not listed cannot be read. */
const files = new Map<string, string[]>();
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  vi.stubGlobal("fetch", async (url: string | URL | Request) => {
    const u = String(url);
    const pr = /\/pulls\/(\d+)(\/files)?/.exec(u);
    if (pr?.[2]) {
      const list = files.get(pr[1]!);
      if (!list) return new Response("no", { status: 500 });
      return new Response(JSON.stringify(u.includes("page=1") ? list.map((filename) => ({ filename, changes: 10 })) : []), { status: 200 });
    }
    if (pr) return new Response(JSON.stringify({ state: github === "MERGED" ? "closed" : "open", merged: github === "MERGED", merge_commit_sha: SHA }), { status: 200 });
    return new Response("{}", { status: 200 });
  });
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_porter', 'aie_walker', 'aie_wren')").run();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});
beforeEach(async () => {
  github = "OPEN";
  files.clear();
  await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE state NOT IN ('DONE', 'CANCELLED')").run();
});

/** A site job with a pull request, at the landing step, not yet approved. */
async function job(pr = 83): Promise<string> {
  const id = `wc_landnow-${++n}`;
  const at = "2026-12-25T12:00:00.000Z";
  await env.WP_OS_DB.prepare(
    `INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, created_by, kind, requested_by_email, request_json, created_at, updated_at)
     VALUES (?1, 'Change joinwestpeek.com', 'x', 'AI', 'aie_porter', 'OPEN', 'NORMAL', 'INTERNAL', 'west-peek', 'test', 'WEB_PROPERTY_CHANGE', ?2, ?3, ?4, ?4)`,
  )
    .bind(id, SCOOTER, JSON.stringify({ property_host: "joinwestpeek.com", ask: "x" }), at)
    .run();
  await env.WP_OS_DB.prepare(
    `INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase, plan_filed_at, plan_approved_at, plan_approved_by, pr_url, branch, check_state, check_green_at, publish_ready)
     VALUES (?1, 'join-west-peek-main', 'joinwestpeek.com', 'x', 'LAND', ?2, ?2, 'fu_scooter_taylor', ?3, 'work/x', 'GREEN', ?2, 1)`,
  )
    .bind(id, at, PR(pr))
    .run();
  return id;
}

const change = async (id: string) =>
  (await env.WP_OS_DB.prepare("SELECT * FROM web_property_change WHERE work_card_id = ?1").bind(id).first<Record<string, unknown>>())!;
const state = async (id: string) => (await env.WP_OS_DB.prepare("SELECT state, owner_id FROM work_card WHERE id = ?1").bind(id).first<{ state: string; owner_id: string }>())!;
const jobsOpened = async () => (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card WHERE title LIKE 'Land now%' AND state != 'CANCELLED'").first<{ n: number }>())!.n;
const say = (cardId: string | null, part: string | null, key = `inm_${++n}`, extra: { unread?: boolean } = {}) =>
  takeLandNow(env, { partnerEmail: SCOOTER, words: `land ${part ?? "it"} now`, part, messageKey: key, cardId, ...extra });

describe("land it now", () => {
  it("one part is its own job with his yes on it only; the same reply twice opens one", async () => {
    const source = await job();
    const out = (await say(source, "the shut-off", "inm_twice"))!;
    expect(out.kind).toBe("part");
    expect((await change(source)).land_approved_at, "the larger job is never approved by a yes for one part").toBeNull();
    expect((await change(out.cardId)).land_approved_at).toBeTruthy();
    expect((await state(out.cardId)).owner_id).toBe("aie_porter");
    expect(await isLandNow(env, out.cardId)).toBe(true);
    expect(await say(source, "the shut-off", "inm_twice")).toBeNull();
    expect((await say(source, "Shut-off.", "inm_again"))!.cardId, "asked again in another email").toBe(out.cardId);
    expect(await jobsOpened()).toBe(1);
  });

  it("two open previews and no card named: his chief of staff gets it, and nothing is approved", async () => {
    const a = await job(1);
    const b = await job(2);
    const out = (await say(null, null))!;
    expect(out.kind).toBe("chief");
    expect((await state(out.cardId)).owner_id).not.toBe("aie_porter");
    expect([(await change(a)).land_approved_at, (await change(b)).land_approved_at]).toEqual([null, null]);
  });

  it("one open preview and words that name no site: nothing goes live, a chief is asked; naming its site approves it", async () => {
    const source = await job();
    // Waiting for his word at the preview, not already on its way.
    await env.WP_OS_DB.prepare("UPDATE web_property_change SET phase = 'BUILD' WHERE work_card_id = ?1").bind(source).run();
    handSentPreviews.sent.push({ card_id: source, sent_at: "2027-01-01T00:00:00.000Z" } as never);
    try {
      const other = await job(99);
      await env.WP_OS_DB.prepare("DELETE FROM web_property_change WHERE work_card_id = ?1").bind(other).run();
      const about = (sites: string[] | null) =>
        takeLandNow(env, { partnerEmail: SCOOTER, words: "publish it now", part: null, messageKey: `inm_${++n}`, cardId: other, sites });
      for (const sites of [null, [], ["westpeek.ventures"]]) {
        expect((await about(sites))!.kind).toBe("chief");
        expect((await change(source)).land_approved_at).toBeNull();
      }
      expect((await about(["joinwestpeek.com"]))!).toMatchObject({ kind: "whole", cardId: source });
      expect((await change(source)).land_approved_at).toBeTruthy();
    } finally {
      handSentPreviews.sent.pop();
    }
  });

  it("no model: the card says to read the email first, and is closed when a later read finds no landing in it", async () => {
    expect(soundsLikeLandNow("do not push it live yet")).toBe(true);
    const own = await job();
    const waiting = (await say(null, null, "unread:inm_not", { unread: true }))!;
    const said = await env.WP_OS_DB.prepare("SELECT next_action, description FROM work_card WHERE id = ?1").bind(waiting.cardId).first<{ next_action: string; description: string }>();
    expect(said!.next_action).toContain("Read his email before doing anything");
    expect(`${said!.next_action} ${said!.description}`).not.toMatch(/asked for (?:this|something) to go live/);
    await closeUnreadLandNow(env, "inm_not", own);
    expect((await state(waiting.cardId)).state).toBe("CANCELLED");
    expect((await change(own)).land_approved_at).toBeNull();
  });

  it("no model: the word list opens a chief's card only, and the later read takes it over", async () => {
    const source = await job();
    expect(soundsLikeLandNow("land the shut-off now")).toBe(true);
    expect(soundsLikeLandNow("when does it go out?")).toBe(false);
    const waiting = (await say(source, null, "unread:inm_late", { unread: true }))!;
    expect(waiting.kind).toBe("chief");
    expect((await change(source)).land_approved_at).toBeNull();
    const read = (await say(source, "the shut-off", "inm_late"))!;
    expect(read.kind).toBe("part");
    expect((await state(waiting.cardId)).state, "the chief's card is folded into the job").not.toBe("OPEN");
  });

  it("a part pull request no narrower than the one it came from, or unreadable, loses the yes", async () => {
    const source = await job(10);
    files.set("10", ["a.ts", "b.ts"]);
    const narrow = (await say(source, "the form"))!.cardId;
    files.set("11", ["a.ts"]);
    expect(await holdWidePart(env, narrow, PR(11))).toBe(false);
    expect((await change(narrow)).land_approved_at).toBeTruthy();
    files.set("12", ["a.ts", "c.ts"]);
    expect(await holdWidePart(env, narrow, PR(12)), "a file the source never touched").toBe(true);
    expect((await change(narrow)).land_approved_at).toBeNull();
    const other = (await say(source, "the banner"))!.cardId;
    expect(await holdWidePart(env, other, PR(13)), "unread is not narrow").toBe(true);
  });

  it("merged by hand is not live: the job is not closed off GitHub alone", async () => {
    const source = await job();
    await say(source, null);
    await env.WP_OS_DB.prepare("UPDATE work_card_land_now SET work_card_id = ?1 WHERE work_card_id IS NOT NULL").bind(source).run();
    // A block the database accepts (0173): what stopped it, what clears it, who, and a way to act.
    await env.WP_OS_DB.prepare(
      `UPDATE work_card SET state = 'BLOCKED', block_who = 'SEQUOIA', block_needed = 'the landing', block_reason = 'a_question_for_you',
              block_stopped = 'the landing stopped', block_trying = 'land PR 83', block_actions_json = '[{"key":"ANSWER","label":"Answer"}]', blocked_at = ?2
        WHERE id = ?1`,
    ).bind(source, new Date().toISOString()).run();
    github = "MERGED";
    // Without a token GitHub is never read, and this test would pass on nothing.
    env.WP_OS_RUNNER_DISPATCH_TOKEN = "test-token";
    expect(await releaseMergedLandings(env)).toContain(source);
    const work = await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(source).first();
    await runWebPropertyChangeCard(env, work as never);
    delete env.WP_OS_RUNNER_DISPATCH_TOKEN;
    expect((await state(source)).state).not.toBe("DONE");
    expect((await change(source)).landed_at).toBeNull();
    const queued = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM subscription_seat_run WHERE work_card_id = ?1 AND status = 'QUEUED'").bind(source).first<{ n: number }>();
    expect(queued!.n, "the live check is still owed, so a LAND run goes out").toBe(1);
  });

  it("no DONE, and so no confirmation, until the live check has reported", async () => {
    const source = await job();
    await env.WP_OS_DB.prepare("UPDATE web_property_change SET land_approved_at = '2026-12-25T12:00:00.000Z', land_approved_by = 'fu_scooter_taylor' WHERE work_card_id = ?1").bind(source).run();
    await env.WP_OS_DB.prepare("INSERT INTO work_card_land_now (message_key, work_card_id, asked_by) VALUES ('inm_live', ?1, 'fu_scooter_taylor')").bind(source).run();
    const work = await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(source).first();
    await runWebPropertyChangeCard(env, work as never);
    const run = (await env.WP_OS_DB.prepare("SELECT * FROM subscription_seat_run WHERE work_card_id = ?1 AND status = 'QUEUED'").bind(source).first<SeatRunRow>())!;
    await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = 'mac-test-jobs', claimed_at = ?2, attempt_count = 1 WHERE id = ?1").bind(run.id, new Date().toISOString()).run();
    const report = { phase: "LAND", status: "ok", merge_sha: SHA, pr_url: PR(83) };
    expect((await reportRun(env, { runId: run.id, deviceId: "mac-test-jobs", outputText: JSON.stringify(report) })).accepted).toBe(true);
    const again = await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(source).first();
    await runWebPropertyChangeCard(env, again as never);
    expect((await state(source)).state).not.toBe("DONE");
    expect((await change(source)).landed_at).toBeNull();
  });

  it("a \"land it now\" quoted from an older email opens nothing; his own line does", async () => {
    const arrive = async (body: string) => {
      const card = await job();
      const id = `inm_quoted-${++n}`;
      const key = `inbound-email/${id}.eml`;
      const raw = [`From: ${SCOOTER}`, "To: os@joinwestpeek.com", "Subject: Re: preview", `Message-ID: <${id}@mail.gmail.com>`, "", body].join("\r\n");
      // The one stored email, served as the documents bucket would.
      (env as unknown as { WP_OS_DOCUMENTS: unknown }).WP_OS_DOCUMENTS = { get: async (k: string) => (k === key ? { text: async () => raw } : null) };
      await env.WP_OS_DB.prepare(
        "INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, subject, received_at, bytes, mail_authority_json, work_card_id, firm_scope) VALUES (?1, ?2, ?3, ?4, 'os@joinwestpeek.com', 'Re: preview', ?5, 1, ?6, ?7, 'west-peek')",
      )
        .bind(id, `${id}@mail.gmail.com`, key, SCOOTER, new Date().toISOString(), JSON.stringify({ partner: SCOOTER }), card)
        .run();
      await sendUnderstoodReplies(env, new Date(), async () => ({ ok: false, text: "", detail: "no model is up" }) as never);
      return (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card_land_now WHERE message_key = ?1").bind(`unread:${id}`).first<{ n: number }>())!.n;
    };
    const quoted = ["Thanks, looks fine.", "", "On Sun, 20 Dec 2026 at 21:02, Porter <os@westpeek.ventures> wrote:", "> Reply \"land it now\" and it goes live."].join("\r\n");
    expect(await arrive(quoted), "words he did not write").toBe(0);
    expect(await arrive("Land it now"), "his own words, to show the path runs").toBe(1);
  });

  it("a landing that comes back red is never DONE", async () => {
    const source = await job();
    await env.WP_OS_DB.prepare("UPDATE web_property_change SET land_approved_at = '2026-12-25T12:00:00.000Z', land_approved_by = 'fu_scooter_taylor' WHERE work_card_id = ?1").bind(source).run();
    await env.WP_OS_DB.prepare("INSERT INTO work_card_land_now (message_key, work_card_id, asked_by) VALUES (?1, ?2, 'fu_scooter_taylor')").bind(`inm_red-${++n}`, source).run();
    const work = await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(source).first();
    await runWebPropertyChangeCard(env, work as never);
    const run = (await env.WP_OS_DB.prepare("SELECT * FROM subscription_seat_run WHERE work_card_id = ?1 AND status = 'QUEUED'").bind(source).first<SeatRunRow>())!;
    await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = 'mac-test-jobs', claimed_at = ?2, attempt_count = 1 WHERE id = ?1").bind(run.id, new Date().toISOString()).run();
    const report = { phase: "LAND", status: "failed", reason: "checks are red", pr_url: PR(83) };
    await reportRun(env, { runId: run.id, deviceId: "mac-test-jobs", outputText: JSON.stringify(report) });
    const again = await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(source).first();
    await runWebPropertyChangeCard(env, again as never);
    expect((await state(source)).state).not.toBe("DONE");
    expect((await change(source)).landed_at).toBeNull();
    const card = await env.WP_OS_DB.prepare("SELECT description FROM work_card WHERE id = ?1").bind(source).first<{ description: string }>();
    expect(card!.description).toContain("LAND failed on the Mac: checks are red");
  });

  // Both shapes of a silent live check: an ok with no proof, and the Mac runner's own refusal of that result.
  it.each([
    ["an ok LAND with no live proof", { phase: "LAND", status: "ok", merge_sha: SHA, pr_url: PR(83) }],
    ["a LAND the runner refuses for want of proof", { phase: "LAND", status: "failed", reason: "an ok LAND must carry the live proof", pr_url: PR(83) }],
  ])("%s, every time: bounded tries, then blocked with the chief, never DONE and never reopened for ever", async (_shape, report) => {
    const source = await job();
    await env.WP_OS_DB.prepare("UPDATE web_property_change SET land_approved_at = '2026-12-25T12:00:00.000Z', land_approved_by = 'fu_scooter_taylor' WHERE work_card_id = ?1").bind(source).run();
    await env.WP_OS_DB.prepare("INSERT INTO work_card_land_now (message_key, work_card_id, asked_by) VALUES (?1, ?2, 'fu_scooter_taylor')").bind(`inm_silent-${++n}`, source).run();
    env.WP_OS_RUNNER_DISPATCH_TOKEN = "test-token";
    github = "MERGED";
    let clock = Date.now();
    let landRuns = 0;
    for (let i = 0; i < 24; i++) {
      clock += 31 * 60_000;
      await sweepTick(env, new Date(clock), {
        webPropertyChange: (e: Env, c: SweepCard) => runWebPropertyChangeCard(e, c),
        partnerSession: async () => ({ finished: true, blocked: false, progressed: false, detail: "the chief looked" }),
      } as never);
      const run = await env.WP_OS_DB.prepare("SELECT * FROM subscription_seat_run WHERE work_card_id = ?1 AND status = 'QUEUED'").bind(source).first<SeatRunRow>();
      if (!run) continue;
      landRuns++;
      await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = 'mac-test-jobs', claimed_at = ?2, attempt_count = 1 WHERE id = ?1").bind(run.id, new Date().toISOString()).run();
      expect((await reportRun(env, { runId: run.id, deviceId: "mac-test-jobs", outputText: JSON.stringify(report) })).accepted).toBe(true);
    }
    delete env.WP_OS_RUNNER_DISPATCH_TOKEN;
    expect(landRuns, "it did try").toBeGreaterThan(0);
    expect(landRuns, "three tries, one release because GitHub says merged, three more").toBeLessThanOrEqual(6);
    expect((await state(source)).state).toBe("BLOCKED");
    expect((await change(source)).landed_at).toBeNull();
    const rung = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.stuck_chief_handed'").bind(source).first<{ n: number }>();
    expect(rung!.n, "a chief of staff has it").toBeGreaterThan(0);
    // 24 whole sweeps: 46 to 57 seconds on a GitHub runner (main, 27 Dec 2026), too close to the file-wide 60.
  }, 150_000);
});
