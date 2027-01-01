import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { runPartnerSessionCard } from "../src/worker/services/partnerSession";
import { PARTNER_SESSION_KIND } from "../src/shared/work/localJobs";
import { handStuckToChief, ringChiefs, sendHeldStuckAlarms, stuckChiefFor, sweepIdentity, sweepOnce, sweepTick } from "../src/worker/services/workSweep";
import { PARTNERS } from "../src/shared/registry/partners";
import { DEVELOPER_ALARM_TO, STUCK_SUBJECT_PREFIX, WAITS_ON_REVIEW, fixedRefusal, stuckAlarmEmail } from "../src/shared/work/stuckAlarm";
import { stopTail } from "../scripts/duties/web-property-change.mjs";

/**
 * Owner, 14 Dec 2026: "if something is stuck we should get an email (well me the developer should get an emaiL)" …
 * "it should have a subj line that its glaring and obvious and there should be red" … "fix the root".
 * Root read, 14 Nov-14 Dec: cards ran 14 and 11 tries on refusals that said the same thing every time.
 */

/** What a LAND that only a reviewer can clear reports (scripts/duties/web-property-change.mjs, `landLinesFirst`). */
const NEEDS_REVIEWER = "LAND failed: NAMED STOP [LAND_NEEDS_REVIEWER] PR #7 is in a review class and waits on a fresh reviewer's PASS (REVIEW_PASS_MISSING), which the builder never signs";

/** What a LAND reports when `~/bin/land` stops on a conflict: the last lines it printed, joined (`landOne`, `landWithTheYes`). */
const landStop = (happened: string, before = "") =>
  `LAND failed: ~/bin/land stopped:   expected:      PR #7 to merge cleanly |   what happened: ${happened} |   where to look: gh pr checks 7; gh pr view 7${before && ` |   tried before:  27 Dec 09:00 CT, it stopped with: ${before}`}`;
const CONFLICTING = "PR #7 is CONFLICTING/DIRTY \u2014 resolve conflicts BY HAND, never with a union script";

describe("fixed refusals are named", () => {
  it("names a landing refused because the pull request conflicts with main (28 Dec 2026)", () => {
    const name = "the pull request conflicts with main";
    expect(fixedRefusal("land stopped: what happened: PR #7 is CONFLICTING/DIRTY, resolve conflicts BY HAND")).toBe(name);
    expect(fixedRefusal(landStop(CONFLICTING))).toBe(name);
    expect(fixedRefusal(landStop("PR #7 conflicts with main, so GitHub runs no CI on it. Merge origin/main into the branch, resolve, push, then land 7 again."))).toBe(name);
    expect(fixedRefusal(NEEDS_REVIEWER), "a review wait keeps its own name").toBe(WAITS_ON_REVIEW);
  });

  it("keeps the conflict in what the card is told, whatever git and gh wrote to stderr after it (28 Dec 2026)", () => {
    const stdout = `\nSTOPPED: ${CONFLICTING}\n  expected:      PR #7 to merge cleanly\n  what happened: ${CONFLICTING}\n  where to look: gh pr checks 7; gh pr view 7\n`;
    const stderr = "From github.com:seq23/site\n * branch main -> FETCH_HEAD\nwarning: one\nwarning: two\n";
    expect(fixedRefusal(`LAND failed: ${stopTail(stdout, stderr)}`)).toBe("the pull request conflicts with main");
    expect(stopTail("building\n", "a\nfatal: could not read from remote\n"), "with no named stop, stderr still says why").toBe("building | a | fatal: could not read from remote");
  });

  it.each([
    ["GitHub still working out whether it merges", landStop("PR #7 is UNKNOWN/UNKNOWN \u2014 resolve conflicts BY HAND, never with a union script")],
    ["a conflict already fixed, quoted from an earlier stop", landStop("GitHub did not answer in time, so nothing was checked", CONFLICTING)],
    ["a conflict a build reports, which the builder can merge", "BUILD failed: https://github.com/example/site/pull/7 conflicts with main, so GitHub runs no checks on it"],
  ])("keeps its retries: %s", (_what, detail) => {
    expect(fixedRefusal(detail)).toBeNull();
  });

  it("names the refusals that never change on a retry, and nothing else", () => {
    expect(fixedRefusal("WRONG_TARGET_REPO: the card names seq23/x")).not.toBeNull();
    expect(fixedRefusal("PLAN: repo foo is not checked out and the registry names no GitHub repo")).not.toBeNull();
    expect(fixedRefusal("NAMED STOP [PRE_LAND_CHECK] preview not reachable")).not.toBeNull();
    expect(fixedRefusal(NEEDS_REVIEWER)).toBe(WAITS_ON_REVIEW);
    expect(fixedRefusal("LAND failed: NAMED STOP [LAND_REVIEW_FAILED] a fresh reviewer read PR #7 and it does not pass"), "work to fix, never a hand landing").toBe("the review found something to fix");
    expect(fixedRefusal("LAND failed: NAMED STOP [LAND_REVIEW_NOT_DONE] PR #7 needs a fresh review"), "a review that never finished is tried again").toBeNull();
    expect(fixedRefusal("the model timed out")).toBeNull();
    expect(fixedRefusal("")).toBeNull();
    expect(fixedRefusal(null)).toBeNull();
  });
});

