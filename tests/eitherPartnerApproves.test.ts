import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { claimRun, progressRun, reportRun, withdrawUntouchedRun } from "../src/worker/ai/subscriptionSeats";
import { jobPhaseLine, mayMergeNow, parkPhase, pressStop, readWebPropertyChange, reopenClosedLandings, runWebPropertyChangeCard, type WebPropertyChangeCard } from "../src/worker/services/webPropertyChange";
import { stageWords } from "../src/client/pages/WebPropertyChangePanel";
import { CARRIED_BY_BUILD_ACTOR, mergeCard } from "../src/worker/services/mergeCards";
import { scheduleWork } from "../src/worker/services/chiefWork";
import { takeOverCard } from "../src/worker/services/developerDirection";
import { PARTNERS } from "../src/shared/registry/partners";
import { steerFromReply } from "../src/worker/services/emailThread";
import { firstReadOf } from "../src/worker/services/firstReadDecides";
import { threadReference } from "../src/shared/email/thread";
import { sweepOnce, type SweepCard } from "../src/worker/services/workSweep";
import { seeHeld } from "./helpers/ownerPage";

/**
 * ONE YES FROM EITHER MANAGING PARTNER IS ENOUGH, AND A STOP BEATS IT UNTIL IT IS LIVE (her ruling, 13 Dec 2026:
 * "going forward scooter should NEVER have to wait for me to approve anything and it can be either me OR him").
 * The fund deck still needs both (the last section).
 */
const SEQUOIA = "sequoia@westpeek.ventures";
const SCOOTER = "scooter@westpeek.ventures";
const MAC = "mac-1-jobs";
let t: TestDb;
let env: Env;
const sent: Array<{ to: string[]; subject: string; text: string }> = [];
seeHeld((n) => sent.push({ to: [n.to], subject: n.subject, text: n.text }));

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string };
      sent.push({ to: b.to, subject: b.subject, text: b.text });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

const db = () => env.WP_OS_DB;
const card = async (id: string) => (await db().prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Record<string, any>>())!;
const row = async (id: string) => (await readWebPropertyChange(env, id))!;
const tick = async (id: string) => runWebPropertyChangeCard(env, (await card(id)) as unknown as SweepCard);
const note = (id: string, who: string, body: string) =>
  db().prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, 'west-peek')").bind(`wcn_${crypto.randomUUID()}`, id, who, body).run();
const landRuns = async (id: string) =>
  (await db().prepare("SELECT id, status, attempt_count FROM subscription_seat_run WHERE work_card_id = ?1 AND json_extract(job_json, '$.phase') = 'LAND' ORDER BY rowid").bind(id).all<{ id: string; status: string; attempt_count: number }>()).results ?? [];
/** What each partner was emailed since `from`, as one text each. */
const told = (from: number) => ({ sequoia: sent.slice(from).filter((m) => m.to.includes(SEQUOIA)).map((m) => `${m.subject}\n${m.text}`).join("\n"), scooter: sent.slice(from).filter((m) => m.to.includes(SCOOTER)).map((m) => `${m.subject}\n${m.text}`).join("\n") });
const NOT_LIVE = /nothing (goes|went) live/i;

let n = 0;
/** A site job Scooter asked for, its preview approved by `yes`, its landing queued for the Mac. */
async function landing(over: { yes?: string | null; publishReady?: boolean; parts?: string[] } = {}): Promise<string> {
  const id = `wc_either_${++n}`;
  await db()
    .prepare(`INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, created_by, kind, requested_by_email, request_json, work_attempts)
              VALUES (?1, 'Change joinwestpeek.com: the beats button', 'x', 'AI', 'aie_porter', 'IN_PROGRESS', 'NORMAL', 'INTERNAL', 'west-peek', 'test', 'WEB_PROPERTY_CHANGE', ?2, ?3, 1)`)
    .bind(id, SCOOTER, JSON.stringify({ property_host: "joinwestpeek.com", ask: "the beats button", target_repo: "join-west-peek-main" })).run();
  const yes = over.yes === undefined ? "fu_sequoia_taylor" : over.yes;
  await db()
    .prepare(`INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase, plan_filed_at, asks_json, plan_approved_at, plan_approved_by, pr_url, pr_number, branch, check_state, check_green_at, preview_url, preview_emailed_at, publish_ready, preview_only, land_approved_at, land_approved_by)
              VALUES (?1, 'join-west-peek-main', 'joinwestpeek.com', 'the beats button', 'BUILD', '2026-12-13T10:00:00.000Z', '[]', '2026-12-13T10:01:00.000Z', 'fu_scooter_taylor', 'https://github.com/seq23/join-west-peek-main/pull/21', 21, 'porter/x', 'GREEN', '2026-12-13T10:30:00.000Z', 'https://x.pages.dev', ?2, ?3, ?4, ?5, ?6)`)
    .bind(id, yes ? "2026-12-13T10:31:00.000Z" : null, over.publishReady ? 1 : 0, over.publishReady ? 0 : 1, yes ? "2026-12-13T10:40:00.000Z" : null, yes).run();
  for (const [i, repo] of (over.parts ?? []).entries()) {
    await db().prepare("INSERT INTO web_property_change_part (work_card_id, position, repo, property_host, pr_url, pr_number, check_state, check_green_at) VALUES (?1, ?2, ?3, ?3, ?4, ?5, 'GREEN', '2026-12-13T10:30:00.000Z')").bind(id, i, repo, `https://github.com/seq23/${repo}/pull/${30 + i}`, 30 + i).run();
  }
  const parked = await parkPhase(env, (await card(id)) as unknown as WebPropertyChangeCard, await row(id), "LAND", {});
  expect(parked, JSON.stringify(parked)).toMatchObject({ parked: true });
  return id;
}
/** The Mac takes the card's landing. Every other queued job waits, so the claim is this card's. */
async function claimed(id: string): Promise<string> {
  const run = (await claimRun(env, MAC, ["claude_code", "codex"], new Date(), ["LOCAL_JOB"]))!;
  expect(run.work_card_id).toBe(id);
  return run.id;
}
const report = (runId: string, body: Record<string, unknown>) => reportRun(env, { runId, deviceId: MAC, outputText: JSON.stringify({ phase: "LAND", ...body }) });
const MERGED = { status: "ok", merge_sha: "abc1234def", live_proof: "curl https://joinwestpeek.com -> 200" };
const REFUSED = { status: "failed", reason: "NAMED STOP [YES_TAKEN_BACK] nothing was merged", merged: "NO" };

