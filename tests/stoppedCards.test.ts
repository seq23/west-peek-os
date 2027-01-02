import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { MAX_WORK_ATTEMPTS, SEAT_NO_ANSWER_WAITS, isSeatNoAnswer, isSeatTrouble, sweepIdentity, sweepOnce } from "../src/worker/services/workSweep";
import { answerBlock, blockOf, LANE_PAUSE_HOURS, LANE_STAND_DOWN_HOURS, TECHNICAL_BLOCK_NAG_HOURS } from "../src/worker/services/blocks";
import { attemptsAllowedFor, readLaneFailure } from "../src/shared/ai/laneFailure";
import { blockProblems, describeBlock } from "../src/shared/work/blocks";
import { vendorMessageFrom } from "../src/worker/ai/providers/httpError";
import { laneIsStoodDown } from "../src/worker/ai/routing";
import { clearSeatExhaustion, seatVerdict, type DeviceRow } from "../src/worker/ai/subscriptionSeats";

/**
 * A WORK CARD SAYS WHY IT STOPPED, AND SHE CAN FIX IT (17 Sep 2026).
 *
 * WHAT HAPPENED. Parker's card "Draft event kit: October workshop with Kirx Diaz" failed three
 * times over fourteen minutes. Two steps completed on OpenRouter each time; the third routed to the
 * direct Anthropic lane and was refused — "your credit balance is too low to access the Anthropic
 * API". The step deferred, the card went back to OPEN, the sweep picked it up again.
 *
 * WHAT SHE SAW: "Open · queued — picked up within 5 min." Three times. "without you I can't fix
 * anything that goes wrong in work cards."
 *
 * Every assertion below is one link in that chain, made impossible — with no model, no network and
 * no browser. The one that matters is the last group: SHE COULD HAVE FIXED IT HERSELF.
 */

let t: TestDb;
let env: Env;
const NOW = new Date("2026-09-17T21:00:00.000Z");

/** The body Anthropic actually returns when the account is empty. */
const ANTHROPIC_EMPTY_ACCOUNT =
  '{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}';

async function card(title: string, owner = "aie_parker"): Promise<string> {
  const c = await createWorkCardInternal(env, sweepIdentity(), {
    title,
    description: "test",
    owner_type: "AI",
    owner_id: owner,
    firm_scope: "west-peek",
  });
  return c.id;
}

async function row(id: string): Promise<Record<string, unknown>> {
  return (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Record<string, unknown>>())!;
}

/**
 * The failed run as `runAi` would have left it: BLOCKED_DEFERRED against the Anthropic provider row,
 * attributed to this card. This is the row that existed on 17 Sep and that nothing on the card path
 * ever read.
 */
let runSeq = 0;
/**
 * `at` defaults to the wall clock, which is when `runAi` stamps a real run: DURING the tick that
 * claimed the card, so after the sweep's `now` (every sweep below runs at a 2026-09-17 time). The
 * sweep reads only runs from the attempt that failed — see "a run from an earlier tick" below.
 */
async function recordRefusedRun(cardId: string, failureReason: string, providerId = "prov_anthropic", at?: Date): Promise<void> {
  const id = `air_test_${(runSeq += 1)}`;
  await env.WP_OS_DB.prepare(
    `INSERT INTO ai_run (id, purpose, actor_type, actor_id, sensitivity, privacy_mode, cost_mode, provider_id, model,
                         status, input_hash, trace_id, failure_reason, firm_scope, created_at)
     VALUES (?1, 'Parker working the event kit', 'SYSTEM', 'work_sweep', 'INTERNAL', 'STANDARD', 'NORMAL', ?2,
             'claude-sonnet-4', 'BLOCKED_DEFERRED', 'h', ?3, ?4, 'west-peek', ?5)`,
  )
    .bind(id, providerId, `trc_test_${runSeq}`, failureReason, (at ?? new Date(Date.now() + runSeq)).toISOString())
    .run();
  await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO ai_run_attribution (ai_run_id, machine_id, work_card_id, category) VALUES (?1, NULL, ?2, 'OPERATIONS')")
    .bind(id, cardId)
    .run();
}

/** A runner that dies the way the third step of the event kit died. */
function refusedRunner(cardId: string, failureReason: string, providerId = "prov_anthropic") {
  return async () => {
    await recordRefusedRun(cardId, failureReason, providerId);
    return { finished: false, blocked: false, detail: failureReason, steps: [{ action: "failed", detail: failureReason }] };
  };
}

// Every STUCK alert an earlier test sent also filed Wren a turn about that card (26 Dec 2026). A test that asks which
// card the sweep picks clears those turns first, so it is asking about its own card.
async function clearChiefTurns(): Promise<void> {
  await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE kind = 'PARTNER_SESSION' AND state NOT IN ('DONE','CANCELLED')").run();
}

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  // The two lanes in the incident. Anthropic is the one that refused.
  await env.WP_OS_DB.prepare("UPDATE provider_registry SET enabled = 1 WHERE provider_key IN ('anthropic','openrouter')").run();
});
afterAll(async () => {
  await disposeTestDb(t);
});

describe("the vendor's own sentence survives the wire", () => {
  /*
   * `vendorMessageFrom` is the sibling lane-chaining change's helper (0184) and this asserts the
   * half THIS work depends on: the sentence a partner reads on a stopped card comes out of the body
   * intact. The two arrived at the same helper from opposite ends — the router needs the words to
   * decide whether to chain, the card needs them to explain itself.
   */
  it("lifts the message out of the body Anthropic actually sends", () => {
    expect(vendorMessageFrom(ANTHROPIC_EMPTY_ACCOUNT)).toContain("Your credit balance is too low to access the Anthropic API.");
  });

  it("and the block quotes it without the wrapper the vendor put round it", () => {
    const stopped = describeBlock("a_lane_refused_the_work", {
      trying: "Draft event kit: October workshop with Kirx Diaz",
      employee: "Parker",
      lane: "Anthropic",
      laneKind: "CREDIT",
      vendorWords: "Your credit balance is too low to access the Anthropic API.",
    }).stopped;
    expect(stopped).toBe('The Anthropic lane refused the work — "Your credit balance is too low to access the Anthropic API".');
    expect(blockProblems({ ...describeBlock("a_lane_refused_the_work", { trying: "x y z", employee: "Parker" }) })).toEqual([]);
  });
});

describe("a failed run is read as a thing she can fix", () => {
  const lifted = "provider_failure:provider_http_400: Your credit balance is too low to access the Anthropic API.";

  it("reads the 17 Sep failure as an empty account, and as one not worth repeating", () => {
    const f = readLaneFailure(lifted);
    expect(f.kind).toBe("CREDIT");
    expect(f.transient).toBe(false);
    expect(attemptsAllowedFor(f, MAX_WORK_ATTEMPTS)).toBe(2);
  });

  it("still gives a rate limit and an outage all three goes — those clear themselves", () => {
    for (const reason of ["provider_failure:provider_http_429: rate limit exceeded", "provider_failure:provider_http_503: upstream unavailable"]) {
      expect(attemptsAllowedFor(readLaneFailure(reason), MAX_WORK_ATTEMPTS)).toBe(MAX_WORK_ATTEMPTS);
    }
  });

  it("does not dress an employee's own dead end as a broken lane", () => {
    expect(readLaneFailure("the employee did not choose a usable action").kind).toBe("NONE");
  });
});