describe("the alarm email", () => {
  const mail = stuckAlarmEmail({
    employee: "Parker",
    title: "Add search to the voting page",
    attempts: 3,
    why: "Parker tried three times and could not finish this.",
    lastFailure: "LAND failed: <script>x</script>",
    refusal: "LAND_STOPPED",
    cardUrl: "https://os.joinwestpeek.com/#/work/wc_1",
  });
  it("has a glaring subject that names the card", () => {
    expect(mail.subject.startsWith(STUCK_SUBJECT_PREFIX)).toBe(true);
    expect(mail.subject).toMatch(/Add search/);
    expect(mail.subject.length).toBeLessThanOrEqual(100);
  });
  it("is red, links the card and escapes the failure text", () => {
    expect(mail.html).toMatch(/#c62828/i);
    expect(mail.html).toContain("https://os.joinwestpeek.com/#/work/wc_1");
    expect(mail.html).not.toContain("<script>x</script>");
    expect(mail.text).toContain("LAND failed");
  });
  it("a landing that waits on a review says so, never that the work could not be done (25 Dec 2026)", () => {
    const review = stuckAlarmEmail({ employee: "Porter", title: "Synthetic site change", attempts: 1, why: "Porter tried once and could not get this done.",
      lastFailure: NEEDS_REVIEWER, refusal: fixedRefusal(NEEDS_REVIEWER), cardUrl: "https://os.joinwestpeek.com/#/work/wc_2" });
    for (const body of [review.text, review.html]) {
      expect(body).toMatch(/is finished and its pull request waits on a review/);
      expect(body).not.toMatch(/cannot finish|could not get this done/);
    }
  });
  it("goes to her two developer addresses (her ruling: these may be in the repo)", () => {
    expect([...DEVELOPER_ALARM_TO].sort()).toEqual(["seq.taylor@gmail.com", "sequoia@westpeek.ventures"]);
  });
});

describe("the sweep on a fixed refusal", () => {
  let t: TestDb;
  let env: Env;
  const NOW = new Date("2026-12-14T15:00:00.000Z");
  beforeAll(async () => {
    t = await createTestDb();
    env = makeTestEnv(t.db);
  });
  afterAll(async () => disposeTestDb(t));

  it("a LAND that waits on a reviewer blocks at attempt 1 and is never run again (25 Dec 2026)", async () => {
    const c = await createWorkCardInternal(env, sweepIdentity(), { title: "Landing waits on a review", description: "test", owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
    let runs = 0;
    const general = async (_e: Env, _c: unknown, id: string) => {
      if (id === c.id) runs++;
      return { finished: false, blocked: false, detail: NEEDS_REVIEWER, steps: [] };
    };
    const out = await sweepOnce(env, new Date(NOW.getTime() - 7200_000), { general });
    expect(out.card?.id).toBe(c.id);
    expect(out.outcome, out.summary).toBe("BLOCKED");
    await sweepOnce(env, new Date(NOW.getTime() - 3600_000), { general });
    expect(runs).toBe(1);
    const row = await env.WP_OS_DB.prepare("SELECT state, work_attempts FROM work_card WHERE id = ?1").bind(c.id).first<{ state: string; work_attempts: number }>();
    expect(row).toEqual({ state: "BLOCKED", work_attempts: 1 });
  });

  it("blocks on the first try and holds the developer alarm for the chiefs, then records it once", async () => {
    const c = await createWorkCardInternal(env, sweepIdentity(), {
      title: "Fixed refusal card",
      description: "test",
      owner_type: "AI",
      owner_id: "aie_wyatt",
      firm_scope: "west-peek",
    });
    const out = await sweepOnce(env, NOW, {
      general: async () => ({ finished: false, blocked: false, detail: "WRONG_TARGET_REPO: the card names another repo", steps: [] }),
    });
    expect(out.outcome, out.summary).toBe("BLOCKED");
    const row = await env.WP_OS_DB.prepare("SELECT state, work_attempts FROM work_card WHERE id = ?1").bind(c.id).first<{ state: string; work_attempts: number }>();
    expect(row?.state).toBe("BLOCKED");
    expect(row?.work_attempts).toBe(1);
    const events = async (like: string) =>
      (await env.WP_OS_DB.prepare("SELECT event_type FROM event_record WHERE object_id = ?1 AND event_type LIKE ?2").bind(c.id, like).all()).results.length;
    expect(await events("work_card.stuck_developer_email%"), "nothing to the developer while a chief can still clear it").toBe(0);
    expect(await events("work_card.stuck_developer_held")).toBe(1);
    // The whole OS rings the chief: the tick's scan hands every blocked card over, once.
    await ringChiefs(env, new Date(NOW.getTime() + 60_000));
    await ringChiefs(env, new Date(NOW.getTime() + 120_000));
    const handed = await env.WP_OS_DB.prepare(
      "SELECT json_extract(payload_json, '$.to') AS to_chief FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.stuck_chief_handed'",
    ).bind(c.id).all<{ to_chief: string }>();
    expect(handed.results.map((r) => r.to_chief), "the chief of staff is handed the stuck card: the internal tail").toEqual(["aie_wren"]);
    const turn = await env.WP_OS_DB.prepare(
      "SELECT c.owner_id, s.request_text FROM event_record e JOIN work_card c ON c.id = json_extract(e.payload_json, '$.chief_card') JOIN partner_session s ON s.work_card_id = c.id WHERE e.object_id = ?1 AND e.event_type = 'work_card.stuck_chief_handed'",
    ).bind(c.id).first<{ owner_id: string; request_text: string }>();
    expect(turn?.owner_id).toBe("aie_wren");
    expect(turn?.request_text, "the turn names the card so she can take it over").toContain(c.id);
    const handoffMark = await env.WP_OS_DB.prepare(
      "SELECT COUNT(*) AS n FROM event_record e JOIN event_record h ON h.object_id = json_extract(e.payload_json, '$.chief_card') AND h.event_type = 'chief.handoff' WHERE e.object_id = ?1",
    ).bind(c.id).first<{ n: number }>();
    expect(handoffMark?.n, "a full turn, never a no-power hand-off note").toBe(0);
    // Inside Wren's window she is still not told; after it, one alarm attempt (no mail here, so it records as failed).
    await sendHeldStuckAlarms(env, new Date(NOW.getTime() + 2 * 3600_000));
    expect(await events("work_card.stuck_developer_email%")).toBe(0);
    await sendHeldStuckAlarms(env, new Date(NOW.getTime() + 3 * 3600_000 + 120_000));
    await sendHeldStuckAlarms(env, new Date(NOW.getTime() + 3 * 3600_000 + 180_000));
    expect(await events("work_card.stuck_developer_email%"), "one alarm attempt, sent or failed, is on the card's record").toBe(1);
  });

  it("a block from anywhere, not only the sweep, rings the chief; a chief's own turn never rings herself", async () => {
    const { blockCard } = await import("../src/worker/services/blocks");
    const other = await createWorkCardInternal(env, sweepIdentity(), { title: "Blocked elsewhere", description: "test", owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
    await blockCard(env, { id: other.id, title: "Blocked elsewhere", firm_scope: "west-peek", owner_id: "aie_wyatt" }, { reason: "stopped_part_way", trying: "Blocked elsewhere", employee: "Wyatt", who: "SEQUOIA" }, NOW);
    const own = await env.WP_OS_DB.prepare("SELECT id, title FROM work_card WHERE owner_id = 'aie_wren' LIMIT 1").first<{ id: string; title: string }>();
    await blockCard(env, { id: own!.id, title: own!.title, firm_scope: "west-peek", owner_id: "aie_wren" }, { reason: "stopped_part_way", trying: own!.title, employee: "Wren", who: "SEQUOIA" }, NOW);
    await ringChiefs(env, new Date(NOW.getTime() + 180_000), 10);
    const rung = async (id: string) => (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.stuck_chief_handed'").bind(id).first<{ n: number }>())!.n;
    expect(await rung(other.id)).toBe(1);
    expect(await rung(own!.id)).toBe(0);
  });

  it("a failed scheduled job rings the chief once", async () => {
    const job = await env.WP_OS_DB.prepare("SELECT id FROM scheduled_job LIMIT 1").first<{ id: string }>();
    expect(job, "the seeded firm has scheduled jobs").toBeTruthy();
    await env.WP_OS_DB.prepare("INSERT INTO job_run (id, job_id, idempotency_key, trigger_kind, status, started_at, error, requested_by) VALUES ('jr_t1', ?1, 'k_t1', 'SCHEDULED', 'FAILED', ?2, 'it broke', 'system')")
      .bind(job!.id, NOW.toISOString()).run();
    await ringChiefs(env, new Date(NOW.getTime() + 240_000), 10);
    await ringChiefs(env, new Date(NOW.getTime() + 300_000), 10);
    const n = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = 'jr_t1' AND event_type = 'job_run.chief_rung' AND json_extract(payload_json, '$.ok') = 1").first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("a job that keeps failing joins its one open card; once that card is closed, a new stop opens a new one", async () => {
    const job = await env.WP_OS_DB.prepare("SELECT id FROM scheduled_job ORDER BY id DESC LIMIT 1").first<{ id: string }>();
    const fail = (id: string, at: number) => env.WP_OS_DB.prepare(
      "INSERT INTO job_run (id, job_id, idempotency_key, trigger_kind, status, started_at, error, requested_by) VALUES (?1, ?2, ?1, 'SCHEDULED', 'FAILED', ?3, ?4, 'system')",
    ).bind(id, job!.id, new Date(at).toISOString(), `it broke in ${id}`).run();
    const cardOf = (run: string) => env.WP_OS_DB.prepare(
      "SELECT json_extract(payload_json, '$.chief_card') AS card FROM event_record WHERE object_id = ?1 AND event_type = 'job_run.chief_rung'",
    ).bind(run).first<string>("card");
    const t0 = NOW.getTime() + 600_000;
    await fail("jr_rep1", t0);
    await ringChiefs(env, new Date(t0 + 60_000), 10);
    await fail("jr_rep2", t0 + 120_000);
    await ringChiefs(env, new Date(t0 + 180_000), 10);
    const first = await cardOf("jr_rep1");
    expect(first).toBeTruthy();
    expect(await cardOf("jr_rep2")).toBe(first);
    const again = await env.WP_OS_DB.prepare(
      "SELECT payload_json FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.stopped_again'",
    ).bind(first).all<{ payload_json: string }>();
    expect(again.results?.map((e) => e.payload_json).join("\n")).toContain("it broke in jr_rep2");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = ?1").bind(first).run();
    await fail("jr_rep3", t0 + 240_000);
    await ringChiefs(env, new Date(t0 + 300_000), 10);
    const third = await cardOf("jr_rep3");
    expect(third).toBeTruthy();
    expect(third).not.toBe(first);
  });

  it("the same block joins the open turn; a block for a new reason opens a new one", async () => {
    const c = await createWorkCardInternal(env, sweepIdentity(), { title: "Two reasons", description: "test", owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
    const card = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(c.id).first<Parameters<typeof handStuckToChief>[1]>())!;
    const hand = (why: string, at: number) => handStuckToChief(env, card, { employee: "Wyatt", why, detail: why, refusal: null }, new Date(NOW.getTime() + at));
    await hand("the preview never answered after 3 tries", 400_000);
    await hand("the preview never answered after 4 tries", 500_000);
    await hand("the merge was refused by the branch rules", 600_000);
    const { results } = await env.WP_OS_DB.prepare(
      "SELECT json_extract(payload_json, '$.chief_card') AS turn FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.stuck_chief_handed' ORDER BY json_extract(payload_json, '$.at')",
    ).bind(c.id).all<{ turn: string }>();
    const [first, again, other] = results.map((r) => r.turn);
    expect(first).toBeTruthy();
    expect(again, "a try count is not a new reason").toBe(first);
    expect(other, "a new reason is never swallowed by the old open turn").not.toBe(first);
  });

  it("tells Walker a pull request waiting for the developer's hand review is hers, never a question for Scooter", async () => {
    const c = await createWorkCardInternal(env, sweepIdentity(), { title: "Waits on a hand review", description: "test", owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
    const card = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(c.id).first<Parameters<typeof handStuckToChief>[1]>())!;
    const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!.email;
    await handStuckToChief(env, { ...card, requested_by_email: scooter }, { employee: "Wyatt", why: "stopped at the land step", detail: "stopped", refusal: WAITS_ON_REVIEW }, new Date(NOW.getTime() + 700_000));
    const turn = await env.WP_OS_DB.prepare(
      "SELECT s.request_text AS words FROM event_record e JOIN partner_session s ON s.work_card_id = json_extract(e.payload_json, '$.chief_card') WHERE e.object_id = ?1 AND e.event_type = 'work_card.stuck_chief_handed'",
    ).bind(c.id).first<{ words: string }>();
    expect(turn?.words).toContain("hand review is Sequoia's to read: tell her, never ask Scooter");
  });

  it("Scooter's own work goes to Walker, his chief of staff; the rest to Wren", () => {
    const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!.email;
    expect(stuckChiefFor({ kind: null, requested_by_email: scooter })).toBe("aie_walker");
    expect(stuckChiefFor({ kind: "WEB_PROPERTY_CHANGE", requested_by_email: null })).toBe("aie_wren");
  });
});

/** Owner, 25 Dec 2026: "Walker first": anything stuck that is Scooter's goes to Walker, and a model reads whose it is. */
describe("Walker first: a model read says whose stopped work it is", () => {
  let t: TestDb;
  const NOW = new Date("2026-12-14T15:00:00.000Z");
  beforeAll(async () => {
    t = await createTestDb();
    // Production's lever is FREE_ONLY, where no paid step runs; this is the paid read.
    await t.db.prepare(
      `INSERT INTO budget_policy (id, firm_scope, cost_mode, privacy_mode, daily_cap_usd, per_run_cap_usd, honours_pins, prefers_frontier, spend_lever, defer_non_critical, set_by)
       VALUES ('bp_stuck', 'west-peek', 'NORMAL', 'FRONTIER', 500, 500, 1, 0, 'MODERATE', 0, 'fu_sequoia_taylor')`,
    ).run();
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await disposeTestDb(t);
  });

  /** Claude answers `said`; every body it was sent is kept. */
  const claude = (said: string) => {
    vi.unstubAllGlobals();
    const bodies: string[] = [];
    const prev = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url instanceof Request ? url.url : url).includes("api.anthropic.com")) return prev(url, init);
      bodies.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ model: "claude-sonnet-5", content: [{ type: "text", text: said }], usage: { input_tokens: 10, output_tokens: 10 }, stop_reason: "end_turn" }), { status: 200 });
    });
    return { bodies, env: makeTestEnv(t.db, { WP_ANTHROPIC_API_KEY: "ant-key" } as Partial<Env>) };
  };
  const card = async (env: Env, title: string, description: string) => {
    const c = await createWorkCardInternal(env, sweepIdentity(), { title, description, owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
    return (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(c.id).first<Parameters<typeof handStuckToChief>[1]>())!;
  };
  const hand = (env: Env, c: Parameters<typeof handStuckToChief>[1], at = 0) =>
    handStuckToChief(env, c, { employee: "Wyatt", why: "the preview never answered", detail: "the preview never answered", refusal: null }, new Date(NOW.getTime() + at));
  const handedTo = async (id: string) => (await t.db.prepare(
    "SELECT json_extract(payload_json, '$.to') AS chief FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.stuck_chief_handed' AND json_extract(payload_json, '$.ok') = 1 ORDER BY json_extract(payload_json, '$.at')",
  ).bind(id).all<{ chief: string }>()).results.map((r) => r.chief);

  it("a card nothing structural places goes to Walker when the model says it is Scooter's, read from its description", async () => {
    const m = claude("SCOOTER");
    const c = await card(m.env, "Holiday page copy", "the agency's seasonal landing copy, asked in the hallway");
    await hand(m.env, c);
    expect(await handedTo(c.id)).toEqual(["aie_walker"]);
    expect(m.bodies.length).toBe(1);
    expect(m.bodies[0], "the model reads what the card is about").toContain("seasonal landing copy");
  });

  it("the model's answer beats a business name in the text", async () => {
    const m = claude("OTHER");
    const c = await card(m.env, "Fund deck typo", "Top Barz is mentioned once in a footnote");
    await hand(m.env, c);
    expect(await handedTo(c.id)).toEqual(["aie_wren"]);
  });

  it("with no model to ask, the business named in the text decides", async () => {
    vi.unstubAllGlobals();
    const env = makeTestEnv(t.db);
    const his = await card(env, "Top Barz menu page", "the menu page is stale");
    const other = await card(env, "Data room link", "the link is stale");
    await hand(env, his);
    await hand(env, other);
    expect(await handedTo(his.id)).toEqual(["aie_walker"]);
    expect(await handedTo(other.id)).toEqual(["aie_wren"]);
  });

  it("the same block is read once and stays with the chief it was given", async () => {
    const first = claude("SCOOTER");
    const c = await card(first.env, "Booking form", "the form drops the date");
    await hand(first.env, c, 0);
    const again = claude("OTHER");
    await hand(again.env, c, 60_000);
    expect(again.bodies.length).toBe(0);
    expect(await handedTo(c.id)).toEqual(["aie_walker", "aie_walker"]);
  });

  it("a failed job about Scooter's work is filed to Walker", async () => {
    const m = claude("SCOOTER");
    const job = await t.db.prepare("SELECT id FROM scheduled_job LIMIT 1").first<{ id: string }>();
    await t.db.prepare("INSERT INTO job_run (id, job_id, idempotency_key, trigger_kind, status, started_at, error, requested_by) VALUES ('jr_w1', ?1, 'k_w1', 'SCHEDULED', 'FAILED', ?2, 'the agency calendar sync failed', 'system')")
      .bind(job!.id, NOW.toISOString()).run();
    await ringChiefs(m.env, new Date(NOW.getTime() + 60_000), 10);
    const rung = await t.db.prepare(
      "SELECT json_extract(e.payload_json, '$.to') AS chief, c.owner_id FROM event_record e JOIN work_card c ON c.id = json_extract(e.payload_json, '$.chief_card') WHERE e.object_id = 'jr_w1' AND e.event_type = 'job_run.chief_rung'",
    ).first<{ chief: string; owner_id: string }>();
    expect(rung).toEqual({ chief: "aie_walker", owner_id: "aie_walker" });
    expect(m.bodies[0]).toContain("agency calendar sync");
    const turn = await t.db.prepare(
      "SELECT s.request_text AS words FROM event_record e JOIN partner_session s ON s.work_card_id = json_extract(e.payload_json, '$.chief_card') WHERE e.object_id = 'jr_w1' AND e.event_type = 'job_run.chief_rung'",
    ).first<{ words: string }>();
    expect(turn?.words).toContain("hand review is Sequoia's to read: tell her, never ask Scooter");
    // His reminders are off, so the brief never asks for a note the switch refuses.
    expect(turn?.words).toContain("Scooter has reminders switched off");
    expect(turn?.words).not.toContain("Email Scooter only");
  });
});

/** Owner, 25 Dec 2026: the developer is emailed only for a block the chiefs had their time on and did not clear. */
describe("the developer alarm waits for the chiefs", () => {
  let t: TestDb;
  let env: Env;
  let sent: Array<{ to: string[]; subject: string; text: string }>;
  const NOW = new Date("2026-12-14T15:00:00.000Z");
  const HOUR = 3600_000;
  const at = (ms: number) => new Date(NOW.getTime() + ms);
  const REFUSED = "WRONG_TARGET_REPO: the card names another repo";
  const general = (detail: string) => async () => ({ finished: false, blocked: false, detail, steps: [] });
  const waiting = async () => ({ finished: false, blocked: false, progressed: true, held: true, detail: "waiting" });
  const alarms = () => sent.filter((m) => m.subject.startsWith(STUCK_SUBJECT_PREFIX));

  beforeEach(async () => {
    t = await createTestDb();
    env = makeTestEnv(t.db, {
      WP_OS_AI_EMAIL_PARTNERS: "enabled",
      WP_OS_EMAIL_SEND: "enabled",
      RESEND_API_KEY: "re_test_not_a_real_key",
      WP_OS_EMAIL_FROM: "os@westpeek.ventures",
    } as Partial<Env>);
    sent = [];
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes("api.resend.com")) {
        sent.push(JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string });
        return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_porter', 'aie_walker', 'aie_wren')").run();
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await disposeTestDb(t);
  });

  async function blocked(title: string, detail = REFUSED) {
    const c = await createWorkCardInternal(env, sweepIdentity(), { title, description: "test", owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
    const out = await sweepOnce(env, NOW, { general: general(detail) });
    expect(out.card?.id).toBe(c.id);
    expect(out.outcome, out.summary).toBe("BLOCKED");
    return c;
  }

  it("a LAND that conflicts with main blocks at attempt 1, is never run again, and rings the chief (28 Dec 2026)", async () => {
    const c = await blocked("Landing conflicts with main", landStop(CONFLICTING));
    let again = 0;
    await sweepOnce(env, at(HOUR), { general: async (_e: Env, _c: unknown, id: string) => {
      if (id === c.id) again++;
      return { finished: false, blocked: false, detail: landStop(CONFLICTING), steps: [] };
    } });
    expect(again).toBe(0);
    const row = await env.WP_OS_DB.prepare("SELECT state, work_attempts FROM work_card WHERE id = ?1").bind(c.id).first<{ state: string; work_attempts: number }>();
    expect(row).toEqual({ state: "BLOCKED", work_attempts: 1 });
    await ringChiefs(env, at(HOUR + 60_000));
    const rung = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.stuck_chief_handed'").bind(c.id).first<{ n: number }>();
    expect(rung?.n).toBe(1);
    expect(alarms(), "the chiefs have their time before the developer is emailed").toEqual([]);
  });

  it("the tick rings Wren, waits her three hours, then emails once and names what was tried", async () => {
    await blocked("Refused card");
    expect(alarms(), "blocking alone does not wake her").toHaveLength(0);
    const tick = (ms: number) => sweepTick(env, at(ms), { general: general(REFUSED), partnerSession: waiting });
    await tick(60_000);
    await tick(2 * HOUR);
    expect(alarms()).toHaveLength(0);
    await tick(3 * HOUR + 120_000);
    await tick(3 * HOUR + 600_000);
    expect(alarms()).toHaveLength(1);
    expect(alarms()[0]!.text).toContain("What was tried first:");
    expect(alarms()[0]!.text).toContain("Wren was handed it");
  });

  it("nine hours is the most a block waits, even when no chief was ever rung", async () => {
    await blocked("Never rung");
    await sendHeldStuckAlarms(env, at(9 * HOUR - 60_000));
    expect(alarms()).toHaveLength(0);
    await sendHeldStuckAlarms(env, at(9 * HOUR));
    expect(alarms()).toHaveLength(1);
    expect(alarms()[0]!.text).toContain("Neither Walker nor Wren was rung about it.");
  });

  it("releasing a card into the same refusal does not restart the nine hours", async () => {
    const c = await blocked("Released and refused again");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'OPEN', blocked_at = NULL, work_attempts = 0 WHERE id = ?1").bind(c.id).run();
    const again = await sweepOnce(env, at(5 * HOUR), { general: general(REFUSED) });
    expect(again.card?.id).toBe(c.id);
    expect(again.outcome, again.summary).toBe("BLOCKED");
    await sendHeldStuckAlarms(env, at(8 * HOUR));
    expect(alarms()).toHaveLength(0);
    await sendHeldStuckAlarms(env, at(9 * HOUR));
    expect(alarms()).toHaveLength(1);
  });

  it("a landing only a person can clear is not held: she is told at once, with the pull request", async () => {
    const c = await createWorkCardInternal(env, sweepIdentity(), { title: "Waits on a hand land", description: "test", owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
    await env.WP_OS_DB.prepare(
      `INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase, pr_url)
       VALUES (?1, 'join-west-peek-main', 'joinwestpeek.com', 'replace the copy', 'LAND', 'https://github.com/seq23/join-west-peek-main/pull/83')`,
    ).bind(c.id).run();
    await sweepOnce(env, NOW, { general: general(NEEDS_REVIEWER) });
    expect(alarms()).toHaveLength(1);
    expect(alarms()[0]!.text).toContain("land the pull request by hand");
    expect(alarms()[0]!.text).toContain("The pull request: https://github.com/seq23/join-west-peek-main/pull/83");
  });

  it("the developer alert reaches Wren as a full turn, even when no chief is rung first", async () => {
    const c = await createWorkCardInternal(env, sweepIdentity(), { title: "Hand land only", description: "test", owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
    await sweepOnce(env, NOW, { general: general(NEEDS_REVIEWER) });
    expect(alarms()).toHaveLength(1);
    const turns = await env.WP_OS_DB.prepare(
      `SELECT t.owner_id, t.kind, s.request_text FROM event_record e JOIN work_card t ON t.id = json_extract(e.payload_json, '$.chief_card')
         JOIN partner_session s ON s.work_card_id = t.id WHERE e.object_id = ?1 AND e.event_type = 'work_card.stuck_chief_handed'`,
    ).bind(c.id).all<{ owner_id: string; kind: string; request_text: string }>();
    expect(turns.results.map((r) => [r.owner_id, r.kind])).toEqual([["aie_wren", PARTNER_SESSION_KIND]]);
    expect(turns.results[0]!.request_text).toContain("STUCK alert");
  });

  /* Wren the backstop: a block Walker did not clear, and quiet cards of Scooter's. */
  const handed = async (cardId: string) =>
    (await env.WP_OS_DB.prepare(
      `SELECT json_extract(payload_json, '$.to') AS chief, json_extract(payload_json, '$.chief_card') AS turn
         FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.stuck_chief_handed' ORDER BY json_extract(payload_json, '$.at')`,
    ).bind(cardId).all<{ chief: string; turn: string | null }>()).results;
  const chiefs = async (cardId: string) => (await handed(cardId)).map((h) => h.chief);
  const words = async (turn: string) =>
    (await env.WP_OS_DB.prepare("SELECT request_text FROM partner_session WHERE work_card_id = ?1").bind(turn).first<string>("request_text"))!;
  const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!.email;

  it("Walker has three hours, then Wren is rung once as the backstop, then the developer hears both names", async () => {
    const c = await blocked("Top Barz menu page");
    const tick = (ms: number) => sweepTick(env, at(ms), { general: general(REFUSED), partnerSession: waiting });
    await tick(60_000);
    await tick(2 * HOUR);
    expect(await chiefs(c.id)).toEqual(["aie_walker"]);
    await tick(3 * HOUR + 120_000);
    expect(await chiefs(c.id)).toEqual(["aie_walker", "aie_wren"]);
    const turn = await words((await handed(c.id))[1]!.turn!);
    expect(turn).toContain("Walker was handed it");
    expect(turn).toContain("The card is still blocked, so it is yours too: you are the backstop.");
    expect(turn).toContain("Do not email Scooter about it");
    await tick(3 * HOUR + 600_000);
    expect(await chiefs(c.id)).toEqual(["aie_walker", "aie_wren"]);
    expect(alarms()).toHaveLength(0);
    await tick(6 * HOUR + 300_000);
    await tick(6 * HOUR + 600_000);
    expect(alarms()).toHaveLength(1);
    expect(alarms()[0]!.text).toContain("Walker was handed it");
    expect(alarms()[0]!.text).toContain("Wren was handed it");
  });

  it("when Walker cannot be rung, Wren gets the block at once", async () => {
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'PAUSED' WHERE id = 'aie_walker'").run();
    const c = await blocked("Top Barz menu page");
    await ringChiefs(env, at(60_000), 10);
    expect(await chiefs(c.id)).toEqual(["aie_walker", "aie_wren"]);
    expect(await words((await handed(c.id))[1]!.turn!)).toContain("Walker could not be rung");
  });

  it("a block that only waits on a partner's answer is not passed to Wren", async () => {
    const c = await blocked("Top Barz menu page");
    const card = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(c.id).first<Parameters<typeof handStuckToChief>[1]>())!;
    await handStuckToChief(env, { ...card, requested_by_email: scooter }, { employee: "Wyatt", why: "preview sent", detail: "", refusal: null, partnerWait: "Scooter" }, at(30_000));
    await ringChiefs(env, at(4 * HOUR), 10);
    expect(await chiefs(c.id)).toEqual(["aie_walker"]);
  });

  async function scootersOpenCard(title: string) {
    const c = await createWorkCardInternal(env, sweepIdentity(), { title, description: "test", owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
    await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = ?2 WHERE id = ?1").bind(c.id, scooter).run();
    return c;
  }

  it("an open card of Scooter's with nothing moving for a day is tailed by Walker once a day, then by Wren", async () => {
    const c = await scootersOpenCard("Agency calendar page");
    const later = (ms: number) => new Date(Date.now() + 25 * HOUR + ms);
    await ringChiefs(env, later(0), 10);
    expect(await chiefs(c.id)).toEqual(["aie_walker"]);
    const turn = await words((await handed(c.id))[0]!.turn!);
    expect(turn).toContain("QUIET CARD");
    expect(turn).toContain("is open and nothing has moved on it since");
    expect(turn).not.toContain("is blocked");
    await ringChiefs(env, later(HOUR), 10);
    expect(await chiefs(c.id)).toEqual(["aie_walker"]);
    await ringChiefs(env, later(3 * HOUR + 60_000), 10);
    expect(await chiefs(c.id)).toEqual(["aie_walker", "aie_wren"]);
    expect(await words((await handed(c.id))[1]!.turn!)).toContain("The card is still not moving");
    await sendHeldStuckAlarms(env, later(12 * HOUR));
    expect(alarms(), "a quiet card is not a block: the developer is not emailed").toHaveLength(0);
  });

  it("a held, waiting, leased, running or freshly touched card is not quiet", async () => {
    const later = new Date(Date.now() + 25 * HOUR);
    const soon = new Date(later.getTime() + HOUR).toISOString();
    const set = async (title: string, column: "held_at" | "waiting_until" | "lease_until" | "updated_at", value: string) => {
      const c = await scootersOpenCard(title);
      const reason = column === "held_at" ? ", held_reason = 'parked by the partner'" : "";
      await env.WP_OS_DB.prepare(`UPDATE work_card SET ${column} = ?2${reason} WHERE id = ?1`).bind(c.id, value).run();
      return c;
    };
    const cards = [
      await set("Held page", "held_at", soon),
      await set("Waiting page", "waiting_until", soon),
      await set("Leased page", "lease_until", soon),
      await set("Fresh page", "updated_at", new Date(later.getTime() - HOUR).toISOString()),
    ];
    const running = await scootersOpenCard("Running page");
    await env.WP_OS_DB.prepare("INSERT INTO subscription_seat_run (id, seat, purpose, prompt, work_card_id, run_kind, status) VALUES ('ssr_quiet', 'CLAUDE_CODE', 'build', 'x', ?1, 'LOCAL_JOB', 'QUEUED')")
      .bind(running.id).run();
    await ringChiefs(env, later, 10);
    for (const c of [...cards, running]) expect(await chiefs(c.id), c.title).toEqual([]);
  });

  it("holds a preview-only wait for a day without spending a run and closes on completion", async () => {
    const watched = await blocked("Sample preview");
    await env.WP_OS_DB.prepare("UPDATE work_card SET block_reason = 'a_question_for_you' WHERE id = ?1").bind(watched.id).run();
    const target = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(watched.id).first<Parameters<typeof handStuckToChief>[1]>())!;
    await handStuckToChief(env, { ...target, requested_by_email: scooter }, {
      employee: "Wyatt", why: "preview sent", detail: "", refusal: null, partnerWait: "Fixture partner",
    }, at(30_000));
    const turnId = (await handed(watched.id))[0]!.turn!;
    const step = async (now: Date) => runPartnerSessionCard(env,
      (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(turnId).first<Parameters<typeof runPartnerSessionCard>[1]>())!, now);
    const report = { phase: "SESSION", status: "ok", asks: [{
      words: "Wait for the preview answer", status: "WAITING", why: "The preview checks passed.",
      wait: { who: "Fixture partner", until: at(HOUR + 120_000).toISOString(), card_id: watched.id },
    }] };
    await env.WP_OS_DB.prepare(`INSERT INTO subscription_seat_run
      (id, seat, purpose, prompt, work_card_id, run_kind, status, output_text)
      VALUES ('ssr_preview_wait', 'CLAUDE_CODE', 'build', 'x', ?1, 'LOCAL_JOB', 'REPORTED', ?2)`).bind(turnId, JSON.stringify(report)).run();
    await env.WP_OS_DB.prepare("UPDATE partner_session SET current_run_id = 'ssr_preview_wait', run_count = 1 WHERE work_card_id = ?1").bind(turnId).run();

    const until = at(25 * HOUR).toISOString();
    for (const now of [at(HOUR), at(HOUR + 6 * 60_000)]) {
      expect(await step(now)).toMatchObject({ finished: false, blocked: false, held: true, waitUntil: until });
      expect(await env.WP_OS_DB.prepare("SELECT run_count FROM partner_session WHERE work_card_id = ?1").bind(turnId).first()).toEqual({ run_count: 0 });
    }
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = ?1").bind(watched.id).run();
    expect(await step(at(25 * HOUR))).toMatchObject({ finished: true, blocked: false });
    expect(await env.WP_OS_DB.prepare("SELECT count(*) AS n FROM subscription_seat_run WHERE work_card_id = ?1").bind(turnId).first()).toEqual({ n: 1 });
  });

  it("a chief's watch turn cannot close while the partner has not answered, and each new ring wakes it", async () => {
    const c = await blocked("Top Barz menu page");
    const card = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(c.id).first<Parameters<typeof handStuckToChief>[1]>())!;
    await env.WP_OS_DB.prepare("UPDATE work_card SET block_reason = 'a_question_for_you' WHERE id = ?1").bind(c.id).run();
    const ring = (ms: number) => handStuckToChief(env, { ...card, requested_by_email: scooter }, { employee: "Wyatt", why: "preview sent", detail: "", refusal: null, partnerWait: "Scooter" }, at(ms));
    await ring(30_000);
    const turnId = (await handed(c.id))[0]!.turn!;
    const turnCard = async () => (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(turnId).first<Parameters<typeof runPartnerSessionCard>[1] & { state: string }>())!;
    // The chief's session reports everything done, as it would after "nothing to do".
    const finished = async (run: string) => {
      await env.WP_OS_DB.prepare("INSERT INTO subscription_seat_run (id, seat, purpose, prompt, work_card_id, run_kind, status) VALUES (?1, 'CLAUDE_CODE', 'build', 'x', ?2, 'LOCAL_JOB', 'REPORTED')").bind(run, turnId).run();
      await env.WP_OS_DB.prepare("UPDATE partner_session SET current_run_id = ?2, applied_run_id = ?2, run_count = 1, report_json = ?3 WHERE work_card_id = ?1")
        .bind(turnId, run, JSON.stringify({ phase: "SESSION", status: "ok", asks: [{ words: "watch it", status: "DONE", why: "nothing to do" }], reply: "Done." })).run();
    };
    await finished("ssr_watch_1");
    const held = await runPartnerSessionCard(env, await turnCard(), at(HOUR));
    expect(held.finished, held.detail).toBe(false);
    expect(held.detail).toContain('Scooter has not replied on "Top Barz menu page"');
    expect(held.waitUntil).toBe(at(25 * HOUR).toISOString());
    expect((await turnCard()).state).not.toBe("DONE");

    await ring(26 * HOUR);
    expect((await handed(c.id)).map((h) => h.turn), "the same turn, never a second one").toEqual([turnId, turnId]);
    const row = await env.WP_OS_DB.prepare("SELECT report_json, run_count FROM partner_session WHERE work_card_id = ?1").bind(turnId).first<{ report_json: string | null; run_count: number }>();
    expect(row, "woken: it looks again instead of sitting on the old report").toEqual({ report_json: null, run_count: 0 });

    // The partner answered: the watched card moved on, so the turn may close.
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = ?1").bind(c.id).run();
    await finished("ssr_watch_2");
    const closed = await runPartnerSessionCard(env, await turnCard(), at(27 * HOUR));
    expect(closed.finished, closed.detail).toBe(true);
    expect((await turnCard()).state).toBe("DONE");
  });

  it.each([
    ["only says the partner has not replied", []],
    ["also marks a check done", [{ words: "check the preview", status: "DONE", why: "it opens" }]],
  ])("a watch turn that %s waits a day instead of blocking", async (_what, checks) => {
    const c = await blocked("Sample preview page");
    const card = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(c.id).first<Parameters<typeof handStuckToChief>[1]>())!;
    await env.WP_OS_DB.prepare("UPDATE work_card SET block_reason = 'a_question_for_you' WHERE id = ?1").bind(c.id).run();
    await handStuckToChief(env, { ...card, requested_by_email: scooter }, { employee: "Wyatt", why: "preview sent", detail: "", refusal: null, partnerWait: "Scooter" }, at(30_000));
    const turnId = (await handed(c.id))[0]!.turn!;
    const turnCard = async () => (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(turnId).first<Parameters<typeof runPartnerSessionCard>[1] & { state: string }>())!;
    const report = { phase: "SESSION", status: "ok", asks: [...checks, { words: "watch it", status: "NOT_DONE", why: "no reply yet" }] };
    await env.WP_OS_DB.prepare("INSERT INTO subscription_seat_run (id, seat, purpose, prompt, work_card_id, run_kind, status, output_text) VALUES (?1, 'CLAUDE_CODE', 'build', 'x', ?2, 'LOCAL_JOB', 'REPORTED', ?3)")
      .bind(`ssr_wait_${turnId}`, turnId, JSON.stringify(report)).run();
    await env.WP_OS_DB.prepare("UPDATE partner_session SET current_run_id = ?2, run_count = 1 WHERE work_card_id = ?1").bind(turnId, `ssr_wait_${turnId}`).run();

    for (const ms of [HOUR, 2 * HOUR]) {
      const out = await runPartnerSessionCard(env, await turnCard(), at(ms));
      expect(out, out.detail).toMatchObject({ finished: false, blocked: false, held: true, waitUntil: at(25 * HOUR).toISOString() });
    }
    expect((await turnCard()).state).toBe("IN_PROGRESS");
    expect(await env.WP_OS_DB.prepare("SELECT run_count FROM partner_session WHERE work_card_id = ?1").bind(turnId).first()).toEqual({ run_count: 0 });
  });
});
