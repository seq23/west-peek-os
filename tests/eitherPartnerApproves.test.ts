import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { claimRun, progressRun, reportRun, withdrawUntouchedRun } from "../src/worker/ai/subscriptionSeats";
import { jobPhaseLine, mayMergeNow, parkPhase, readWebPropertyChange, runWebPropertyChangeCard, type WebPropertyChangeCard } from "../src/worker/services/webPropertyChange";
import { stageWords } from "../src/client/pages/WebPropertyChangePanel";
import type { SweepCard } from "../src/worker/services/workSweep";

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
      expect(who).not.toMatch(NOT_LIVE);
    }
    expect(String((await card(id)).description)).toMatch(/Scooter said stop too late/);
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

  it("merged, but the landing failed after it: said as live or about to be, once, and the landing is finished", async () => {
    const id = await landing();
    const run = await claimed(id);
    await note(id, "fu_scooter_taylor", "stop");
    await tick(id);
    const from = sent.length;
    await report(run, { status: "failed", reason: "~/bin/land stopped: #21 IS MERGED, main is red", merged: "YES", merge_sha: "abc1234def" });
    await tick(id);
    expect(told(from).scooter).toMatch(/is live or about to be/);
    // He says it again after being told it is live: nothing new to say, and the landing is not stopped half done.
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

  it("several repos, one already merged: both hear which is live and which is not", async () => {
    const id = await landing({ parts: ["join-west-peek-main", "westpeek-live"] });
    const run = await claimed(id);
    await note(id, "fu_sequoia_taylor", "stop");
    await tick(id);
    const from = sent.length;
    await report(run, { status: "failed", reason: "NAMED STOP [YES_TAKEN_BACK]", parts: [{ repo: "join-west-peek-main", merge_sha: "aaa1111bbb" }] });
    expect(await tick(id)).toMatchObject({ blocked: true });
    for (const who of [told(from).sequoia, told(from).scooter]) {
      expect(who).toMatch(/Already live: join-west-peek-main\. Not live: westpeek-live/);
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