describe("a stop or a change while it lands: nothing is promised that is not certain", () => {
  it("before any machine took the landing: it is withdrawn, and 'nothing goes live' is true", async () => {
    const id = await landing();
    const from = sent.length;
    await note(id, "fu_scooter_taylor", "stop");
    expect(await tick(id)).toMatchObject({ blocked: true });
    expect((await landRuns(id)).map((r) => r.status)).toEqual(["ABANDONED"]);
    expect(await row(id)).toMatchObject({ phase: "BUILD", land_approved_at: null, current_run_id: null });
    expect((await card(id)).state).toBe("BLOCKED");
    for (const who of Object.values(told(from))) expect(who).toMatch(NOT_LIVE);
    expect(told(from).sequoia).toContain("Scooter said stop");
  });

  it("a machine that takes the landing in the same second wins: the withdrawal says it was too late to withdraw", async () => {
    const id = await landing();
    const run = await claimed(id);
    expect(await withdrawUntouchedRun(env, run, "stop")).toBe(false);
    await db().prepare("UPDATE subscription_seat_run SET status = 'QUEUED', claimed_by = NULL WHERE id = ?1").bind(run).run();
    expect(await withdrawUntouchedRun(env, run, "stop"), "handed back after a nap: it may have merged").toBe(false);
    await claimed(id);
    await report(run, MERGED);
    await tick(id);
  });

  it("while the Mac holds it: both hear it may be too late, the Mac is refused the merge, and only then 'nothing went live'", async () => {
    const id = await landing();
    const run = await claimed(id);
    expect(await mayMergeNow(env, run)).toMatchObject({ answer: "YES" });
    const from = sent.length;
    await note(id, "fu_scooter_taylor", "stop");
    expect(await mayMergeNow(env, run), "unread words are waited for").toMatchObject({ answer: "WAIT" });
    expect(await tick(id)).toMatchObject({ blocked: false });
    const first = told(from);
    for (const who of [first.sequoia, first.scooter]) {
      expect(who).toMatch(/if there is still time/);
      expect(who, "not certain, so not said").not.toMatch(NOT_LIVE);
    }
    expect((await card(id)).state, "the report must still be read").not.toBe("BLOCKED");
    expect((await landRuns(id))[0]!.status, "the run stays the Mac's, so its report is taken").toBe("CLAIMED");
    expect((await progressRun(env, { runId: run, deviceId: MAC })).accepted, "the landing is never killed half way through a deploy").toBe(true);
    expect(await mayMergeNow(env, run)).toMatchObject({ answer: "NO", why: expect.stringContaining("Scooter said stop") });
    // The sweep passes again before the report: nobody is told twice.
    const quiet = sent.length;
    await tick(id);
    expect(sent.length).toBe(quiet);

    expect((await report(run, REFUSED)).accepted).toBe(true);
    expect(await tick(id)).toMatchObject({ blocked: true });
    const then = told(quiet);
    for (const who of [then.sequoia, then.scooter]) expect(who).toMatch(/Stopped in time: nothing went live/);
    expect(await row(id)).toMatchObject({ phase: "BUILD", land_approved_at: null, merge_sha: null });
    const held = await parkPhase(env, (await card(id)) as unknown as WebPropertyChangeCard, await row(id), "LAND", {});
    expect(held).toMatchObject({ parked: false });
  });

  it("the merge won: the card is live on the yes it had, and both hear the stop came too late and how to undo it", async () => {
    const id = await landing();
    const run = await claimed(id);
    await note(id, "fu_scooter_taylor", "stop");
    await tick(id);
    const from = sent.length;
    expect((await report(run, MERGED)).accepted).toBe(true);
    expect(await tick(id)).toMatchObject({ finished: true });
    expect(await row(id)).toMatchObject({ phase: "DONE", merge_sha: "abc1234def", land_approved_by: "fu_sequoia_taylor" });
    expect((await card(id)).state).toBe("DONE");
    for (const who of [told(from).sequoia, told(from).scooter]) {
      expect(who).toMatch(/too late/);
      expect(who).toMatch(/is live/);
      expect(who).toMatch(/undo this change on joinwestpeek\.com/);
      expect(who, "the subject is whole on a phone").toMatch(/— live already\n/);
      expect(who).not.toMatch(NOT_LIVE);
    }
    expect(String((await card(id)).description)).toMatch(/Scooter said stop, but too late/);
  });

  it("the stop arrives after the merge, before its report is read: live, never 'nothing goes live'", async () => {
    const id = await landing();
    const run = await claimed(id);
    await report(run, MERGED);
    const from = sent.length;
    await note(id, "fu_sequoia_taylor", "stop");
    expect(await tick(id)).toMatchObject({ finished: true });
    expect((await row(id)).merge_sha).toBe("abc1234def");
    const both = `${told(from).sequoia}${told(from).scooter}`;
    expect(both).toMatch(/too late/);
    expect(both).not.toMatch(NOT_LIVE);
  });

  it("merged, but the landing failed after it: said as merged and not read yet, once, and the landing is finished", async () => {
    const id = await landing();
    const run = await claimed(id);
    await note(id, "fu_scooter_taylor", "stop");
    await tick(id);
    const from = sent.length;
    await report(run, { status: "failed", reason: "~/bin/land stopped: #21 IS MERGED, main is red", merged: "YES", merge_sha: "abc1234def" });
    await tick(id);
    expect(told(from).scooter).toMatch(/already merged\. I have not read the live site yet/);
    expect(told(from).scooter).not.toMatch(/so it is live|is live or about to be/);
    // He says it again after being told it is merged: nothing new to say, and the landing is not stopped half done.
    const repeated = sent.length;
    await note(id, "fu_scooter_taylor", "stop");
    await tick(id);
    expect(sent.length).toBe(repeated);
    const again = await claimed(id);
    expect(await mayMergeNow(env, again), "nothing stands against finishing the deploy").toMatchObject({ answer: "YES" });
    const quiet = sent.length;
    await report(again, MERGED);
    expect(await tick(id)).toMatchObject({ finished: true });
    expect(`${told(quiet).sequoia}${told(quiet).scooter}`).not.toMatch(/too late/);
  });

  it("the Mac never said whether it merged: the Mac is asked again, and after three tries both are told it is not known", async () => {
    const id = await landing();
    await claimed(id);
    await note(id, "fu_scooter_taylor", "stop");
    await tick(id);
    const from = sent.length;
    const lost = async () => db().prepare("UPDATE subscription_seat_run SET status = 'ABANDONED', resolution = 'went quiet' WHERE work_card_id = ?1 AND status = 'CLAIMED'").bind(id).run();
    await lost();
    await tick(id);
    await tick(id);
    expect((await landRuns(id)).at(-1), "asked again").toMatchObject({ status: "QUEUED" });
    expect(`${told(from).sequoia}${told(from).scooter}`).toBe("");
    const second = await claimed(id);
    expect(await mayMergeNow(env, second)).toMatchObject({ answer: "NO" });
    await lost();
    await db().prepare("UPDATE work_card SET work_attempts = 3 WHERE id = ?1").bind(id).run();
    expect(await tick(id)).toMatchObject({ blocked: true });
    for (const who of [told(from).sequoia, told(from).scooter]) {
      expect(who).toMatch(/could not confirm whether this went live/);
      expect(who).not.toMatch(NOT_LIVE);
    }
    expect((await row(id)).land_approved_at).toBeNull();
  });

  it("several repos, one already merged: both hear which is merged and which is not", async () => {
    const id = await landing({ parts: ["join-west-peek-main", "westpeek-live"] });
    const run = await claimed(id);
    await note(id, "fu_sequoia_taylor", "stop");
    await tick(id);
    const from = sent.length;
    await report(run, { status: "failed", reason: "NAMED STOP [YES_TAKEN_BACK]", parts: [{ repo: "join-west-peek-main", merge_sha: "aaa1111bbb" }] });
    expect(await tick(id)).toMatchObject({ blocked: true });
    for (const who of [told(from).sequoia, told(from).scooter]) {
      expect(who).toMatch(/Already merged: join-west-peek-main\. Not merged: westpeek-live/);
      expect(who).not.toMatch(/Already live/);
      expect(who).toMatch(/partly merged/i);
      expect(who).not.toMatch(/partly live/i);
      expect(who).not.toMatch(NOT_LIVE);
    }
  });

  it("a change while it lands is never lost: stopped in time it is built, too late it is its own job", async () => {
    const won = await landing();
    const run = await claimed(won);
    await note(won, "fu_scooter_taylor", "changes: make the button gold");
    await tick(won);
    await report(run, REFUSED);
    await tick(won);
    await tick(won);
    expect(await row(won)).toMatchObject({ phase: "BUILD", refresh_intent: "CHANGES", rebuilt_for: expect.stringContaining("gold"), land_approved_at: null });
    await db().prepare("UPDATE subscription_seat_run SET status = 'ABANDONED', resolution = 'test over' WHERE work_card_id = ?1 AND status = 'QUEUED'").bind(won).run();

    const lost = await landing();
    const run2 = await claimed(lost);
    await note(lost, "fu_scooter_taylor", "changes: make the button silver");
    await tick(lost);
    const from = sent.length;
    await report(run2, MERGED);
    expect(await tick(lost)).toMatchObject({ finished: true });
    const next = await db().prepare("SELECT w.ask, c.kind FROM web_property_change w JOIN work_card c ON c.id = w.work_card_id WHERE w.ask LIKE '%silver%'").first<{ ask: string; kind: string }>();
    expect(next?.kind).toBe("WEB_PROPERTY_CHANGE");
    expect(told(from).scooter).toMatch(/started it as its own job/);
  });

  it("an auto-landing plan has no second yes to take back, and a stop still stops it", async () => {
    const id = await landing({ yes: null, publishReady: true });
    const run = await claimed(id);
    await note(id, "fu_sequoia_taylor", "stop");
    await tick(id);
    expect(await mayMergeNow(env, run)).toMatchObject({ answer: "NO" });
    await report(run, REFUSED);
    expect(await tick(id)).toMatchObject({ blocked: true });
    expect(await parkPhase(env, (await card(id)) as unknown as WebPropertyChangeCard, await row(id), "LAND", {})).toMatchObject({ parked: false });
  });

  it("'preview' while it lands is a change of mind too, and says only what is certain", async () => {
    const id = await landing({ yes: null, publishReady: true });
    const run = await claimed(id);
    await note(id, "fu_scooter_taylor", "preview");
    await tick(id);
    expect(await mayMergeNow(env, run)).toMatchObject({ answer: "NO" });
    await report(run, REFUSED);
    await tick(id);
    expect(await row(id)).toMatchObject({ phase: "BUILD", preview_only: 1 });
  });

  it("a stranger's 'stop' changes nothing, and a held or closed card never merges", async () => {
    const id = await landing();
    const run = await claimed(id);
    await note(id, "fu_subscription_claimer", "stop");
    expect(await mayMergeNow(env, run)).toMatchObject({ answer: "YES" });
    await db().prepare("UPDATE work_card SET held_at = '2026-12-13T11:00:00Z', held_reason = 'test' WHERE id = ?1").bind(id).run();
    expect(await mayMergeNow(env, run)).toMatchObject({ answer: "NO" });
    await db().prepare("UPDATE work_card SET held_at = NULL, held_reason = NULL WHERE id = ?1").bind(id).run();
    expect(await mayMergeNow(env, "run_nobody")).toMatchObject({ answer: "NO" });
    await report(run, MERGED);
    await tick(id);
  });

  it("the question comes through the Mac's own door, scoped to the machine that holds the run", async () => {
    const id = await landing();
    const run = await claimed(id);
    const ask = async (device: string) => {
      const res = await handleRequest(new Request("https://test.local/api/subscription-seats/progress", { method: "POST", headers: { "x-wpos-dev-user": "subscription-claimer@joinwestpeek.com", "content-type": "application/json" }, body: JSON.stringify({ run_id: run, device_id: device, before_merge: true }) }), env);
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    expect(await ask(MAC)).toMatchObject({ status: 200, body: { may_merge: "YES" } });
    expect((await ask("another-mac")).status).toBe(409);
    await report(run, MERGED);
    await tick(id);
  });
});

/**
 * THE BUTTON IS THE SAME STOP (13 Dec 2026). "Stop this work", "Hold for me", "Drop it" and "Merge into…" wrote the card
 * and nothing else: pressed while the Mac was landing the job, the card read cancelled, the Mac's run was abandoned
 * between a merge and its deploy, and nobody was told the site was live.
 */
describe("a button pressed while it lands is the same stop as a partner's word", () => {
  const call = async (who: string, method: string, path: string, body: unknown) => {
    const res = await handleRequest(new Request(`https://test.local/api/work-cards/${path}`, { method, headers: { "x-wpos-dev-user": who, "content-type": "application/json" }, body: JSON.stringify(body) }), env);
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const cancel = (who: string, id: string) => call(who, "PATCH", id, { state: "CANCELLED" });
  const hold = (who: string, id: string, reason = "not before the event") => call(who, "POST", `${id}/hold`, { reason });
  const sweep = () => sweepOnce(env, new Date());
  const stops = async (id: string) => (await db().prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND event_type = 'web_property_change.stop_while_landing'").bind(id).first<{ n: number }>())!.n;
  /** The run ends without a word: the Mac slept, or lost its connection, and the reaper gave it up. */
  const quiet = (id: string) => db().prepare("UPDATE subscription_seat_run SET status = 'ABANDONED', resolution = 'went quiet' WHERE work_card_id = ?1 AND status = 'CLAIMED'").bind(id).run();
  const both = (from: number) => [told(from).sequoia, told(from).scooter];

  /** Each case has the Mac and the sweep to itself: other cards' jobs are closed and their cards set aside. */
  const alone = async () => {
    await db().prepare("UPDATE subscription_seat_run SET status = 'ABANDONED', resolution = 'another case' WHERE status IN ('QUEUED', 'CLAIMED')").run();
    await db().prepare("UPDATE web_property_change SET current_run_id = NULL").run();
    await db().prepare("UPDATE work_card SET lease_until = '2099-01-01T00:00:00.000Z' WHERE state IN ('OPEN', 'IN_PROGRESS') AND held_at IS NULL").run();
  };
  beforeAll(async () => {
    await db().prepare("INSERT INTO firm_user (id, email, full_name, status) VALUES ('fu_test_member', 'member@westpeek.ventures', 'Maya Member', 'ACTIVE')").run();
  });
  beforeEach(alone);
  afterAll(alone);

  it("cancel before any machine took it: cancelled at once, nothing goes live, and both are told", async () => {
    const id = await landing();
    const from = sent.length;
    const res = await cancel(SCOOTER, id);
    expect(res).toMatchObject({ status: 200, body: { state: "CANCELLED", said: expect.stringMatching(NOT_LIVE) } });
    expect((await landRuns(id)).map((r) => r.status)).toEqual(["ABANDONED"]);
    expect(await row(id)).toMatchObject({ phase: "BUILD", land_approved_at: null, current_run_id: null });
    for (const who of both(from)) {
      expect(who).toMatch(NOT_LIVE);
      expect(who).toMatch(/Scooter pressed stop/);
      expect(who, "how to undo it").toMatch(/reopen the card/i);
    }
    expect(await claimRun(env, MAC, ["claude_code", "codex"], new Date(), ["LOCAL_JOB"]), "no landing is left to run").toBeNull();
    // Reopened, as the email says: it starts again from its preview and waits for a new yes.
    expect((await call(SCOOTER, "PATCH", id, { state: "OPEN" })).status).toBe(200);
    expect(await tick(id)).toMatchObject({ blocked: true });
    expect((await landRuns(id)).map((r) => r.status)).toEqual(["ABANDONED"]);
  });

  it("cancel while the Mac checks: not called cancelled yet, the merge is refused, then cancelled and both told it stopped in time", async () => {
    const id = await landing();
    const run = await claimed(id);
    const from = sent.length;
    const res = await cancel(SCOOTER, id);
    expect(res.status).toBe(200);
    expect(res.body.said).toMatch(/stops if there is still time/);
    expect(res.body.said).toMatch(/both hear which/);
    expect(res.body.said, "not known yet, so not said").not.toMatch(NOT_LIVE);
    expect(res.body.state).not.toBe("CANCELLED");
    expect(String((await card(id)).next_action), "the card says it too").toMatch(/if there is still time/);
    for (const who of both(from)) {
      expect(who).toMatch(/if there is still time/);
      expect(who).not.toMatch(NOT_LIVE);
    }
    expect((await progressRun(env, { runId: run, deviceId: MAC })).accepted, "the Mac is never cut off half way").toBe(true);
    expect(await mayMergeNow(env, run)).toMatchObject({ answer: "NO", why: expect.stringContaining("Scooter") });
    const then = sent.length;
    expect((await report(run, REFUSED)).accepted).toBe(true);
    await sweep();
    expect(await card(id)).toMatchObject({ state: "CANCELLED", next_action: null });
    expect(await row(id)).toMatchObject({ phase: "BUILD", land_approved_at: null, merge_sha: null });
    for (const who of both(then)) {
      expect(who).toMatch(/Stopped in time: nothing went live/);
      expect(who).toMatch(/cancelled/);
      expect(who).toMatch(/reopen the card/i);
    }
  });

  it("cancel after the merge: the card ends live, never cancelled, and both hear it is live and how to undo it", async () => {
    const id = await landing();
    const run = await claimed(id);
    expect(await mayMergeNow(env, run)).toMatchObject({ answer: "YES" });
    await cancel(SCOOTER, id);
    expect((await progressRun(env, { runId: run, deviceId: MAC })).accepted, "the deploy is finished, not abandoned").toBe(true);
    const from = sent.length;
    expect((await report(run, MERGED)).accepted).toBe(true);
    await sweep();
    expect((await card(id)).state).toBe("DONE");
    expect(await row(id)).toMatchObject({ phase: "DONE", merge_sha: "abc1234def" });
    for (const who of both(from)) {
      expect(who).toMatch(/too late/);
      expect(who).toMatch(/undo this change on joinwestpeek\.com/);
      expect(who).not.toMatch(NOT_LIVE);
    }
  });

  it("cancel in the second it goes live: the finished job is never written cancelled", async () => {
    const id = await landing();
    await report(await claimed(id), MERGED);
    await sweep();
    const from = sent.length;
    expect(await pressStop(env, id, "fu_scooter_taylor", { to: "CANCEL" }, "Stop this work")).toMatchObject({ landing: true, said: expect.stringMatching(/already live on joinwestpeek\.com/) });
    expect((await card(id)).state).toBe("DONE");
    expect(sent.length).toBe(from);
  });

  it("cancel twice: one stop and one email each, and the second press says the same thing", async () => {
    const id = await landing();
    const run = await claimed(id);
    await cancel(SCOOTER, id);
    const from = sent.length;
    const again = await cancel(SCOOTER, id);
    expect(again.body.said).toMatch(/if there is still time/);
    expect(sent.length).toBe(from);
    expect(await stops(id)).toBe(1);
    await report(run, REFUSED);
    await sweep();
    expect((await card(id)).state).toBe("CANCELLED");
  });

  it("the last press decides where it ends: hold, then cancel, ends cancelled with no second warning", async () => {
    const id = await landing();
    const run = await claimed(id);
    await hold(SCOOTER, id);
    const from = sent.length;
    await cancel("sequoia@westpeek.ventures", id);
    expect(sent.length).toBe(from);
    await report(run, REFUSED);
    await sweep();
    expect(await card(id)).toMatchObject({ state: "CANCELLED", held_at: null });
  });

  it("hold, then a yes while the Mac still has it: the yes does not land it, and the card ends held with the reason and who", async () => {
    const id = await landing();
    const run = await claimed(id);
    const res = await hold(SCOOTER, id);
    expect(res).toMatchObject({ status: 200, body: { said: expect.stringMatching(/if there is still time/) } });
    expect((await card(id)).held_at, "a held card is never read, so it is not held until the Mac answers").toBeNull();
    await note(id, "fu_sequoia_taylor", "approved");
    await tick(id);
    expect(await mayMergeNow(env, run)).toMatchObject({ answer: "NO" });
    const from = sent.length;
    await report(run, REFUSED);
    await sweep();
    expect(await card(id)).toMatchObject({ held_reason: "not before the event", held_by: "fu_scooter_taylor", held_at: expect.any(String), lease_until: null });
    for (const who of both(from)) {
      expect(who).toMatch(/Stopped in time/);
      expect(who).toMatch(/until it is released/);
    }
    // Released, it goes back to its preview and waits for a new yes: the old one never lands it.
    expect((await call(SCOOTER, "POST", `${id}/release`, {})).status).toBe(200);
    await tick(id);
    expect((await landRuns(id)).filter((r) => r.status === "QUEUED")).toEqual([]);
    expect(await row(id)).toMatchObject({ phase: "BUILD", land_approved_at: null });
  });

  it("hold before any machine took it: held at once, and it says nothing goes live", async () => {
    const id = await landing();
    const res = await hold(SCOOTER, id);
    expect(res).toMatchObject({ status: 200, body: { state: "HELD", said: expect.stringMatching(NOT_LIVE) } });
    expect((await landRuns(id)).map((r) => r.status)).toEqual(["ABANDONED"]);
    expect(await card(id)).toMatchObject({ held_reason: "not before the event", held_by: "fu_scooter_taylor" });
  });

  it("the Mac goes silent: nobody is told it stopped, the Mac is asked again, and at the end both are told it is not known", async () => {
    const id = await landing();
    await claimed(id);
    await cancel(SCOOTER, id);
    const from = sent.length;
    await quiet(id);
    await sweep();
    await sweep();
    expect((await landRuns(id)).at(-1), "asked again").toMatchObject({ status: "QUEUED" });
    expect(sent.length).toBe(from);
    await claimed(id);
    await quiet(id);
    await db().prepare("UPDATE work_card SET work_attempts = 2, lease_until = NULL WHERE id = ?1").bind(id).run();
    await sweep();
    expect((await card(id)).state, "never cancelled on a guess").toBe("BLOCKED");
    for (const who of both(from)) {
      expect(who).toMatch(/could not confirm whether this went live/);
      expect(who).not.toMatch(NOT_LIVE);
      expect(who, "the preview email says nothing goes live; nobody knows that here").not.toMatch(/Preview ready/);
    }
    // Once nothing is landing, the same button simply closes the card.
    expect((await cancel(SCOOTER, id)).body.state).toBe("CANCELLED");
  });

  it("GitHub could not be read: 'not known', never 'stopped', and the Mac is asked again", async () => {
    const id = await landing();
    const run = await claimed(id);
    await cancel(SCOOTER, id);
    const from = sent.length;
    await report(run, { status: "failed", reason: "gh: could not reach GitHub" });
    await sweep();
    await sweep();
    expect(sent.length).toBe(from);
    expect((await card(id)).state).not.toBe("CANCELLED");
    const again = await claimed(id);
    await report(again, REFUSED);
    await sweep();
    expect((await card(id)).state).toBe("CANCELLED");
  });

  it("a stopped landing waiting on somebody: drop it there and GitHub is asked before anybody is told it is off", async () => {
    const id = await landing();
    const run = await claimed(id);
    await report(run, { status: "failed", reason: "~/bin/land stopped: no answer from GitHub" });
    await db().prepare("UPDATE work_card SET work_attempts = 2, lease_until = NULL WHERE id = ?1").bind(id).run();
    await sweep();
    await sweep();
    expect((await card(id)).state).toBe("BLOCKED");
    const res = await call(SCOOTER, "POST", `${id}/unblock`, { action: "DROP", text: "we do not need it" });
    expect(res).toMatchObject({ status: 200, body: { ok: true, said: expect.stringMatching(/if there is still time/) } });
    expect(res.body.said).not.toMatch(/Dropped/);
    await sweep();
    const again = await claimed(id);
    expect(await mayMergeNow(env, again)).toMatchObject({ answer: "NO" });
    await report(again, REFUSED);
    await sweep();
    expect((await card(id)).state).toBe("CANCELLED");
    expect(String((await card(id)).description)).toContain("we do not need it");
  });

  it("merged into another job by button: folded only once the landing has stopped, and never when it won", async () => {
    const into = async () => {
      const id = `wc_either_into_${++n}`;
      await db().prepare("INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, created_by) VALUES (?1, 'The bigger job', 'x', 'HUMAN', 'fu_scooter_taylor', 'BLOCKED', 'NORMAL', 'INTERNAL', 'west-peek', 'test')").bind(id).run().catch(async () => {
        await db().prepare("INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, created_by) VALUES (?1, 'The bigger job', 'x', 'HUMAN', 'fu_scooter_taylor', 'OPEN', 'NORMAL', 'INTERNAL', 'west-peek', 'test')").bind(id).run();
      });
      return id;
    };
    const stopped = await landing();
    const run = await claimed(stopped);
    const target = await into();
    const res = await call(SCOOTER, "POST", `${stopped}/merge-into`, { into: target });
    expect(res).toMatchObject({ status: 200, body: { said: expect.stringMatching(/if there is still time/) } });
    expect((await card(stopped)).merged_into_card_id).toBeNull();
    expect((await progressRun(env, { runId: run, deviceId: MAC })).accepted).toBe(true);
    await report(run, REFUSED);
    await sweep();
    expect(await card(stopped)).toMatchObject({ state: "CANCELLED", merged_into_card_id: target });

    const won = await landing();
    const run2 = await claimed(won);
    await call(SCOOTER, "POST", `${won}/merge-into`, { into: await into() });
    await report(run2, MERGED);
    await sweep();
    expect(await card(won)).toMatchObject({ state: "DONE", merged_into_card_id: null });
  });

  it("a colleague who may press the button still may: the same stop in her name, and both partners hear it", async () => {
    const id = await landing();
    const run = await claimed(id);
    const from = sent.length;
    const res = await cancel("member@westpeek.ventures", id);
    expect(res).toMatchObject({ status: 200, body: { said: expect.stringMatching(/if there is still time/) } });
    expect(await mayMergeNow(env, run)).toMatchObject({ answer: "NO", why: expect.stringContaining("Maya") });
    for (const who of both(from)) expect(who).toMatch(/Maya pressed stop/);
    await report(run, REFUSED);
    await sweep();
    expect((await card(id)).state).toBe("CANCELLED");
  });

  it("a person who may not see the card changes nothing: the landing goes on", async () => {
    const id = await landing();
    await db().prepare("UPDATE work_card SET privacy_label = 'RESTRICTED' WHERE id = ?1").bind(id).run();
    const run = await claimed(id);
    expect((await cancel("member@westpeek.ventures", id)).status).toBe(404);
    expect((await hold("member@westpeek.ventures", id)).status).toBe(404);
    expect(await stops(id)).toBe(0);
    expect(await mayMergeNow(env, run)).toMatchObject({ answer: "YES" });
    await report(run, MERGED);
    await sweep();
    expect((await card(id)).state).toBe("DONE");
  });

  it("told it is merged while the deploy is finished: pressing again is honest, and the finish is not stopped", async () => {
    const id = await landing();
    const run = await claimed(id);
    await cancel(SCOOTER, id);
    await report(run, { status: "failed", reason: "~/bin/land stopped: #21 IS MERGED, main is red", merged: "YES", merge_sha: "abc1234def" });
    await sweep();
    await sweep();
    const again = await claimed(id);
    const from = sent.length;
    const res = await cancel(SCOOTER, id);
    expect(res.body.said).toMatch(/already merged for joinwestpeek\.com/);
    expect(res.body.said).not.toMatch(/live/);
    expect(res.body.said).toMatch(/undo this change on joinwestpeek\.com/);
    expect(sent.length).toBe(from);
    expect(await mayMergeNow(env, again)).toMatchObject({ answer: "YES" });
    // The finish gave up: the card may be closed, and the screen still says the change is merged.
    await report(again, { status: "failed", reason: "main is still red", merged: "YES", merge_sha: "abc1234def" });
    await db().prepare("UPDATE work_card SET work_attempts = 2, lease_until = NULL WHERE id = ?1").bind(id).run();
    await sweep();
    await db().prepare("UPDATE subscription_seat_run SET status = 'ABANDONED', resolution = 'test over' WHERE work_card_id = ?1 AND status = 'QUEUED'").bind(id).run();
    await db().prepare("UPDATE web_property_change SET current_run_id = NULL WHERE work_card_id = ?1").bind(id).run();
    const closed = await cancel(SCOOTER, id);
    expect(closed.body).toMatchObject({ state: "CANCELLED", said: expect.stringMatching(/already merged on joinwestpeek\.com/) });
  });

  it("closed by anything else while the Mac lands it: the run is not cut off, its report is read, and the card ends true", async () => {
    const stopped = await landing();
    const run = await claimed(stopped);
    await db().prepare("UPDATE work_card SET state = 'CANCELLED', lease_until = NULL WHERE id = ?1").bind(stopped).run();
    expect((await progressRun(env, { runId: run, deviceId: MAC })).accepted).toBe(true);
    expect(await mayMergeNow(env, run)).toMatchObject({ answer: "NO" });
    let from = sent.length;
    await report(run, REFUSED);
    await sweep();
    expect((await card(stopped)).state).toBe("CANCELLED");
    for (const who of both(from)) expect(who).toMatch(/Stopped in time: nothing went live/);
    from = sent.length;
    await sweep();
    expect(sent.length, "settled once").toBe(from);

    const won = await landing();
    const run2 = await claimed(won);
    await db().prepare("UPDATE work_card SET held_at = '2026-12-13T11:00:00Z', held_by = 'aie_wren', held_reason = 'Wren took this over', lease_until = NULL WHERE id = ?1").bind(won).run();
    from = sent.length;
    await report(run2, MERGED);
    await sweep();
    expect(await card(won), "live, so neither held nor cancelled").toMatchObject({ state: "DONE", held_at: null });
    for (const who of both(from)) {
      expect(who).toMatch(/too late/);
      expect(who).toMatch(/undo this change/);
    }
  });

  it("preserves a newer hold when the landing sweep read an older card", async () => {
    const id = await landing();
    const run = await claimed(id);
    await db().prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
    await report(run, REFUSED);

    const database = db();
    const prepare = database.prepare.bind(database);
    const newerHold = { state: "OPEN", held_at: "2026-12-13T11:00:00Z", held_reason: "Wait for another review" };
    const interleavedDb: D1Database = {
      batch: database.batch.bind(database),
      dump: database.dump.bind(database),
      exec: database.exec.bind(database),
      withSession: (constraint) => database.withSession(constraint),
      prepare(sql) {
        const statement = prepare(sql);
        if (!sql.includes("AS closed_by")) return statement;
        return {
          bind: statement.bind.bind(statement),
          first: statement.first.bind(statement),
          run: statement.run.bind(statement),
          raw: statement.raw.bind(statement),
          async all<T>() {
            const result = await statement.all<T>();
            await prepare("UPDATE work_card SET state = ?2, held_at = ?3, held_reason = ?4 WHERE id = ?1")
              .bind(id, newerHold.state, newerHold.held_at, newerHold.held_reason).run();
            return result;
          },
        };
      },
    };
    const reopened = await reopenClosedLandings({ ...env, WP_OS_DB: interleavedDb });
    expect(await card(id)).toMatchObject(newerHold);
    expect(await stops(id)).toBe(0);
    expect(reopened).not.toContain(id);
  });

  it("closed by anything else and the Mac cannot say: it is asked again, and the card goes back as it was", async () => {
    const id = await landing();
    await claimed(id);
    await db().prepare("UPDATE work_card SET held_at = '2026-12-13T11:00:00Z', held_by = 'tail:fu_sequoia_taylor', held_reason = 'Taken over by hand', lease_until = NULL WHERE id = ?1").bind(id).run();
    const from = sent.length;
    await quiet(id);
    await sweep();
    await sweep();
    const again = await claimed(id);
    expect(await mayMergeNow(env, again)).toMatchObject({ answer: "NO" });
    expect(sent.length).toBe(from);
    await report(again, REFUSED);
    await sweep();
    expect(await card(id)).toMatchObject({ held_by: "tail:fu_sequoia_taylor", held_reason: "Taken over by hand", held_at: "2026-12-13T11:00:00Z" });
  });

  it("a developer takes it over while the Mac has it: the landing that went back in the queue is still asked, and the takeover says so", async () => {
    const id = await landing();
    await claimed(id);
    await db().prepare("UPDATE subscription_seat_run SET status = 'QUEUED', claimed_by = NULL WHERE work_card_id = ?1 AND status = 'CLAIMED'").bind(id).run();
    const took = await takeOverCard(env, id, { why: "fixing it by hand", by: { partner: PARTNERS[0]!, viaTail: true, label: "Sequoia (developer)" }, enteredBy: "test" });
    expect(took).toMatchObject({ ok: true, detail: expect.stringMatching(/if there is still time/) });
    const again = await claimed(id);
    expect(await mayMergeNow(env, again)).toMatchObject({ answer: "NO" });
    const from = sent.length;
    await report(again, REFUSED);
    await sweep();
    for (const who of both(from)) expect(who).toMatch(/The developer held the card/);
    expect(String((await card(id)).held_reason)).toMatch(/fixing it by hand/);
  });

  it("Wren takes it over while the Mac has it: that landing is not withdrawn either", async () => {
    const id = await landing();
    await claimed(id);
    await db().prepare("UPDATE subscription_seat_run SET status = 'QUEUED', claimed_by = NULL WHERE work_card_id = ?1 AND status = 'CLAIMED'").bind(id).run();
    await db().prepare("UPDATE ai_employee_profile SET manager_employee_id = 'aie_wren' WHERE ai_employee_id = 'aie_porter'").run();
    expect(await scheduleWork(env, "aie_wren", { op: "take_over", card_id: id, reason: "stuck for two days" })).toMatchObject({ ok: true });
    expect((await landRuns(id)).map((r) => r.status)).toEqual(["QUEUED"]);
  });

  it("a build that carries another job's branch never folds that job away while it lands", async () => {
    const id = await landing();
    const run = await claimed(id);
    const other = await landing();
    const out = await mergeCard(env, { fromCardId: id, intoCardId: other, actor: CARRIED_BY_BUILD_ACTOR });
    expect(out).toMatchObject({ ok: false, reason: expect.stringMatching(/on its way live/) });
    expect((await progressRun(env, { runId: run, deviceId: MAC })).accepted).toBe(true);
    expect((await card(id)).state).not.toBe("CANCELLED");
  });

  it("a store that cannot be read is an error on the button, never 'cancelled'", async () => {
    const id = await landing();
    const run = await claimed(id);
    const broken = { ...env, WP_OS_DB: new Proxy(env.WP_OS_DB, { get: (d, k) => (k === "prepare" ? (sql: string) => { if (/FROM event_record/.test(sql)) throw new Error("D1 down"); return d.prepare(sql); } : Reflect.get(d, k)) }) } as Env;
    const res = await handleRequest(new Request(`https://test.local/api/work-cards/${id}`, { method: "PATCH", headers: { "x-wpos-dev-user": SCOOTER, "content-type": "application/json" }, body: JSON.stringify({ state: "CANCELLED" }) }), broken).then((r) => r.status, () => 500);
    expect(res).toBe(500);
    expect((await card(id)).state).not.toBe("CANCELLED");
    await report(run, MERGED);
    await sweep();
  });
});

describe("the record and the screens name who really approved", () => {
  it("Sequoia's yes on Scooter's job reads as hers on the card, in the answers and on the page", async () => {
    const id = await landing();
    const res = await handleRequest(new Request(`https://test.local/api/work-cards/${id}/web-property-change`, { headers: { "x-wpos-dev-user": SCOOTER } }), env);
    const seen = (await res.json()) as Record<string, any>;
    const r = seen.change ?? seen.row ?? seen;
    expect(r).toMatchObject({ plan_approved_by_name: "Scooter", land_approved_by_name: "Sequoia" });
    expect(stageWords(r, 2, 3, "Porter", false)).toMatch(/Sequoia approved it/);
    expect(stageWords(r, 0, 3, "Porter", false)).toMatch(/approved by Scooter/);
    expect(jobPhaseLine(await row(id))).toMatch(/^Sequoia approved it/);
    const run = await claimed(id);
    await report(run, MERGED);
    await tick(id);
  });
});

// ── WHO MAY APPROVE: EITHER PARTNER, NOBODY ELSE, AND ONLY WHAT HE REALLY WROTE ─────────────────

const good = (who: string) => `mx.cloudflare.net; spf=pass smtp.mailfrom=${who}; dkim=pass header.d=${who.split("@")[1]}; dmarc=pass`;
const bad = (who: string) => `mx.cloudflare.net; spf=fail smtp.mailfrom=${who}; dkim=fail header.d=${who.split("@")[1]}; dmarc=fail`;

/** A preview Scooter asked for, waiting on a word. Nobody handed it on. Returns the card and its email thread. */
async function waiting(over: { phase?: "PLAN" | "BUILD" } = {}): Promise<{ id: string; token: string }> {
  const id = `wc_either_${++n}`;
  await db()
    .prepare(`INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, created_by, kind, requested_by_email, request_json, block_who, block_needed, block_reason, block_stopped, block_trying, block_actions_json, blocked_at)
              VALUES (?1, 'Change joinwestpeek.com: the beats button', 'x', 'AI', 'aie_porter', 'BLOCKED', 'NORMAL', 'INTERNAL', 'west-peek', 'test', 'WEB_PROPERTY_CHANGE', ?2, ?3, 'SCOOTER', 'PREVIEW READY.', 'a_question_for_you', 'the preview', 'the beats button', '[{"key":"ANSWER","label":"Answer"}]', '2026-12-13T10:31:00.000Z')`)
    .bind(id, SCOOTER, JSON.stringify({ property_host: "joinwestpeek.com", ask: "the beats button", target_repo: "join-west-peek-main" })).run();
  const plan = over.phase === "PLAN";
  await db()
    .prepare(`INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase, plan_filed_at, plan_text, asks_json, plan_approved_at, plan_approved_by, pr_url, pr_number, branch, check_state, check_green_at, preview_url, preview_emailed_at, publish_ready, preview_only)
              VALUES (?1, 'join-west-peek-main', 'joinwestpeek.com', 'the beats button', ?2, '2026-12-13T10:00:00.000Z', '# Plan', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0, 1)`)
    .bind(id, plan ? "PLAN" : "BUILD", JSON.stringify(plan ? [{ question: "Gold or black?" }] : []), ...(plan ? [null, null, null, null, null, null, null, null, null] : ["2026-12-13T10:01:00.000Z", "fu_scooter_taylor", "https://github.com/seq23/join-west-peek-main/pull/21", 21, "porter/x", "GREEN", "2026-12-13T10:30:00.000Z", "https://x.pages.dev", "2026-12-13T10:31:00.000Z"])).run();
  const token = `wpt_${crypto.randomUUID().replace(/-/g, "")}`;
  await db().prepare("INSERT INTO email_thread (token, object_type, object_id, card_kind, employee, to_address, subject, firm_scope) VALUES (?1, 'work_card', ?2, 'WEB_PROPERTY_CHANGE', 'Porter', ?3, 'Porter: the beats button', 'west-peek')").bind(token, id, SCOOTER).run();
  await db().prepare("INSERT INTO work_card_notice (id, work_card_id, kind, cause, sent_to, message_id, sent, sent_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, '2026-12-13T10:31:00.000Z')").bind(`wcnt_${id}`, id, plan ? "PLAN" : "PREVIEW", plan ? "2026-12-13T10:00:00.000Z" : "2026-12-13T10:30:00.000Z", SCOOTER, token).run();
  return { id, token };
}
const reply = (who: string, token: string, written: string, auth = good(who), quoted = "> Preview ready.") =>
  steerFromReply(env, {
    fromHeader: `"Scooter Taylor" <${who}>`, authenticationResults: auth, subject: "Re: Porter: the beats button",
    raw: [`From: ${who}`, "To: os@joinwestpeek.com", "Subject: Re: Porter: the beats button", "", written, "", "On Sun, 13 Dec 2026 at 10:31, Porter <porter@joinwestpeek.com> wrote:", quoted].join("\n"),
    inReplyTo: threadReference(token), references: null, emlKey: null, messageId: `e_${crypto.randomUUID()}@test`,
  });
const press = async (who: string, id: string, text: string) => {
  const res = await handleRequest(new Request(`https://test.local/api/work-cards/${id}/unblock`, { method: "POST", headers: { "x-wpos-dev-user": who, "content-type": "application/json" }, body: JSON.stringify({ action: "ANSWER", text }) }), env);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const closeRuns = (id: string) => db().prepare("UPDATE subscription_seat_run SET status = 'ABANDONED', resolution = 'test over' WHERE work_card_id = ?1 AND status IN ('QUEUED', 'CLAIMED')").bind(id).run();

describe("who may approve", () => {
  it("Sequoia approves Scooter's preview with no hand-off on the card: recorded as hers, landed", async () => {
    const { id, token } = await waiting();
    expect((await card(id)).secondary_partner_email).toBeNull();
    expect((await reply(SEQUOIA, token, "approved")).answered).toBe(true);
    await tick(id);
    expect(await row(id)).toMatchObject({ phase: "LAND", land_approved_by: "fu_sequoia_taylor" });
    await closeRuns(id);
  });

  it.each([
    ["a stranger", "bob@example.com", good("bob@example.com")],
    ["a lookalike address", "scooter@westpeek.ventures.example.com", good("scooter@westpeek.ventures.example.com")],
    ["a one-letter-off domain", "scooter@westpeeek.ventures", good("scooter@westpeeek.ventures")],
    ["an AI employee", "porter@joinwestpeek.com", good("porter@joinwestpeek.com")],
    ["Scooter's address with failed mail checks", SCOOTER, bad(SCOOTER)],
    ["Scooter's address with no mail checks at all", SCOOTER, ""],
  ])("%s is refused at the plan, the preview and the force, even under his display name", async (_who, from, auth) => {
    for (const phase of ["PLAN", "BUILD"] as const) {
      for (const words of ["approved", "approved to production", "publish"]) {
        const { id, token } = await waiting({ phase });
        expect((await reply(from, token, words, auth)).answered).toBeFalsy();
        expect((await card(id)).state).toBe("BLOCKED");
        await tick(id);
        expect(await row(id)).toMatchObject({ plan_approved_by: phase === "PLAN" ? null : "fu_scooter_taylor", land_approved_at: null, forced_by: null, publish_approved_at: null });
        expect(await landRuns(id)).toHaveLength(0);
        await closeRuns(id);
      }
    }
  });

  it("an answer on the card from anybody but the two partners approves nothing, whatever it says", async () => {
    for (const who of ["fu_subscription_claimer", "aie_porter", "work_sweep", "Scooter", "tail:fu_scooter_taylor"]) {
      for (const phase of ["PLAN", "BUILD"] as const) {
        const { id } = await waiting({ phase });
        await db().prepare("UPDATE work_card SET state = 'OPEN', block_answer = 'approved', block_answered_by = ?2, block_answered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1").bind(id, who).run();
        await tick(id);
        expect(await row(id), `${who} at ${phase}`).toMatchObject({ land_approved_at: null, forced_by: null, plan_approved_by: phase === "PLAN" ? null : "fu_scooter_taylor" });
        expect(await landRuns(id)).toHaveLength(0);
        await closeRuns(id);
      }
    }
  });

  it("a quoted 'approved' from the other partner's earlier mail is not this writer's yes", async () => {
    const { id, token } = await waiting();
    await reply(SCOOTER, token, "changes: make the button gold", good(SCOOTER), "> On Sun, Sequoia Taylor <sequoia@westpeek.ventures> wrote:\n> > approved");
    expect((await card(id)).block_answer).not.toMatch(/approved/);
    await tick(id);
    expect(await row(id)).toMatchObject({ phase: "BUILD", land_approved_at: null, refresh_intent: "CHANGES" });
    await closeRuns(id);
  });

  it("both approve within seconds, by email and by the button: it lands once, and the second one's words are kept", async () => {
    const { id, token } = await waiting();
    expect((await reply(SCOOTER, token, "approved")).answered).toBe(true);
    const second = await press(SEQUOIA, id, "approved");
    expect(second.status).toBe(409);
    expect(second.body.said).toMatch(/Your words are kept as a note/);
    expect((await card(id)).block_answered_by).toBe("fu_scooter_taylor");
    await tick(id);
    await tick(id);
    expect(await landRuns(id)).toHaveLength(1);
    expect((await row(id)).land_approved_by).toBe("fu_scooter_taylor");
    const kept = await db().prepare("SELECT body FROM work_card_note WHERE work_card_id = ?1 AND author_id = 'fu_sequoia_taylor'").bind(id).first<{ body: string }>();
    expect(kept?.body).toBe("approved");
    await closeRuns(id);
  });

  it("one approves and the other asks for a change a second later: the change wins, nothing lands", async () => {
    const { id, token } = await waiting();
    expect((await reply(SCOOTER, token, "approved")).answered).toBe(true);
    expect((await press(SEQUOIA, id, "changes: make the button gold")).status).toBe(409);
    await tick(id);
    expect(await row(id)).toMatchObject({ phase: "BUILD", land_approved_at: null, refresh_intent: "CHANGES", rebuilt_for: expect.stringContaining("gold") });
    expect(await landRuns(id)).toHaveLength(0);
    await closeRuns(id);
  });

  it("the same instant: exactly one answer is taken", async () => {
    const { id } = await waiting();
    const out = await Promise.all([press(SCOOTER, id, "approved"), press(SEQUOIA, id, "approved")]);
    expect(out.map((o) => o.status).sort()).toEqual([200, 409]);
    await tick(id);
    expect(await landRuns(id)).toHaveLength(1);
    await closeRuns(id);
  });

  it("an approval of an old plan or an old preview lands nothing", async () => {
    const old = await waiting();
    await db().prepare("UPDATE work_card SET state = 'OPEN', block_answer = 'approved', block_answered_by = 'fu_sequoia_taylor', block_answered_at = '2026-12-13T10:20:00.000Z' WHERE id = ?1").bind(old.id).run();
    await tick(old.id);
    expect(await row(old.id)).toMatchObject({ phase: "BUILD", land_approved_at: null });
    const plan = await waiting({ phase: "PLAN" });
    await db().prepare("UPDATE work_card SET state = 'OPEN', block_answer = 'approved', block_answered_by = 'fu_sequoia_taylor', block_answered_at = '2026-12-13T09:00:00.000Z' WHERE id = ?1").bind(plan.id).run();
    await tick(plan.id);
    expect((await row(plan.id)).plan_approved_at).toBeNull();
    expect([...(await landRuns(old.id)), ...(await landRuns(plan.id))]).toHaveLength(0);
  });

  it("'approved', then a change, then a rebuild that failed: the old preview never lands on the old yes", async () => {
    const { id } = await waiting();
    await db().prepare("UPDATE work_card SET state = 'OPEN', block_answer = 'approved', block_answered_by = 'fu_sequoia_taylor', block_answered_at = '2026-12-13T10:40:00.000Z' WHERE id = ?1").bind(id).run();
    await db().prepare("UPDATE web_property_change SET refresh_intent = NULL, refresh_requested_at = '2026-12-13T10:45:00.000Z', rebuilt_for = 'make it gold' WHERE work_card_id = ?1").bind(id).run();
    await tick(id);
    expect((await row(id)).land_approved_at).toBeNull();
    expect(await landRuns(id)).toHaveLength(0);
    await closeRuns(id);
  });

  it("one partner's mail never decides the other's reply", async () => {
    const { id } = await waiting();
    const at = (s: number) => new Date(Date.now() + s * 1000).toISOString();
    for (const [who, kind, when] of [[SCOOTER, "change", at(-20)], [SEQUOIA, "approve", at(-10)]] as const) {
      const inm = `inm_${crypto.randomUUID()}`;
      await db().prepare("INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, subject, received_at, bytes, mail_authority_json, work_card_id, firm_scope) VALUES (?1, ?1, ?1, ?2, 'os@joinwestpeek.com', 'Re: Porter', ?3, 10, ?4, ?5, 'west-peek')").bind(inm, who, when, JSON.stringify({ partner: who }), id).run();
      await db().prepare("INSERT INTO partner_understood (inbound_message_id, work_card_id, partner_email, state, brief_json, reader) VALUES (?1, ?2, ?3, 'SENT', ?4, 'CLAUDE')").bind(inm, id, who, JSON.stringify({ decision: { kind, property: null, handOffTo: null, planApproved: null, holds: [] }, holds: [], questions: [], unclear: [], files: [] })).run();
    }
    expect((await firstReadOf(env, id, { from: SCOOTER })).state).toBe("READ");
    expect(await firstReadOf(env, id, { from: SCOOTER })).toMatchObject({ decision: { kind: "change" } });
    expect(await firstReadOf(env, id, { from: SEQUOIA })).toMatchObject({ decision: { kind: "approve" } });
  });

  it("the approval state cannot be read: nothing lands, and the Mac gets no yes", async () => {
    const id = await landing();
    const run = await claimed(id);
    const real = env.WP_OS_DB;
    const broken = { ...env, WP_OS_DB: new Proxy(real, { get: (o, k) => (k === "prepare" ? (sql: string) => { if (/event_record/.test(sql) && /^\s*SELECT/.test(sql)) throw new Error("D1 down"); return o.prepare(sql); } : Reflect.get(o, k)) }) } as Env;
    await expect(mayMergeNow(broken, run)).rejects.toThrow(/D1 down/);
    await report(run, MERGED);
    await tick(id);
  });

  it("0329 applies over rows already approved, and again as a no-op", async () => {
    const id = await landing();
    const before = await row(id);
    const sql = readFileSync(new URL("../migrations/0329_either_partner_approves.sql", import.meta.url), "utf8").replace(/^--.*$/gm, "");
    const statements = sql.split(/;\s*\n(?=\s*(?:DROP|CREATE|INSERT)\b)/).map((x) => x.trim()).filter(Boolean);
    expect(statements.length).toBeGreaterThanOrEqual(10);
    for (const round of [1, 2]) for (const x of statements) await db().prepare(x).run().catch((err) => Promise.reject(new Error(`round ${round}: ${x.slice(0, 80)}: ${err}`)));
    expect(await row(id)).toEqual(before);
    const triggers = (await db().prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'web_property_change'").all<{ name: string }>()).results!.map((x) => x.name);
    expect(triggers.filter((x) => /is_a_partner$/.test(x))).toHaveLength(3);
    expect(triggers.filter((x) => /is_the_primary$|is_the_requester$/.test(x))).toHaveLength(0);
    expect(((await db().prepare("SELECT COUNT(*) AS n FROM schema_version WHERE migration = '0329_either_partner_approves'").first<{ n: number }>())!).n).toBe(1);
    await closeRuns(id);
  });
});
