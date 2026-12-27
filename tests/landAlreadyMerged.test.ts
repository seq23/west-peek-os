import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { sendHeldStuckAlarms, sweepOnce, type SweepCard } from "../src/worker/services/workSweep";
import { closeMergedOutside, releaseMergedLandings, runWebPropertyChangeCard } from "../src/worker/services/webPropertyChange";
import worker from "../src/worker/index";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { reportRun, type SeatRunRow } from "../src/worker/ai/subscriptionSeats";
import { landingReads, landOne } from "../scripts/duties/web-property-change.mjs";
import { readsProblem } from "./fixtures/landReadsRule.mjs";
import { developerDirector, handBackCard, takeOverCard } from "../src/worker/services/developerDirection";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * 25 Dec 2026, join-west-peek-main#83: the PR was landed by hand at 06:51 and was live; Porter tried to land
 * it again at 07:34 and 07:37, sent "STUCK — NEEDS YOU" twice, and Scooter was never told it was live.
 * GitHub is now read before a landing is tried or a failure is counted.
 */
const SCOOTER = "scooter@westpeek.ventures";
const SHA = "abc1234def5678abc1234def5678abc1234def56";

let t: TestDb;
let env: Env;
let github: "OPEN" | "MERGED" | "UNREAD" = "OPEN";
/** PR numbers read as merged while every other PR stays as `github` says. */
const mergedPrs = new Set<string>();
let n = 0;
let clock = Date.now();
const sent: Array<{ to: string[]; subject: string; text: string }> = [];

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
      sent.push(JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    if (String(url).startsWith("https://api.github.com/repos/")) {
      if (github === "UNREAD") return new Response("no", { status: 500 });
      const merged = github === "MERGED" || mergedPrs.has(String(url).split("/pulls/")[1] ?? "");
      return new Response(JSON.stringify({ state: merged ? "closed" : "open", merged, merge_commit_sha: SHA }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_porter', 'aie_walker', 'aie_wren')").run();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});
beforeEach(async () => {
  sent.length = 0;
  github = "OPEN";
  mergedPrs.clear();
  // Each case has one card: an earlier one must not be worked in its place.
  await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE state NOT IN ('DONE', 'CANCELLED')").run();
});

/** An approved change whose check is green and whose PR is waiting to be landed. */
async function landCard(state: "OPEN" | "BLOCKED"): Promise<string> {
  const id = `wc_landmerged-${++n}`;
  const at = "2026-12-25T12:00:00.000Z";
  await env.WP_OS_DB.prepare(
    `INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, created_by, kind, requested_by_email, request_json, created_at)
     VALUES (?1, 'Change joinwestpeek.com: replace the How this works copy', 'x', 'AI', 'aie_porter', 'OPEN', 'NORMAL', 'INTERNAL', 'west-peek', 'test', 'WEB_PROPERTY_CHANGE', ?2, ?3, ?4)`,
  )
    .bind(id, SCOOTER,JSON.stringify({ property_host: "joinwestpeek.com", ask: "replace the How this works copy" }), at)
    .run();
  if (state === "BLOCKED") {
    await env.WP_OS_DB.prepare(
      `UPDATE work_card SET state = 'BLOCKED', block_who = 'SEQUOIA', block_needed = 'the landing', block_reason = 'a_question_for_you',
              block_stopped = '~/bin/land stopped: no --reads', block_trying = 'land PR 83', block_actions_json = '[{"key":"ANSWER","label":"Answer"}]', blocked_at = ?2
        WHERE id = ?1`,
    )
      .bind(id, at)
      .run();
  }
  await env.WP_OS_DB.prepare(
    `INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase, plan_filed_at, plan_approved_at, plan_approved_by, land_approved_at, land_approved_by,
                                      pr_url, branch, check_state, check_green_at, publish_ready)
     VALUES (?1, 'join-west-peek-main', 'joinwestpeek.com', 'replace the How this works copy', 'LAND', ?2, ?2, 'fu_scooter_taylor', ?2, 'fu_scooter_taylor',
             'https://github.com/seq23/join-west-peek-main/pull/83', 'work/x', 'GREEN', ?2, 1)`,
  )
    .bind(id, at)
    .run();
  return id;
}

const card = async (id: string) =>
  (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Record<string, unknown>>())!;
const change = async (id: string) =>
  (await env.WP_OS_DB.prepare("SELECT * FROM web_property_change WHERE work_card_id = ?1").bind(id).first<Record<string, unknown>>())!;
const jobs = async (id: string) =>
  (await env.WP_OS_DB.prepare("SELECT * FROM subscription_seat_run WHERE work_card_id = ?1 AND run_kind = 'LOCAL_JOB' ORDER BY created_at").bind(id).all<SeatRunRow>()).results ?? [];
const stuck = () => sent.filter((m) => m.subject.includes("STUCK"));

async function tick() {
  clock += 31 * 60_000;
  return sweepOnce(env, new Date(clock), { webPropertyChange: (e: Env, c: SweepCard) => runWebPropertyChangeCard(e, c) });
}

async function macFails(id: string): Promise<void> {
  const run = (await jobs(id)).find((r) => r.status === "QUEUED")!;
  expect(run, "a land job was queued for the Mac").toBeTruthy();
  await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = 'mac-test-jobs', claimed_at = ?2, attempt_count = attempt_count + 1 WHERE id = ?1")
    .bind(run.id, new Date().toISOString())
    .run();
  const out = await reportRun(env, { runId: run.id, deviceId: "mac-test-jobs", outputText: JSON.stringify({ phase: "LAND", status: "failed", error: "~/bin/land stopped: no --reads" }) });
  expect(out.accepted).toBe(true);
}

const PROOF = "https://joinwestpeek.com/ -> 200, the new How this works copy is on the page";

/** The Mac's live check reports the landing done; `proof` is what it read on the live site, if anything. */
async function macLands(id: string, proof: string | undefined): Promise<void> {
  const run = (await jobs(id)).find((r) => r.status === "QUEUED")!;
  expect(run, "a land job was queued for the Mac").toBeTruthy();
  await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = 'mac-test-jobs', claimed_at = ?2, attempt_count = attempt_count + 1 WHERE id = ?1")
    .bind(run.id, new Date().toISOString())
    .run();
  const out = await reportRun(env, { runId: run.id, deviceId: "mac-test-jobs", outputText: JSON.stringify({ phase: "LAND", status: "ok", merge_sha: SHA, ...(proof ? { live_proof: proof } : {}) }) });
  expect(out.accepted).toBe(true);
}

/** Ticks until the live check is queued for the Mac. */
async function untilQueued(id: string): Promise<void> {
  for (let i = 0; i < 4 && !(await jobs(id)).some((r) => r.status === "QUEUED"); i++) await tick();
  expect((await jobs(id)).filter((r) => r.status === "QUEUED"), "the live check is queued").toHaveLength(1);
}

const saidLive = () => sent.filter((m) => m.to.includes(SCOOTER) && /What went live|is live|published/i.test(m.text));

describe("a PR already merged on GitHub", () => {
  it("is not finished on GitHub's word: the live site is read before the partner is told it is live", async () => {
    const id = await landCard("OPEN");
    github = "MERGED";
    await untilQueued(id);
    expect((await card(id)).state).not.toBe("DONE");
    expect(saidLive(), "nothing is called live before production is read").toHaveLength(0);
    await macLands(id, PROOF);
    await tick();
    expect((await card(id)).state).toBe("DONE");
    expect((await change(id)).merge_sha).toBe(SHA);
    expect(stuck()).toHaveLength(0);
    const toPartner = saidLive();
    expect(toPartner, "the partner who asked hears it is live, once").toHaveLength(1);
    expect(toPartner[0]!.text).toContain("Live now");
    expect(toPartner[0]!.text).toContain("https://joinwestpeek.com/");
  });

  it("is never finished by a check that reports no live proof", async () => {
    const id = await landCard("OPEN");
    github = "MERGED";
    await untilQueued(id);
    await macLands(id, undefined);
    await tick();
    await tick();
    expect((await card(id)).state).not.toBe("DONE");
    expect(saidLive()).toHaveLength(0);
  });

  it("releases a card already blocked over it once, for the live check", async () => {
    const id = await landCard("BLOCKED");
    github = "MERGED";
    expect(await releaseMergedLandings(env)).toEqual([id]);
    expect((await card(id)).state).toBe("OPEN");
    await untilQueued(id);
    expect((await card(id)).state).not.toBe("DONE");
    expect(stuck()).toHaveLength(0);
    // Blocked a second time, it stays with the chief the block rang: no re-open loop.
    await env.WP_OS_DB.prepare(
      `UPDATE work_card SET state = 'BLOCKED', block_who = 'SEQUOIA', block_needed = 'the live check', block_reason = 'a_question_for_you',
              block_stopped = 'the live check never reported', block_trying = 'read the live site', block_actions_json = '[{"key":"ANSWER","label":"Answer"}]', blocked_at = ?2
        WHERE id = ?1`,
    ).bind(id, new Date(clock).toISOString()).run();
    expect(await releaseMergedLandings(env)).toEqual([]);
    expect((await card(id)).state).toBe("BLOCKED");
  });

  it("the sweep itself releases the blocked card", async () => {
    const id = await landCard("BLOCKED");
    github = "MERGED";
    await untilQueued(id);
    expect((await card(id)).state).not.toBe("BLOCKED");
  });

  it("merged while the Mac was landing: its failed report is not 'live', the live check is run again", async () => {
    const id = await landCard("OPEN");
    await tick();
    github = "MERGED";
    await macFails(id);
    await untilQueued(id);
    expect((await card(id)).state).not.toBe("DONE");
    expect(saidLive()).toHaveLength(0);
    expect(stuck()).toHaveLength(0);
    await macLands(id, PROOF);
    await tick();
    expect((await card(id)).state).toBe("DONE");
    expect(saidLive()).toHaveLength(1);
  });
});

describe("a land job the Mac never picked up, on a PR already merged", () => {
  it("waits for the Mac to read the live site: not finished, nothing called live", async () => {
    const id = await landCard("OPEN");
    await tick();
    github = "MERGED";
    const run = (await jobs(id)).find((r) => r.status === "QUEUED")!;
    await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'ABANDONED', resolution = 'queue ceiling' WHERE id = ?1").bind(run.id).run();
    await tick();
    const after = await card(id);
    expect(after.state).not.toBe("DONE");
    expect(String(after.block_context ?? ""), "it waits for the Mac, and is released when the Mac is back").toContain("MAC_ASLEEP");
    expect(saidLive()).toHaveLength(0);
  });
});

describe("a merged PR on a card blocked outside the landing step", () => {
  /** Merged by hand while the card waited in BUILD (the change is seen before it lands, or already publish-ready). */
  async function buildCard(over: string): Promise<string> {
    const id = await landCard("BLOCKED");
    await env.WP_OS_DB.prepare(`UPDATE web_property_change SET phase = 'BUILD', ${over} WHERE work_card_id = ?1`).bind(id).run();
    github = "MERGED";
    return id;
  }
  const chiefTurns = async (id: string) =>
    (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND event_type = 'web_property_change.merged_without_yes'").bind(id).first<{ n: number }>())!.n;

  it("releases an approved card still in BUILD for the live check, with no build queued over the merge", async () => {
    const id = await buildCard("preview_only = 0");
    expect(await releaseMergedLandings(env)).toEqual([id]);
    await untilQueued(id);
    expect((await change(id)).phase).toBe("LAND");
    expect((await card(id)).state).not.toBe("DONE");
    await macLands(id, PROOF);
    await tick();
    expect((await card(id)).state).toBe("DONE");
    expect((await change(id)).merge_sha).toBe(SHA);
    expect(await jobs(id), "no build ran over the merge").toHaveLength(1);
  });

  it("with no partner's yes on record: makes none up, hands the chief the card once and leaves it blocked", async () => {
    const id = await buildCard("preview_only = 1, land_approved_at = NULL, land_approved_by = NULL");
    expect(await releaseMergedLandings(env)).toEqual([]);
    expect(await releaseMergedLandings(env)).toEqual([]);
    expect(await chiefTurns(id)).toBe(1);
    expect((await card(id)).state).toBe("BLOCKED");
    expect((await change(id)).merge_sha).toBeNull();
    expect((await change(id)).land_approved_at).toBeNull();
    const rung = await env.WP_OS_DB.prepare(
      `SELECT c.state FROM event_record e JOIN work_card c ON c.id = json_extract(e.payload_json, '$.chief_card')
        WHERE e.object_id = ?1 AND e.event_type = 'work_card.stuck_chief_handed'`,
    ).bind(id).all<{ state: string }>();
    expect(rung.results, "one open turn for a chief").toEqual([{ state: "OPEN" }]);
  });

  /** What `land_pr` writes down once it has checked the words are that partner's own. */
  const toldChief = (pr: number, at: string, over: Record<string, unknown> = {}) =>
    env.WP_OS_DB.prepare("INSERT INTO event_record (id, event_type, actor_type, actor_id, object_type, object_id, payload_json, firm_scope, created_at) VALUES (?1, 'chief.land_requested', 'ai_employee', 'aie_wren', 'subscription_seat_run', 'ssr_test', ?2, 'west-peek', ?3)")
      .bind(crypto.randomUUID(), JSON.stringify({ pr, repo: "join-west-peek-main", words: "land the copy change", partner: "fu_scooter_taylor", ...over }), at).run();
  const waitingOn = (pr: number) => `preview_only = 1, land_approved_at = NULL, land_approved_by = NULL, pr_url = 'https://github.com/seq23/join-west-peek-main/pull/${pr}'`;

  it("a partner's yes to their chief of staff landed it: that yes is recorded and the live check finishes the card (27 Dec 2026)", async () => {
    const id = await buildCard(waitingOn(701));
    await toldChief(701, "2026-12-25T13:00:00.000Z");
    expect(await releaseMergedLandings(env)).toEqual([id]);
    expect(await change(id)).toMatchObject({ phase: "LAND", land_approved_by: "fu_scooter_taylor", land_approved_at: "2026-12-25T13:00:00.000Z" });
    await untilQueued(id);
    await macLands(id, PROOF);
    await tick();
    expect((await card(id)).state).toBe("DONE");
    expect((await change(id)).merge_sha).toBe(SHA);
    expect(await chiefTurns(id), "no person is asked").toBe(0);
  });

  it("a yes to an older build, to another pull request, or with nobody's name on it is no yes", async () => {
    const AFTER = "2026-12-25T13:00:00.000Z";
    for (const [pr, told, at, over] of [[702, 702, "2026-12-25T11:00:00.000Z", {}], [703, 704, AFTER, {}], [705, 705, AFTER, { partner: null }], [706, 706, AFTER, { repo: "westpeek-live" }]] as const) {
      const id = await buildCard(waitingOn(pr));
      await toldChief(told, at, over);
      expect(await releaseMergedLandings(env)).toEqual([]);
      expect((await change(id)).land_approved_at).toBeNull();
      expect(await chiefTurns(id)).toBe(1);
      await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
    }
  });

  const SEEN = "Read https://joinwestpeek.com/ and the new How this works copy is on the page.";
  const close = (id: string, who: string, verified: string) =>
    worker.fetch(
      new Request(`http://localhost/api/work-cards/${id}/developer-close`, {
        method: "POST", headers: { "content-type": "application/json", "x-wpos-dev-user": who }, body: JSON.stringify({ verified }),
      }),
      env,
      { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
    );

  it("the developer door closes a merged card: the truth is recorded, no approval is made up and nobody is emailed (b7d6d4c2)", async () => {
    const id = await buildCard("preview_only = 0, land_approved_at = NULL, land_approved_by = NULL");
    const res = await close(id, SUBSCRIPTION_CLAIMER_EMAIL, SEEN);
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await card(id)).state).toBe("DONE");
    expect(await change(id)).toMatchObject({ merge_sha: SHA, land_approved_at: null, land_approved_by: null });
    expect((await change(id)).live_proof).toContain(SEEN);
    expect(sent).toHaveLength(0);
  });

  it("the developer door refuses anyone else, an unmerged or unread PR, and a preview-first card with no yes", async () => {
    const open = await buildCard("preview_only = 0, land_approved_at = NULL, land_approved_by = NULL");
    expect((await close(open, SCOOTER, SEEN)).status).toBe(403);
    expect((await close(open, SUBSCRIPTION_CLAIMER_EMAIL, "live")).status).toBe(400);
    for (const seen of ["OPEN", "UNREAD"] as const) {
      github = seen;
      expect((await close(open, SUBSCRIPTION_CLAIMER_EMAIL, SEEN)).status, seen).toBe(409);
    }
    expect((await card(open)).state).toBe("BLOCKED");
    expect((await change(open)).merge_sha).toBeNull();

    const preview = await buildCard("preview_only = 1, land_approved_at = NULL, land_approved_by = NULL");
    const refused = await closeMergedOutside(env, preview, SEEN, "the developer");
    expect(refused).toMatchObject({ ok: false, detail: expect.stringContaining("no partner yes") });
    expect((await card(preview)).state).toBe("BLOCKED");
    expect((await change(preview)).merge_sha).toBeNull();
  });

  it("tells the chief the door that does close it, and that door does", async () => {
    const id = await buildCard("preview_only = 1, land_approved_at = NULL, land_approved_by = NULL");
    await releaseMergedLandings(env);
    const turn = await env.WP_OS_DB.prepare(
      `SELECT s.request_text FROM event_record e JOIN partner_session s ON s.work_card_id = json_extract(e.payload_json, '$.chief_card')
        WHERE e.object_id = ?1 AND e.event_type = 'work_card.stuck_chief_handed'`,
    ).bind(id).first<{ request_text: string }>();
    expect(turn!.request_text).toContain("Your own hand_back cannot close this card");
    expect(turn!.request_text).toContain(`Tell the developer (tell_partner) the card ${id}`);
    expect(turn!.request_text).toContain("https://github.com/seq23/join-west-peek-main/pull/83");
    const by = (await developerDirector(env, "tail:fu_sequoia_taylor"))!;
    expect((await takeOverCard(env, id, { why: "closing a merged card", by, enteredBy: "test" })).ok).toBe(true);
    const back = await handBackCard(env, id, {
      note: "Merged and live.", allDone: true, by, enteredBy: "test",
      landed: { prUrl: "https://github.com/seq23/join-west-peek-main/pull/83", mergeSha: SHA, checkGreenAt: "2026-12-25T12:00:00Z", approvedBy: "Scooter" },
    });
    expect(back.ok).toBe(true);
    expect((await card(id)).state).toBe("DONE");
    expect((await change(id)).merge_sha).toBe(SHA);
  });

  it("a queue of older preview waits never hides a merged card", async () => {
    for (let i = 0; i < 55; i++) await buildCard("preview_only = 1, land_approved_at = NULL, land_approved_by = NULL");
    github = "OPEN";
    const landing = await landCard("BLOCKED");
    const building = await buildCard("preview_only = 0, pr_url = 'https://github.com/seq23/join-west-peek-main/pull/91'");
    github = "OPEN";
    mergedPrs.add("91");
    await env.WP_OS_DB.prepare("UPDATE web_property_change SET pr_url = 'https://github.com/seq23/join-west-peek-main/pull/90' WHERE work_card_id = ?1").bind(landing).run();
    mergedPrs.add("90");
    const first = await releaseMergedLandings(env);
    expect(first, "a card in the landing step is looked at on the first pass").toContain(landing);
    const released = new Set(first);
    for (let pass = 0; pass < 40 && !released.has(building); pass++) for (const id of await releaseMergedLandings(env)) released.add(id);
    expect(released.has(building), "a card outside it is reached on a later pass").toBe(true);
  }, 120_000);

  it("leaves a card alone while a change the partner asked for is still to be built", async () => {
    const id = await buildCard("preview_only = 0, refresh_intent = 'CHANGES'");
    expect(await releaseMergedLandings(env)).toEqual([]);
    expect(await chiefTurns(id)).toBe(0);
    expect((await card(id)).state).toBe("BLOCKED");
  });
});

describe("a PR that is not known to be merged", () => {
  it("unread is not merged: a blocked card stays blocked and nothing is called live", async () => {
    const id = await landCard("BLOCKED");
    github = "UNREAD";
    expect(await releaseMergedLandings(env)).toEqual([]);
    expect((await card(id)).state).toBe("BLOCKED");
    expect((await change(id)).merge_sha).toBeNull();
  });

  it("a real landing failure still blocks and alarms once", async () => {
    const id = await landCard("OPEN");
    for (let i = 0; i < 12 && (await card(id)).state !== "BLOCKED"; i++) {
      await tick();
      if ((await jobs(id)).some((r) => r.status === "QUEUED")) await macFails(id);
    }
    await tick();
    await tick();
    expect((await card(id)).state).toBe("BLOCKED");
    expect((await change(id)).merge_sha).toBeNull();
    expect(stuck(), "the chiefs get their time before she is told").toHaveLength(0);
    await sendHeldStuckAlarms(env, new Date(clock + 10 * 3600_000));
    await sendHeldStuckAlarms(env, new Date(clock + 11 * 3600_000));
    expect(stuck().length, "the developer is told once").toBe(1);
  });
});

describe("the Mac's call to ~/bin/land", () => {
  const SAID = {
    expert: "swaps one paragraph of copy and touches no script",
    buyer: "Scooter gets the new How this works words he asked for",
    lawyer: "n/a: the new words make no offer or claim",
  };
  const DIFF = "diff --git a/index.html b/index.html\n-<p>Old words</p>\n+<p>The new How this works words</p>\n";
  const job = { card: { id: "wc_1" }, property_host: "joinwestpeek.com", ask: "replace the How this works copy" };

  /** One landing with gh and land stubbed: what land was called with, what came back, and what the reading turn was asked. */
  async function land(state: "OPEN" | "MERGED", over: { diff?: () => Promise<string>; said?: object | null }) {
    const dir = mkdtempSync(path.join(tmpdir(), "land-reads-"));
    const argv = path.join(dir, "argv.txt");
    const stub = (name: string, body: string) => {
      writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`);
      chmodSync(path.join(dir, name), 0o755);
      return path.join(dir, name);
    };
    stub("gh", `echo '{"state":"${state}","mergeCommit":{"oid":"${SHA}"}}'`);
    const bin = stub("land", `printf '%s\\n' "$@" > '${argv}'`);
    const before = process.env.PATH;
    process.env.PATH = `${dir}:${before}`;
    const asked: string[] = [];
    try {
      const out = await landOne({
        land: bin, pr: { number: 83, url: "https://github.com/seq23/join-west-peek-main/pull/83" }, cwd: dir, jobDir: dir, ctx: { land: {} }, job,
        read: (input: Parameters<typeof landingReads>[0]) => landingReads(input, {
          diff: over.diff ?? (async () => DIFF),
          turn: async (prompt: string) => {
            asked.push(prompt);
            return { said: over.said === undefined ? SAID : over.said, spent: null };
          },
        }),
      });
      let called: string[] | null = null;
      try {
        called = readFileSync(argv, "utf8").trim().split("\n");
      } catch {
        called = null;
      }
      return { out, called, asked };
    } finally {
      process.env.PATH = before;
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("passes --reads made from a reading of this pull request's own diff", async () => {
    const { out, called, asked } = await land("MERGED", {});
    expect(out.ok).toBe(true);
    expect(asked[0]).toContain("The new How this works words");
    expect(called).toHaveLength(2);
    expect(called![0]).toBe("83");
    expect(called![1]).toBe(`--reads=expert: ${SAID.expert} | buyer: ${SAID.buyer} | lawyer: ${SAID.lawyer}`);
    expect(readsProblem(called![1]!.slice("--reads=".length))).toBeFalsy();
  });

  it.each([
    ["the diff cannot be read", { diff: async () => { throw new Error("gh down"); } }],
    ["the diff is empty", { diff: async () => "" }],
    ["the reading turn writes nothing", { said: null }],
    ["a reader only says n/a", { said: { ...SAID, expert: "n/a" } }],
    ["a reader says under four words", { said: { ...SAID, buyer: "looks fine" } }],
  ])("lands nothing when %s", async (_name, over) => {
    const { out, called } = await land("OPEN", over);
    expect(out).toMatchObject({ ok: false, reason: expect.stringContaining("NO_REAL_READING") });
    expect(called, "land never ran").toBeNull();
  });

  it("a PR already merged goes on to the live check with no reading, and says land was not run", async () => {
    const { out, called } = await land("MERGED", { said: null });
    expect(out).toMatchObject({ ok: true, merge_sha: SHA, output: expect.stringContaining("~/bin/land WAS NOT RUN") });
    expect(called).toBeNull();
  });
});