describe("the card stops, and it says why", () => {
  let id: string;

  it("the FIRST failed attempt is already visible — this is what 'queued' was hiding", async () => {
    id = await card("Draft event kit: October workshop with Kirx Diaz");
    const out = await sweepOnce(env, new Date(NOW.getTime() + 60_000), {
      general: refusedRunner(id, "provider_failure:provider_http_400: Your credit balance is too low to access the Anthropic API."),
    });
    expect(out.outcome).toBe("FAILED");
    const c = await row(id);
    expect(c.state, "still being retried, not yet blocked").toBe("IN_PROGRESS");
    // THE FIX FOR "IT LOOKED EXACTLY LIKE A WAITING CARD".
    expect(String(c.work_last_failure)).toMatch(/Attempt 1 of 2 was refused by the Anthropic lane/);
    expect(String(c.work_last_failure)).toMatch(/run out of credit/);
    expect(c.work_last_failure_at).toBeTruthy();
    // And no status code anywhere she reads.
    expect(String(c.work_last_failure)).not.toMatch(/400/);
  });

  it("the second attempt stops it — an empty account does not get a third go", async () => {
    const out = await sweepOnce(env, new Date(NOW.getTime() + 120_000), {
      general: refusedRunner(id, "provider_failure:provider_http_400: Your credit balance is too low to access the Anthropic API."),
    });
    expect(out.outcome).toBe("BLOCKED");
    const c = await row(id);
    expect(c.state).toBe("BLOCKED");
    expect(c.block_reason).toBe("a_lane_refused_the_work");
    expect(c.block_lane).toBe("anthropic");
    expect(c.block_lane_name).toBe("Anthropic");
  });

  it("the block reads the way it should have read that night", async () => {
    const block = blockOf(await row(id))!;
    expect(block.trying).toBe("Draft event kit: October workshop with Kirx Diaz");
    // THE VENDOR'S OWN WORDS, and no error code as the headline.
    expect(block.stopped).toBe(
      'The Anthropic lane refused the work — "Your credit balance is too low to access the Anthropic API".',
    );
    expect(block.stopped).not.toMatch(/400|provider_http|provider_failure/);
    expect(block.needed).toMatch(/Send it to a different model, or put more credit on the Anthropic account/);
    // It is HERS. Every fix that night was.
    expect(block.who).toBe("SEQUOIA");
    expect(block.actions.map((a) => a.key)).toEqual(["ANOTHER_LANE", "PAUSE_LANE", "RETRY", "HAND_ON", "DROP"]);
    // The raw text is kept, and is not the explanation.
    expect(String(block.raw)).toMatch(/provider_http_400/);
  });

  it("it nags on the gentler technical interval, not the decision one", async () => {
    const c = await row(id);
    const hours = (Date.parse(String(c.block_nag_at)) - Date.parse(String(c.blocked_at))) / 3_600_000;
    expect(Math.round(hours)).toBe(TECHNICAL_BLOCK_NAG_HOURS);
  });

  it("and it is not picked up again while it is blocked", async () => {
    const next = await sweepOnce(env, new Date(NOW.getTime() + 600_000), { general: refusedRunner(id, "x") });
    expect(next.card?.id).not.toBe(id);
  });
});

/**
 * ── THE TEST THIS FEATURE IS JUDGED ON ────────────────────────────────────────────────────────
 *
 * She could have fixed 17 Sep from the card, without an engineer. Each door is pressed here and
 * each one has to do the real thing AND put the work back in the queue — a door that records an
 * intention and leaves the card BLOCKED is invisible to the sweep, which is the same "runs but
 * inert" defect answering a question used to be.
 */
describe("she can fix it herself", () => {
  async function blockedCard(title: string): Promise<string> {
    const id = await card(title);
    const runner = refusedRunner(id, "provider_failure:provider_http_400: Your credit balance is too low to access the Anthropic API.");
    await sweepOnce(env, new Date(NOW.getTime() + 60_000), { general: runner });
    await sweepOnce(env, new Date(NOW.getTime() + 120_000), { general: runner });
    expect((await row(id)).state).toBe("BLOCKED");
    return id;
  }

  async function lane(key: string): Promise<{ paused_until: string | null; paused_reason: string | null; paused_by: string | null }> {
    return (await env.WP_OS_DB.prepare("SELECT paused_until, paused_reason, paused_by FROM provider_registry WHERE provider_key = ?1").bind(key).first())!;
  }

  it("'send it to a different model' stands the lane down for six hours and requeues the work", async () => {
    const id = await blockedCard("Event kit — another model");
    const out = await answerBlock(env, id, "fu_sequoia_taylor", { action: "ANOTHER_LANE" });
    expect(out.ok).toBe(true);
    expect(out.state).toBe("OPEN");
    expect(out.said).toMatch(/Anthropic is stood down for six hours/);

    const l = await lane("anthropic");
    const hours = (Date.parse(String(l.paused_until)) - Date.now()) / 3_600_000;
    expect(Math.round(hours)).toBe(LANE_STAND_DOWN_HOURS);
    // The database refuses a pause with nobody's name on it (0185), so these cannot be empty.
    expect(l.paused_by).toBe("fu_sequoia_taylor");
    expect(l.paused_reason).toMatch(/Event kit/);
    expect(laneIsStoodDown(l)).toBe(true);

    const c = await row(id);
    expect(c.state).toBe("OPEN");
    expect(c.work_attempts).toBe(0);
    // The stale failure line goes with it: the card is no longer failing, it is queued.
    expect(c.work_last_failure).toBeNull();
    await env.WP_OS_DB.prepare("UPDATE provider_registry SET paused_until = NULL, paused_reason = NULL, paused_by = NULL WHERE provider_key = 'anthropic'").run();
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("'stop using this one' stands it down for a week, for every card", async () => {
    const id = await blockedCard("Event kit — stop using it");
    const out = await answerBlock(env, id, "fu_sequoia_taylor", { action: "PAUSE_LANE" });
    expect(out.ok).toBe(true);
    const l = await lane("anthropic");
    expect(Math.round((Date.parse(String(l.paused_until)) - Date.now()) / 3_600_000)).toBe(LANE_PAUSE_HOURS);
    expect((await row(id)).state).toBe("OPEN");
    await env.WP_OS_DB.prepare("UPDATE provider_registry SET paused_until = NULL, paused_reason = NULL, paused_by = NULL WHERE provider_key = 'anthropic'").run();
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("'try it again now' requeues without touching any lane", async () => {
    const id = await blockedCard("Event kit — retry");
    const out = await answerBlock(env, id, "fu_sequoia_taylor", { action: "RETRY" });
    expect(out.ok).toBe(true);
    expect((await lane("anthropic")).paused_until).toBeNull();
    const c = await row(id);
    expect(c.state).toBe("OPEN");
    expect(c.work_attempts).toBe(0);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("'give it to somebody else' moves the seat, requeues it, and leaves them a note", async () => {
    const id = await blockedCard("Event kit — hand on");
    const other = (await env.WP_OS_DB.prepare("SELECT id FROM ai_employee WHERE id <> 'aie_parker' AND status = 'ACTIVE' LIMIT 1").first<{ id: string }>())!;
    const out = await answerBlock(env, id, "fu_sequoia_taylor", { action: "HAND_ON", choice: other.id });
    expect(out.ok).toBe(true);
    const c = await row(id);
    expect(c.owner_id).toBe(other.id);
    expect(c.state).toBe("OPEN");
    expect(c.work_attempts).toBe(0);
    const note = await env.WP_OS_DB.prepare("SELECT body FROM work_card_note WHERE work_card_id = ?1").bind(id).first<{ body: string }>();
    expect(note?.body).toMatch(/moved to you from Parker/);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("refuses a hand-on to nobody, rather than silently doing nothing", async () => {
    const id = await blockedCard("Event kit — hand on to nobody");
    const out = await answerBlock(env, id, "fu_sequoia_taylor", { action: "HAND_ON", choice: "aie_not_employed" });
    expect(out.ok).toBe(false);
    expect((await row(id)).state, "a refused door leaves the block exactly as it was").toBe("BLOCKED");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });
});

describe("nothing left to try is its own block", () => {
  it("everything switched off says so, and does not blame the employee", async () => {
    const id = await card("Event kit — no lanes at all");
    const runner = refusedRunner(id, "provider_disabled:no_enabled_providers", "prov_openrouter");
    await sweepOnce(env, new Date(NOW.getTime() + 60_000), { general: runner });
    await sweepOnce(env, new Date(NOW.getTime() + 120_000), { general: runner });
    const c = await row(id);
    expect(c.state).toBe("BLOCKED");
    expect(c.block_reason).toBe("no_lane_could_take_the_work");
    expect(String(c.block_stopped)).toMatch(/every model the firm can use is switched off or unavailable/);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });
});

/**
 * THE SPEND LEVER IS NOT A LANE (1 Oct 2026). Parker's November Room failed three times on
 * `free_only_cannot_serve_protected_work` — the firm's own setting declining to pay — and the card
 * said "Parker tried three times and could not get this done", offering an answer to type. No
 * answer could have helped; moving the lever to Moderate was the fix, and the card never said so.
 */
/**
 * A RUN FROM AN EARLIER TICK IS NOT THE LANE BEHIND THIS FAILURE (9 Oct 2026, topbarz card).
 *
 * At 19:38 the reply-intent reader was PREFLIGHT_BLOCKED under Free only, failed open to CONTINUE,
 * and the Mac rebuild was queued — that tick PROGRESSED. At 21:42 the Mac job was abandoned (it went
 * quiet), and the sweep wrote "held back by the spend setting — this work needs a paid model" with
 * "of 2", because it read the 19:38 run. The failure was the Mac, not the lever.
 */
describe("a run from an earlier tick", () => {
  it("does not name the spend setting for a Mac job that went quiet, and keeps every go", async () => {
    const id = await card("Change voting.topbarz.xyz", "aie_porter");
    const tick = new Date(NOW.getTime() + 2 * 3_600_000);
    // The fail-open reader's run, two hours before the tick that failed.
    await recordRefusedRun(
      id,
      "free_only_no_free_model_available:the lever is set to FREE_ONLY and no free model is available and adequate for this call",
      "prov_anthropic",
      new Date(tick.getTime() - 2 * 3_600_000),
    );
    const quiet = "the Mac took this job and went quiet for 11 minutes; it is closed rather than offered again";
    const out = await sweepOnce(env, tick, {
      general: async () => ({ finished: false, blocked: false, detail: quiet, steps: [{ action: "failed", detail: quiet }] }),
    });
    expect(out.outcome).toBe("FAILED");
    const c = await row(id);
    expect(c.state).toBe("IN_PROGRESS");
    expect(String(c.work_last_failure)).not.toMatch(/spend setting|Free only|paid model/);
    expect(String(c.work_last_failure)).toMatch(new RegExp(`^Attempt 1 of ${MAX_WORK_ATTEMPTS}\\b`));
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });
});

describe("the spend setting stopped it", () => {
  const FREE_ONLY =
    "DISCOVER: sponsor discovery search failed: free_only_cannot_serve_protected_work:this call is marked 'search' and needs a paid model, " +
    "and the lever is set to FREE_ONLY. Purpose: Parker: Room sponsor research. It has been stopped rather than quietly given a weaker model. " +
    "Move the lever to MODERATE to let it run.";

  it("is read as its own kind, not repeated three times, and not blamed on a lane", () => {
    const f = readLaneFailure(FREE_ONLY);
    expect(f.kind).toBe("LEVER");
    expect(f.transient).toBe(false);
    expect(attemptsAllowedFor(f, MAX_WORK_ATTEMPTS)).toBe(2);
    expect(readLaneFailure("free_only_no_free_model_available:the lever is set to FREE_ONLY").kind).toBe("LEVER");
  });

  it("the block names the setting, offers the doors that touch it, and passes the plain-language standard", () => {
    const b = describeBlock("a_lane_refused_the_work", { trying: "Parker: build the November 2026 Room packet", employee: "Parker", laneKind: "LEVER", vendorWords: "free_only_cannot_serve_protected_work" });
    expect(b.stopped).toMatch(/spend setting is on Free only/);
    expect(b.stopped).not.toMatch(/lane|free_only/i);
    expect(b.needed).toMatch(/Moderate/);
    expect(b.actions.map((a) => a.key)).toEqual(["RETRY", "HAND_ON", "DROP"]);
    expect(blockProblems(b)).toEqual([]);
  });

  it("through the sweep: the card stops on attempt two with the setting named, never 'tried three times'", async () => {
    const id = await card("Parker: build the November 2026 Room packet");
    const runner = refusedRunner(id, FREE_ONLY);
    await sweepOnce(env, new Date(NOW.getTime() + 60_000), { general: runner });
    expect(String((await row(id)).work_last_failure)).toMatch(/Attempt 1 of 2 was held back by the spend setting/);
    await sweepOnce(env, new Date(NOW.getTime() + 120_000), { general: runner });
    const c = await row(id);
    expect(c.state).toBe("BLOCKED");
    expect(c.block_reason).toBe("a_lane_refused_the_work");
    expect(String(c.block_stopped)).toMatch(/spend setting is on Free only/);
    expect(String(c.block_stopped)).not.toMatch(/tried three times/);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });
});

/*
 * A SEAT THAT DID NOT ANSWER IS NOT HER SPEND DECISION (26 Oct 2026). Wynn's TLC brand batch wc_dd3481d8… stopped
 * on `free_only_cannot_serve_protected_work` and Sequoia was emailed STUCK and asked to move the spend setting —
 * while the firm's Mac seat, declared "web_search", had only gone quiet for a few minutes (two seat runs ABANDONED
 * unclaimed; checking in again by 14:16). A seat that is the firm's, can do the work and was seen recently makes
 * the card WAIT and retry on it; only a firm with no such seat is asked about the setting.
 */
describe("a quiet seat at Free only is a wait, not a spend question", () => {
  const FREE_ONLY_SEARCH =
    "free_only_cannot_serve_protected_work:this call is marked 'search' and needs a paid model, and the lever is set to FREE_ONLY. " +
    "Purpose: Wynn: TLC brand batch. No subscription seat is available and no free lane may carry this content, so nothing at $0 could take it. " +
    "Move the lever to MODERATE to let a paid model run it.";
  const T0 = new Date("2026-10-26T14:07:00.000Z");

  async function seatSeen(at: Date, capabilities: string[]): Promise<void> {
    await env.WP_OS_DB.prepare(
      `INSERT INTO subscription_seat_device (seat, device_id, hostname, agent_version, last_seen_at, capabilities_json, first_seen_at)
       VALUES ('codex', 'dev_mac', 'Sequoias-Mac', 'test', ?1, ?2, ?1)`,
    )
      .bind(at.toISOString(), JSON.stringify(capabilities))
      .run();
  }
  async function clearSeats(): Promise<void> {
    await env.WP_OS_DB.prepare("DELETE FROM subscription_seat_device").run();
  }

  it("a search-capable seat seen four minutes ago (outside freshness): the card waits, nobody is asked, no attempt is spent", async () => {
    await clearSeats();
    await seatSeen(new Date(T0.getTime() - 4 * 60_000), ["web_search"]);
    const id = await card("Wynn: TLC brand batch W44", "aie_wynn");
    const runner = refusedRunner(id, FREE_ONLY_SEARCH, "prov_openrouter");
    const first = await sweepOnce(env, T0, { general: runner });
    expect(first.outcome).toBe("WAITING_ON_SEAT");
    // The second go that used to block the card and email Sequoia now waits too.
    await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(id).run();
    const second = await sweepOnce(env, new Date(T0.getTime() + 60_000), { general: runner });
    expect(second.outcome).toBe("WAITING_ON_SEAT");
    const c = await row(id);
    expect(c.state).not.toBe("BLOCKED");
    expect(c.block_who ?? null).toBeNull();
    expect(c.block_lane ?? null).toBeNull();
    expect(Number(c.work_attempts)).toBe(0);
    expect(String(c.waiting_for)).toMatch(/Waiting for the subscription seat/);
    expect(Date.parse(String(c.waiting_until))).toBeGreaterThan(T0.getTime() + 60_000);
    expect(String(c.lease_until)).toBe(String(c.waiting_until));
    // Not picked up again until the wait is over.
    const during = await sweepOnce(env, new Date(T0.getTime() + 120_000), { general: runner });
    expect(during.card?.id ?? null).not.toBe(id);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("a seat that cannot search is not a reason to wait on a search call: the spend setting is the question", async () => {
    await clearSeats();
    await seatSeen(new Date(T0.getTime() - 4 * 60_000), []);
    const id = await card("Wynn: TLC brand batch W45", "aie_wynn");
    const runner = refusedRunner(id, FREE_ONLY_SEARCH, "prov_openrouter");
    await sweepOnce(env, T0, { general: runner });
    await sweepOnce(env, new Date(T0.getTime() + 60_000), { general: runner });
    const c = await row(id);
    expect(c.state).toBe("BLOCKED");
    expect(c.block_lane).toBe("spend_lever");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("a seat silent for more than a day is genuinely absent: the spend setting is the question", async () => {
    await clearSeats();
    await seatSeen(new Date(T0.getTime() - 25 * 60 * 60_000), ["web_search"]);
    const id = await card("Wynn: TLC brand batch W46", "aie_wynn");
    const runner = refusedRunner(id, FREE_ONLY_SEARCH, "prov_openrouter");
    await sweepOnce(env, T0, { general: runner });
    await sweepOnce(env, new Date(T0.getTime() + 60_000), { general: runner });
    const c = await row(id);
    expect(c.state).toBe("BLOCKED");
    expect(c.block_lane).toBe("spend_lever");
    expect(c.block_who).toBe("SEQUOIA");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
    await clearSeats();
  });

  it("an AWAKE seat that answered too late is \"try later\": no attempt is spent however often, for a day from the first wait of this run, then a stop on who runs the seats, never a partner (6 Nov, 15 Nov 2026, wc_aa2d2450…, wc_bd8b68cb…)", async () => {
    await clearSeats();
    await env.WP_OS_DB.prepare(
      `INSERT INTO subscription_seat_device (seat, device_id, hostname, agent_version, last_seen_at, capabilities_json, first_seen_at)
       VALUES ('claude_code', 'dev_mac', 'Sequoias-Mac', 'test', ?1, '[]', ?1)`,
    )
      .bind(new Date(T0.getTime() - 60_000).toISOString())
      .run();
    const NO_ANSWER =
      "provider_failure:subscription_seat_unavailable:the Claude Code seat was awake but returned nothing within 78 seconds, " +
      "so the run moved on to a lane that answers over the network.";
    const id = await card("Walker: West Peek Productions this month (2099-01)", "aie_walker");
    await env.WP_OS_DB.prepare("UPDATE work_card SET kind = 'PRODUCTIONS_MONTHLY' WHERE id = ?1").bind(id).run();
    // wc_bd8b68cb's shape: the card had already waited on the seat many times in an EARLIER run (the old bound counted those).
    for (let k = 0; k < SEAT_NO_ANSWER_WAITS + 2; k++) {
      await env.WP_OS_DB.prepare("INSERT INTO event_record (id, event_type, actor_type, actor_id, object_type, object_id, firm_scope, payload_json, created_at) VALUES (?1, 'work_card.waiting_for_seat', 'system', 'work_sweep', 'work_card', ?2, 'west-peek', '{}', '2000-01-01T00:00:00.000Z')")
        .bind(`evt_old_wait_${k}_${id}`, id).run();
    }
    const runner = refusedRunner(id, NO_ANSWER, "prov_claude_code");
    const productions = async () => ({ ...(await runner()), progressed: false });
    let at = T0;
    for (let k = 0; k < SEAT_NO_ANSWER_WAITS + 3; k++) {
      await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(id).run();
      expect((await sweepOnce(env, at, { productions })).outcome, `timeout ${k + 1} is a wait`).toBe("WAITING_ON_SEAT");
      at = new Date(at.getTime() + 11 * 60_000);
    }
    let c = await row(id);
    expect(Number(c.work_attempts), "no attempt is spent on a seat that did not answer").toBe(0);
    expect(c.state).not.toBe("BLOCKED");
    expect(String(c.waiting_for)).toMatch(/Waiting for the subscription seat/);
    expect(c.work_last_failure).not.toMatch(/did not get anywhere/);
    // Still waiting most of a day after the first wait.
    await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(id).run();
    expect((await sweepOnce(env, new Date(T0.getTime() + 23 * 3_600_000), { productions })).outcome).toBe("WAITING_ON_SEAT");
    // A day after the first wait of this run: counted, then a stop addressed to who runs the seats, not Scooter.
    at = new Date(T0.getTime() + 24 * 3_600_000 + 60_000);
    let last = "";
    for (let k = 0; k < MAX_WORK_ATTEMPTS && last !== "BLOCKED"; k++) {
      await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(id).run();
      last = (await sweepOnce(env, at, { productions })).outcome;
      at = new Date(at.getTime() + 6 * 60_000);
    }
    c = await row(id);
    expect(c.state).toBe("BLOCKED");
    expect(c.block_who, "a seat that never answered is not the partner's to clear").toBe("ENGINEER");
    const mailed = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND event_type = 'deliverable.emailed_to_partner'").bind(id).first<{ n: number }>();
    expect(Number(mailed?.n), "no partner is emailed").toBe(0);
    const told = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM notification WHERE object_id = ?1 AND firm_user_id = 'fu_scooter_taylor'").bind(id).first<{ n: number }>().catch(() => ({ n: 0 }));
    expect(Number(told?.n), "and nothing lands on Scooter's desk").toBe(0);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
    await clearSeats();
  });

  it("a hold written while an attempt is already running wins: the attempt is not counted, the card is not blocked, and the sweep leaves it until the hold ends (15 Nov 2026, wc_bd8b68cb)", async () => {
    await clearSeats();
    const id = await card("Walker: a card held mid-run", "aie_parker");
    await env.WP_OS_DB.prepare("UPDATE work_card SET work_attempts = ?2 WHERE id = ?1").bind(id, MAX_WORK_ATTEMPTS - 1).run();
    const hold = new Date(T0.getTime() + 30 * 60_000).toISOString();
    // The last attempt is in flight when the hold is written; then it fails.
    const runner = async () => {
      await env.WP_OS_DB.prepare("UPDATE work_card SET waiting_until = ?2 WHERE id = ?1").bind(id, hold).run();
      return { finished: false, blocked: false, detail: "the model returned nothing usable", steps: [{ action: "failed", detail: "the model returned nothing usable" }] };
    };
    // Only this card is waiting, so the tick claims it.
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id <> ?1 AND state IN ('OPEN', 'IN_PROGRESS')").bind(id).run();
    const first = await sweepOnce(env, T0, { general: runner });
    expect(first.card?.id, "the attempt that was in flight is this card's").toBe(id);
    let c = await row(id);
    expect(c.state, "the in-flight attempt does not block the held card").not.toBe("BLOCKED");
    expect(Number(c.work_attempts), "and is not counted").toBe(MAX_WORK_ATTEMPTS - 1);
    expect(String(c.lease_until), "the hold keeps the card out of the sweep until it ends").toBe(hold);
    // A later tick before the hold ends does not claim it.
    const during = await sweepOnce(env, new Date(T0.getTime() + 10 * 60_000), { general: async () => ({ finished: false, blocked: false, detail: "not this card", steps: [] }) });
    expect(during.card?.id ?? null).not.toBe(id);
    c = await row(id);
    expect(c.state).not.toBe("BLOCKED");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("a seat skipped because its last check-in was just outside the freshness window is the same wait: the attempt is handed back, for a day at most (28 Dec 2026)", async () => {
    await clearSeats();
    const device = (at: Date): DeviceRow => ({ seat: "claude_code", device_id: "dev_mac", hostname: "Test-Mac", agent_version: "test", last_seen_at: new Date(at.getTime() - 130_000).toISOString(), exhausted_until: null, exhausted_reason: null, capabilities_json: "[]" } as DeviceRow);
    // The reason is the router's own, never a copy of it, so a reworded reason fails here.
    const stale = seatVerdict("claude_code", [device(T0)], T0);
    expect(stale.available).toBe(false);
    const STALE = `provider_failure:subscription_seat_unavailable:${stale.reason}`;
    expect(isSeatTrouble(STALE)).toBe(true);
    expect(isSeatTrouble(stale.reason), "the words alone, without the router's code, are not a seat failure").toBe(false);
    // Out of usage, or no machine ever checked in: not this wait.
    const spent = seatVerdict("claude_code", [{ ...device(T0), last_seen_at: T0.toISOString(), exhausted_until: new Date(T0.getTime() + 3_600_000).toISOString() }], T0);
    expect(isSeatNoAnswer(`provider_failure:subscription_seat_unavailable:${spent.reason}`)).toBe(false);
    expect(isSeatNoAnswer(`provider_failure:subscription_seat_unavailable:${seatVerdict("claude_code", [], T0).reason}`)).toBe(false);

    const id = await card("Parker: a seat that had just gone quiet", "aie_parker");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id <> ?1 AND state IN ('OPEN', 'IN_PROGRESS')").bind(id).run();
    const runner = refusedRunner(id, STALE, "prov_claude_code");
    for (let k = 0; k < MAX_WORK_ATTEMPTS + 1; k++) {
      await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(id).run();
      expect((await sweepOnce(env, new Date(T0.getTime() + k * 11 * 60_000), { general: runner })).outcome, `try ${k + 1} is a wait`).toBe("WAITING_ON_SEAT");
      expect(Number((await row(id)).work_attempts), "no attempt is spent").toBe(0);
    }
    // A day after the first wait the tries count again, and the card stops.
    let last = "";
    for (let k = 0; k < MAX_WORK_ATTEMPTS && last !== "BLOCKED"; k++) {
      await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(id).run();
      last = (await sweepOnce(env, new Date(T0.getTime() + 24 * 3_600_000 + (1 + k * 6) * 60_000), { general: runner })).outcome;
    }
    const c = await row(id);
    expect(c.state).toBe("BLOCKED");
    expect(c.block_who).toBe("ENGINEER");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("isSeatNoAnswer reads only the router's own no-answer close, not any seat failure", () => {
    expect(isSeatNoAnswer("provider_failure:subscription_seat_unavailable:the Codex CLI seat was awake but returned nothing within 2 minutes")).toBe(true);
    expect(isSeatNoAnswer("subscription_seat_unavailable:this run was closed while it was waiting")).toBe(true);
    expect(isSeatNoAnswer("subscription_seat_failed:Claude Code: usage limit reached")).toBe(false);
    expect(isSeatNoAnswer("the Claude Code seat was awake but returned nothing")).toBe(false);
    expect(isSeatNoAnswer(null)).toBe(false);
  });

  it("IMPORTANT work waiting for a seat is ALWAYS a wait — even with no seat seen for a day: never BLOCKED on her, never a STUCK email (26 Oct 2026)", async () => {
    await clearSeats();
    await seatSeen(new Date(T0.getTime() - 25 * 60 * 60_000), ["web_search"]);
    const SEAT_WAIT =
      "seat_wait_important_work:this is important work (Claude Code seat, then Codex; never a free lane) and neither seat is free right now. " +
      "Purpose: Wynn: TLC brand batch. It waits for a seat and tries again by itself; nothing is asked of anyone.";
    const id = await card("Wynn: TLC brand batch W47", "aie_wynn");
    const runner = refusedRunner(id, SEAT_WAIT, "prov_claude_code");
    for (const [k, at] of [T0, new Date(T0.getTime() + 60_000), new Date(T0.getTime() + 120_000)].entries()) {
      if (k > 0) await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(id).run();
      expect((await sweepOnce(env, at, { general: runner })).outcome).toBe("WAITING_ON_SEAT");
    }
    const c = await row(id);
    expect(c.state).not.toBe("BLOCKED");
    expect(c.block_who ?? null).toBeNull();
    expect(c.block_lane ?? null).toBeNull();
    expect(Number(c.work_attempts)).toBe(0);
    expect(String(c.waiting_for)).toMatch(/never a free lane/);
    const stuck = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND event_type LIKE '%block%'").bind(id).first<{ n: number }>();
    expect(stuck!.n, "no block, so no STUCK email").toBe(0);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
    await clearSeats();
  });
});

describe("her route order, as the one table (shared/ai/modelOrder.json through seatOrder.ts; 26 Oct, 6 Nov and 13 Nov 2026)", () => {
  it("the run log re-ranks a duty kind's lanes: twice failed running rests a lane for a day, the free lane that last completed goes first, a spent quota is not a failure", async () => {
    const { rerankFromLog, isWaitNotFailure, dutyKindOf } = await import("../src/shared/ai/seatOrder");
    const now = new Date("2026-11-13T12:00:00Z");
    const ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
    const chain = ["free/a", "free/b", "free/c", "codex/seat", "claude/seat"];
    const isFree = (l: string) => l.startsWith("free/");
    const key = (l: string) => l;
    // No log: the table's order stands.
    expect(rerankFromLog(chain, key, isFree, [], now).chain).toEqual(chain);
    // One failure is not two: nothing rests.
    expect(rerankFromLog(chain, key, isFree, [{ lane: "free/a", ok: false, at: ago(1) }], now).chain).toEqual(chain);
    // Twice running: the kind moves to the NEXT FREE lane, not up to Codex.
    const twice = [{ lane: "free/a", ok: false, at: ago(1) }, { lane: "free/a", ok: false, at: ago(2) }];
    expect(rerankFromLog(chain, key, isFree, twice, now)).toMatchObject({ chain: ["free/b", "free/c", "codex/seat", "claude/seat"], rested: ["free/a"] });
    // A completion between two failures is not "twice running".
    expect(rerankFromLog(chain, key, isFree, [{ lane: "free/a", ok: false, at: ago(1) }, { lane: "free/a", ok: true, at: ago(2) }, { lane: "free/a", ok: false, at: ago(3) }], now).rested).toEqual([]);
    // Every free lane failed twice running: only then does the kind move up to Codex.
    const allFree = ["free/a", "free/b", "free/c"].flatMap((lane) => [{ lane, ok: false, at: ago(1) }, { lane, ok: false, at: ago(2) }]);
    expect(rerankFromLog(chain, key, isFree, allFree, now).chain).toEqual(["codex/seat", "claude/seat"]);
    // A seat that failed twice running rests too, and the job moves up a rung by itself.
    expect(rerankFromLog(chain, key, isFree, [{ lane: "codex/seat", ok: false, at: ago(1) }, { lane: "codex/seat", ok: false, at: ago(3) }], now).chain).toEqual(["free/a", "free/b", "free/c", "claude/seat"]);
    // A free lane whose LAST TWO tries failed never leads again by itself: after its day out it stands behind the seats
    // (still reachable if they fail), and one completed run puts it back in front.
    const isSeat = (l: string) => l.endsWith("/seat");
    const old = twice.map((a) => ({ ...a, at: ago(30) }));
    expect(rerankFromLog(chain, key, isFree, old, now, isSeat)).toMatchObject({ chain: ["free/b", "free/c", "codex/seat", "claude/seat", "free/a"], rested: [], behindSeats: ["free/a"] });
    expect(rerankFromLog(chain, key, isFree, [{ lane: "free/a", ok: true, at: ago(26) }, ...old], now, isSeat).chain).toEqual(chain);
    expect(rerankFromLog(["free/a"], key, isFree, old, now, isSeat).chain, "with no seat in the chain it is still tried").toEqual(["free/a"]);
    // An answer the duty's own floor refused is judged work: ONE is enough to move on for a day, and it is no completion.
    expect(rerankFromLog(chain, key, isFree, [{ lane: "free/a", ok: false, missedFloor: true, at: ago(1) }], now, isSeat)).toMatchObject({ chain: ["free/b", "free/c", "codex/seat", "claude/seat"], rested: ["free/a"] });
    expect(rerankFromLog(chain, key, isFree, [{ lane: "free/a", ok: false, missedFloor: true, at: ago(30) }], now, isSeat).chain).toEqual(chain);
    // Work a partner asked for starts on the route with the best record at this kind; equal records keep the table's
    // order, so the free lanes lead until something has done better, and then they are the fallback.
    const record = [{ lane: "claude/seat", ok: true, at: ago(2) }, { lane: "claude/seat", ok: true, at: ago(50) }, { lane: "codex/seat", ok: true, at: ago(26) }, { lane: "free/a", ok: false, at: ago(60) }];
    expect(rerankFromLog(chain, key, isFree, record, now, isSeat, true).chain).toEqual(["claude/seat", "codex/seat", "free/a", "free/b", "free/c"]);
    expect(rerankFromLog(chain, key, isFree, record, now, isSeat).chain, "other work keeps the table's order").toEqual(chain);
    expect(rerankFromLog(chain, key, isFree, [], now, isSeat, true).chain, "no record yet: the table's order").toEqual(chain);
    // Without knowing the seats, the day out simply ends.
    expect(rerankFromLog(chain, key, isFree, twice.map((a) => ({ ...a, at: ago(30) })), now).chain).toEqual(chain);
    // Resting everything would leave nothing: the table's order stands rather than no route at all.
    const only = ["claude/seat"];
    expect(rerankFromLog(only, key, isFree, [{ lane: "claude/seat", ok: false, at: ago(1) }, { lane: "claude/seat", ok: false, at: ago(2) }], now).chain).toEqual(only);
    // Memory: the free lane that LAST completed this kind is tried first; a seat never moves ahead of its row.
    const remembered = rerankFromLog(chain, key, isFree, [{ lane: "claude/seat", ok: true, at: ago(1) }, { lane: "free/c", ok: true, at: ago(2) }, { lane: "free/b", ok: true, at: ago(5) }, { lane: "free/b", ok: true, at: ago(6) }], now);
    expect(remembered.chain).toEqual(["free/c", "free/b", "free/a", "codex/seat", "claude/seat"]);
    expect(remembered.remembered).toBe("free/c");
    // What is a wait and what is a failure.
    for (const wait of ["RATE_LIMITED: provider_http_429:quota", "You exceeded your current quota", "codex has run out of usage and said: usage limit reached", "SEAT_ASLEEP: subscription_seat_unavailable:her Mac last checked in 14 hours ago", "credential_missing:google"]) expect(isWaitNotFailure(wait), wait).toBe(true);
    // The free search lane's stop means every route inside it was tried and none answered: always a failure of the
    // search, whatever its routes said, so two of them running take the lane off the front of that duty.
    expect(isWaitNotFailure("free_search_named_stop:Couldn't research X: Gemini search grounding: a: provider_http_429:quota; Brave search: today's 20 Brave queries are used up")).toBe(false);
    expect(isWaitNotFailure("free_search_named_stop:Couldn't research X: Gemini search grounding: a: provider_http_404:no longer available; b: provider_http_429:quota; Brave search: BRAVE_SEARCH_API_KEY is not set")).toBe(false);
    expect(isWaitNotFailure("free_search_named_stop:Couldn't research X: Gemini search grounding: a: provider_http_429:quota; Brave search: no free writer answered (m0: provider_http_429:quota; m1: cited none of the fetched pages, so its answer cannot be shown to come from them)")).toBe(false);
    for (const failure of ["verifier_rejected:the answer cites no page", "provider_malformed_response", "truncated_reply:256 tokens", "PROVIDER_ERROR: provider_http_503:upstream unavailable", ""]) expect(isWaitNotFailure(failure), failure).toBe(false);
    expect(dutyKindOf('Porter working "Unclear email: a made-up subject" (step 2)')).toBe("Porter working");
    expect(dutyKindOf("Walker: West Peek Productions hire search")).toBe("Walker: West Peek Productions hire search");
  });

  it("model plan draft 3: each kind's Worker order, the LP row has no unmasked free lane, and LP data is decided first", async () => {
    const { MODEL_ORDER, orderSeats, orderFreeLanes, ladderFor, workClassOf, seatLed, workerSkips, kindLanes, planLanes, SEAT_NOT_IN_KIND } = await import("../src/shared/ai/seatOrder");
    // The plan's lanes, first → last, as the chain list holds them (her backup lanes included; off by default below).
    expect(planLanes("HIGH_STAKES").map((l) => l.lane)).toEqual(["claude_seat", "claude_api", "agy_claude", "agy_gemini", "codex_seat"]);
    expect(planLanes("HARD_INTERNAL").map((l) => l.lane)).toEqual(["claude_seat", "codex_seat", "agy_claude", "agy_gemini", "claude_api"]);
    expect(planLanes("READING").map((l) => l.lane)).toEqual(["gemini_free", "workers_ai_cf2", "workers_ai_main", "openrouter_free", "agy_gemini", "claude_seat", "claude_api"]);
    // Her ruling 18 Dec 2026: West Peek's Claude seat, then its API credit, then her accounts, for every seat-led kind.
    expect(planLanes("BULK_WRITING").map((l) => l.lane)).toEqual(["gemini_free", "openrouter_free", "agy_gemini", "claude_seat", "claude_api"]);
    expect(planLanes("LP").map((l) => l.lane)).toEqual(["claude_seat", "claude_api", "codex_seat", "agy_gemini", "gemini_free", "workers_ai_main", "openrouter_free"]);
    // Her backup accounts (agy, Codex) are off by default (10 Dec 2026): no kind runs on them.
    for (const k of ["HIGH_STAKES", "HARD_INTERNAL", "READING", "BULK_WRITING", "FIRST_READ", "LP"] as const) {
      expect(kindLanes(k).map((l) => l.lane).filter((l) => /^agy_|^codex_/.test(l)), k).toEqual([]);
    }
    // What the Worker can reach of each.
    expect(MODEL_ORDER.HIGH_STAKES).toEqual({ seats: ["claude_code"], free: "NEVER", freeLanes: [] });
    expect(MODEL_ORDER.HARD_INTERNAL).toEqual({ seats: ["claude_code"], free: "NEVER", freeLanes: [] });
    expect(MODEL_ORDER.READING).toEqual({ seats: ["claude_code"], free: "FIRST", freeLanes: ["google_free", "workers_ai", "openrouter_free"] });
    expect(MODEL_ORDER.BULK_WRITING).toEqual({ seats: ["claude_code"], free: "FIRST", freeLanes: ["google_free", "openrouter_free"] });
    // THE FENCE'S ROW: no unmasked free lane, ever (its free lanes run only in runAi's masked pass).
    expect(MODEL_ORDER.LP).toEqual({ seats: ["claude_code"], free: "NEVER", freeLanes: [] });
    expect([seatLed("HIGH_STAKES"), seatLed("HARD_INTERNAL"), seatLed("LP"), seatLed("READING"), seatLed("BULK_WRITING")]).toEqual([true, true, true, false, false]);
    // With her backup switch off there is no agy lane to skip; the capped API lane is a named hook.
    expect(workerSkips("HIGH_STAKES").map((x) => x.lane)).toEqual(["claude_api"]);
    expect(workerSkips("READING").map((x) => x.lane)).toEqual(["workers_ai_cf2", "claude_api"]);

    const both = [{ seat: "claude_code", available: true, reason: "claude awake" }, { seat: "codex", available: true, reason: "codex awake" }];
    // Codex is her backup account: off by default, so it takes no part in any kind.
    for (const k of ["HIGH_STAKES", "HARD_INTERNAL", "LP"] as const) {
      const ordered = orderSeats(both, k);
      expect(ordered.map((v) => [v.seat, v.available]), k).toEqual([["claude_code", true], ["codex", false]]);
      expect(ordered[1]!.reason).toBe(SEAT_NOT_IN_KIND);
    }
    const reading = orderSeats(both, "READING");
    expect(reading.map((v) => [v.seat, v.available])).toEqual([["claude_code", true], ["codex", false]]);
    expect(reading[1]!.reason).toBe(SEAT_NOT_IN_KIND);

    const free = ["openrouter_free", "some_other_free", "workers_ai", "google_free"];
    expect(orderFreeLanes(free, "READING", (k) => k)).toEqual(["google_free", "workers_ai", "openrouter_free", "some_other_free"]);
    expect(orderFreeLanes(free, "BULK_WRITING", (k) => k)).toEqual(["google_free", "openrouter_free", "some_other_free", "workers_ai"]);
    for (const k of ["HIGH_STAKES", "HARD_INTERNAL", "LP"] as const) expect(orderFreeLanes(free, k, (x) => x)).toEqual([]);

    const lanes = { free: ["gemini", "openrouter"], seats: ["codex", "claude"], behind: ["rest"] };
    expect(ladderFor("READING", { ...lanes, behindIsFree: false })).toEqual(["gemini", "openrouter", "codex", "claude", "rest"]);
    expect(ladderFor("BULK_WRITING", { ...lanes, behindIsFree: true })).toEqual(["gemini", "openrouter", "rest", "codex", "claude"]);
    // A seat-led kind drops a free lane even if a caller hands one in.
    for (const k of ["HIGH_STAKES", "HARD_INTERNAL", "LP"] as const) expect(ladderFor(k, { ...lanes, behindIsFree: true })).toEqual(["codex", "claude", "rest"]);

    // LP data is decided first and fails closed: no marker and no named kind moves it out of the LP row.
    expect(workClassOf({ publicModelApproved: false })).toBe("LP");
    expect(workClassOf({ publicModelApproved: true, confidential: true })).toBe("LP");
    for (const important of [true, false]) for (const seatFirst of [true, false]) for (const kind of ["READING", "BULK_WRITING", "HARD_INTERNAL", null]) {
      expect(workClassOf({ publicModelApproved: false, important, seatFirst, kind })).toBe("LP");
    }
    // Not LP data: the caller's kind, else important → 1, seatFirst → 4, anything else → 3.
    expect(workClassOf({ publicModelApproved: true, important: true, seatFirst: true, kind: "BULK_WRITING" })).toBe("BULK_WRITING");
    expect(workClassOf({ publicModelApproved: true, kind: "LP" })).toBe("READING");
    expect(workClassOf({ publicModelApproved: true, important: true })).toBe("HIGH_STAKES");
    expect(workClassOf({ publicModelApproved: true, seatFirst: true })).toBe("BULK_WRITING");
    expect(workClassOf({ publicModelApproved: true, interpretation: true })).toBe("READING");
    expect(workClassOf({ publicModelApproved: true })).toBe("READING");
  });
});

describe("a floor miss is read back from the record (13 Nov 2026)", () => {
  it("the lane that completed a run whose answer the duty's floor refused counts as a miss, not a completion; an untouched run still counts", async () => {
    const { dutyKindAttempts, markFloorMiss } = await import("../src/worker/ai/laneHealth");
    const at = new Date("2026-11-17T15:05:00.000Z");
    const run = async (id: string, minutesAgo: number) => {
      await env.WP_OS_DB.prepare(
        `INSERT INTO ai_run (id, purpose, actor_type, actor_id, sensitivity, privacy_mode, cost_mode, provider_id, model, status, input_hash, trace_id, firm_scope, created_at, task_kind)
         VALUES (?1, 'Example duty: a made-up search', 'SYSTEM', 'work_sweep', 'PUBLIC', 'STANDARD', 'NORMAL', 'prov_free_search', 'free-search/grounded', 'COMPLETED', 'h', ?1, 'west-peek', ?2, 'search')`,
      ).bind(id, new Date(at.getTime() - minutesAgo * 60_000).toISOString()).run();
      await env.WP_OS_DB.prepare("INSERT INTO ai_run_routing (ai_run_id, attempts_json) VALUES (?1, ?2)")
        .bind(id, JSON.stringify([{ provider_key: "free_search", model: "free-search/grounded", outcome: "COMPLETED", lane: "free_search/free-search/grounded" }]))
        .run();
    };
    await run("air_fm_old", 20);
    await run("air_fm_new", 5);
    expect(await markFloorMiss(env, "air_fm_new")).toBe(true);
    expect(await markFloorMiss(env, null)).toBe(false);
    const attempts = await dutyKindAttempts(env, "west-peek", "Example duty: a made-up search", at);
    expect(attempts.map((a) => [a.ok, a.missedFloor === true])).toEqual([[false, true], [true, false]]);
  });
});

describe("a search no route could do is a named stop the same day, never 'put more credit on the account' and never a quiet wait (13 Nov 2026, wc_946f0b75…)", () => {
  // Walker's hire search, 10 Nov 2026, as the free search lane recorded it (trimmed).
  const GOOGLE_429 =
    "provider_http_429:You exceeded your current quota, please check your plan and billing details. For more information on this error, " +
    "head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit. RESOURCE_EXHAUSTED";
  const STOP =
    "provider_failure:free_search_named_stop:Couldn't research Walker: West Peek Productions hire search: Gemini search grounding: " +
    "gemini-2.5-flash: provider_http_404:This model models/gemini-2.5-flash is no longer available to new users.; " +
    `gemini-3.8-flash: ${GOOGLE_429}; Brave search: the writer cited none of the fetched pages`;

  it("reads the lane's named stop as a lane that is down (two goes, not three), Google's free-tier 429 as a rate limit, and neither as an empty account", () => {
    expect(readLaneFailure(STOP)).toMatchObject({ kind: "LANE_DOWN", transient: false });
    expect(readLaneFailure(`provider_failure:${GOOGLE_429}`).kind).toBe("RATE_LIMIT");
    expect(readLaneFailure("provider_failure:provider_http_429:You exceeded your current quota, please check your plan and billing details.").kind).toBe("CREDIT");
    expect(readLaneFailure("provider_failure:provider_http_400: Your credit balance is too low to access the Anthropic API.").kind).toBe("CREDIT");
  });

  const seat = (at: Date) =>
    env.WP_OS_DB.prepare(
      `INSERT INTO subscription_seat_device (seat, device_id, hostname, agent_version, last_seen_at, capabilities_json, first_seen_at)
       VALUES ('codex', 'dev_search_mac', 'Example-Mac', 'test', ?1, '["web_search"]', ?1)`,
    ).bind(at.toISOString()).run();

  it("through the sweep, no seat to wait for: the card WAITS for a research seat (never fails, nobody emailed), and only after a day stops by name on who runs the routes (owner, 14 Nov 2026)", async () => {
    await env.WP_OS_DB.prepare("DELETE FROM subscription_seat_device").run();
    const T0 = new Date("2026-11-10T15:01:00.000Z");
    const id = await card("Walker: West Peek Productions hire search (2026-W46)", "aie_walker");
    await env.WP_OS_DB.prepare("UPDATE work_card SET kind = 'PRODUCTIONS_HIRE_SEARCH' WHERE id = ?1").bind(id).run();
    const runner = refusedRunner(id, `the live search failed: ${STOP}`, "prov_free_search");
    const first = await sweepOnce(env, T0, { productionsHire: runner });
    expect(first.outcome, "a search no route could do is a wait, not a counted attempt").toBe("WAITING_ON_SEAT");
    let c = await row(id);
    expect(Number(c.work_attempts)).toBe(0);
    expect(c.state).not.toBe("BLOCKED");
    expect(String(c.waiting_for)).toMatch(/Waiting for a research seat/);
    expect(String(c.work_last_failure)).not.toMatch(/run out of credit|too much at once/);
    expect(new Date(String(c.waiting_until)).getTime() - T0.getTime(), "a cheap sweep retry, not a model polling").toBeLessThanOrEqual(30 * 60_000);
    // Still waiting most of a day later, with no attempt spent.
    await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(id).run();
    expect((await sweepOnce(env, new Date(T0.getTime() + 23 * 3_600_000), { productionsHire: runner })).outcome).toBe("WAITING_ON_SEAT");
    expect(Number((await row(id)).work_attempts)).toBe(0);
    // A day after the first wait: the hard cap. Counted, then a named stop on who runs the routes.
    let at = new Date(T0.getTime() + 24 * 3_600_000 + 60_000);
    for (const want of ["FAILED", "BLOCKED"]) {
      await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(id).run();
      expect((await sweepOnce(env, at, { productionsHire: runner })).outcome).toBe(want);
      at = new Date(at.getTime() + 6 * 60_000);
    }
    c = await row(id);
    expect(c.state).toBe("BLOCKED");
    expect(c.block_reason).toBe("a_lane_refused_the_work");
    expect(c.block_who, "Scooter cannot repair a search route; the stop names who runs them").toBe("SEQUOIA");
    expect(String(c.block_needed ?? c.next_action ?? "")).not.toMatch(/credit/);
    const mailed = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND event_type = 'deliverable.emailed_to_partner'").bind(id).first<{ n: number }>();
    expect(Number(mailed?.n), "no partner is emailed about the wait").toBe(0);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("through the sweep, a seat that can search checked in: the card waits for it TEN MINUTES at a time, as long as it takes up to a day, never spending an attempt", async () => {
    const T0 = new Date("2026-11-10T15:01:00.000Z");
    await env.WP_OS_DB.prepare("DELETE FROM subscription_seat_device").run();
    await seat(new Date(T0.getTime() - 5 * 60_000));
    await clearChiefTurns();
    const id = await card("Walker: West Peek Productions hire search (2026-W47)", "aie_walker");
    await env.WP_OS_DB.prepare("UPDATE work_card SET kind = 'PRODUCTIONS_HIRE_SEARCH' WHERE id = ?1").bind(id).run();
    const runner = refusedRunner(id, `the live search failed: ${STOP}`, "prov_free_search");
    let at = T0;
    // More waits than the old bound of SEAT_NO_ANSWER_WAITS: research keeps waiting for its seat.
    for (let k = 0; k < SEAT_NO_ANSWER_WAITS + 3; k++) {
      await env.WP_OS_DB.prepare("UPDATE subscription_seat_device SET last_seen_at = ?1").bind(new Date(at.getTime() - 60_000).toISOString()).run();
      await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(id).run();
      expect((await sweepOnce(env, at, { productionsHire: runner })).outcome).toBe("WAITING_ON_SEAT");
      const c = await row(id);
      expect(String(c.waiting_for)).toMatch(/Waiting for a research seat/);
      expect(new Date(String(c.waiting_until)).getTime() - at.getTime(), "minutes, not an hour").toBeLessThanOrEqual(15 * 60_000);
      expect(Number(c.work_attempts)).toBe(0);
      at = new Date(at.getTime() + 11 * 60_000);
    }
    expect((await row(id)).state).not.toBe("BLOCKED");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
    await env.WP_OS_DB.prepare("DELETE FROM subscription_seat_device").run();
  });
});

/*
 * A SPENT PLAN WAITS FOR ITS RESET, NOT 10 MINUTES (coordinator ruling 9 Dec 2026). wc_1d6a2b09 was re-queued every 10
 * minutes for 36 hours (192 tries) against seats whose plans were spent. With every seat that could serve out of usage,
 * the card sleeps until the earliest known reset; a real answer on a seat wakes it at once.
 */
describe("a card whose seats are all spent sleeps until the reset", () => {
  const SEAT_WAIT = "seat_wait_important_work:this is real LP data (the LP row: Claude Code seat, then Codex, then free lanes on masked text only) and neither seat is free right now. Purpose: Preston working.";
  // Real time, so "the wake moved waiting_until to now" can never pass only because the clock passed the reset.
  const T0 = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  beforeEach(clearChiefTurns);
  async function spent(seat: string, untilHours: number): Promise<void> {
    await env.WP_OS_DB.prepare(
      `INSERT INTO subscription_seat_device (seat, device_id, hostname, agent_version, last_seen_at, capabilities_json, first_seen_at, exhausted_until, exhausted_reason)
       VALUES (?1, 'dev_jobs', 'jobs', 'test', ?2, '[]', ?2, ?3, 'usage limit reached')`,
    )
      .bind(seat, T0.toISOString(), new Date(T0.getTime() + untilHours * 3_600_000).toISOString())
      .run();
  }

  it("waits until the earliest reset, is not picked up in between, and a seat's real answer wakes it", async () => {
    await env.WP_OS_DB.prepare("DELETE FROM subscription_seat_device").run();
    await spent("claude_code", 40);
    await spent("codex", 30);
    const id = await card("Preston: Fund I first-close readiness", "aie_preston");
    const runner = refusedRunner(id, SEAT_WAIT, "prov_anthropic");
    expect((await sweepOnce(env, T0, { general: runner })).outcome).toBe("WAITING_ON_SEAT");
    const c = await row(id);
    const reset = T0.getTime() + 30 * 3_600_000;
    expect(Date.parse(String(c.waiting_until)), "sleeps until codex's reset, the earliest").toBe(reset);
    expect(String(c.waiting_for)).toMatch(/Waiting for the subscription seat/);
    expect(Number(c.work_attempts)).toBe(0);
    // Ten minutes and five hours later: not tried again (it used to be every 10 minutes).
    for (const mins of [11, 300]) {
      const later = await sweepOnce(env, new Date(T0.getTime() + mins * 60_000), { general: runner });
      expect(later.card?.id ?? null, `not retried at +${mins} min`).not.toBe(id);
    }
    // A seat answers (any machine): the card's wait ends now, and the next sweep works it.
    await clearSeatExhaustion(env, "codex");
    expect(Date.parse(String((await row(id)).waiting_until))).toBeLessThanOrEqual(Date.now());
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("work that is not LP keeps the 10-minute retry with every seat spent, so its free fallback after the wait limit still reaches it", async () => {
    await env.WP_OS_DB.prepare("DELETE FROM subscription_seat_device").run();
    await spent("claude_code", 40);
    await spent("codex", 30);
    const id = await card("Preston: a partner memo", "aie_preston");
    const notLp = "seat_wait_important_work:this is HIGH_STAKES work (Claude Code seat, then Codex seat) and no seat it may use is free right now. Purpose: Preston working.";
    expect((await sweepOnce(env, T0, { general: refusedRunner(id, notLp, "prov_anthropic") })).outcome).toBe("WAITING_ON_SEAT");
    expect(Date.parse(String((await row(id)).waiting_until))).toBe(T0.getTime() + 10 * 60_000);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("a seat that comes back within 10 minutes keeps the 10-minute retry", async () => {
    await env.WP_OS_DB.prepare("DELETE FROM subscription_seat_device").run();
    await spent("claude_code", 0.05);
    const id = await card("Preston: a short wait", "aie_preston");
    expect((await sweepOnce(env, T0, { general: refusedRunner(id, SEAT_WAIT, "prov_anthropic") })).outcome).toBe("WAITING_ON_SEAT");
    expect(Date.parse(String((await row(id)).waiting_until))).toBe(T0.getTime() + 10 * 60_000);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });
});
