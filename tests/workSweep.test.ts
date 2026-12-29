import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { MAX_WORK_ATTEMPTS, claimNextCard, settleAbandonedCards, sweepIdentity, sweepOnce, sweepTick, type SweepCard } from "../src/worker/services/workSweep";
import { openPartnerSession } from "../src/worker/services/partnerSession";
import { runDueJobs } from "../src/worker/services/jobs";
import { STEPS_PER_TICK } from "../src/shared/work/employeeLoop";
import { blockCard } from "../src/worker/services/blocks";
import { OUR_SIDE_NEEDED } from "../src/shared/work/blocks";

/**
 * The sweep that works the cards employees own — proven without a model.
 *
 * WHAT THE OPERATOR SAW, 14 Sep 2026: four cards owned by Wyatt "in progress" since 9 Sep with
 * nothing behind them; a rejected deck that told Preston nothing; a cron tick killed at 10 ms of
 * CPU four jobs deep. Each assertion below is one of those, made impossible.
 */

let t: TestDb;
let env: Env;
const NOW = new Date("2026-09-14T12:00:00.000Z");

async function card(title: string, owner = "aie_wyatt"): Promise<string> {
  const c = await createWorkCardInternal(env, sweepIdentity(), {
    title,
    description: "test",
    owner_type: "AI",
    owner_id: owner,
    firm_scope: "west-peek",
  });
  return c.id;
}

async function state(id: string): Promise<{ state: string; next_action: string | null; work_attempts: number; lease_until: string | null }> {
  return (await env.WP_OS_DB.prepare("SELECT state, next_action, work_attempts, lease_until FROM work_card WHERE id = ?1").bind(id).first())!;
}

async function notices(cardId: string): Promise<Array<{ title: string; severity: string }>> {
  return (
    await env.WP_OS_DB.prepare("SELECT title, severity FROM notification WHERE object_type = 'work_card' AND object_id = ?1 ORDER BY created_at")
      .bind(cardId)
      .all<{ title: string; severity: string }>()
  ).results ?? [];
}

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
});

afterAll(async () => {
  await disposeTestDb(t);
});

describe("assignment causes work", () => {
  it("claims the OLDEST waiting AI-owned card, marks it in progress, and counts the attempt", async () => {
    const first = await card("First card");
    const second = await card("Second card");
    const claimed = await claimNextCard(env, NOW);
    expect(claimed?.id).toBe(first);
    expect(claimed?.work_attempts).toBe(1);
    const s = await state(first);
    expect(s.state).toBe("IN_PROGRESS");
    expect(s.lease_until).not.toBeNull();
    // The lease is the lock: the same card is not handed out twice while it is held.
    const again = await claimNextCard(env, NOW);
    expect(again?.id).toBe(second);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id IN (?1, ?2)").bind(first, second).run();
  });

  it("a card the employee finishes goes DONE and both partners are told where to look", async () => {
    const id = await card("Deck: Sensori");
    const out = await sweepOnce(env, NOW, {
      general: async (e, _ctx, cardId) => {
        await e.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE', next_action = NULL WHERE id = ?1").bind(cardId).run();
        return { finished: true, blocked: false, detail: "Real company, fits the thesis; opened at the top of the funnel.", steps: [{ action: "done", detail: "Real company, fits the thesis; opened at the top of the funnel." }] };
      },
    });
    expect(out.outcome).toBe("DONE");
    expect((await state(id)).state).toBe("DONE");
    expect((await state(id)).lease_until).toBeNull();
    const n = await notices(id);
    expect(n.length).toBeGreaterThanOrEqual(1);
    expect(n[0]!.title).toMatch(/Wyatt finished "Deck: Sensori"/);
    expect(n[0]!.title).toMatch(/check it on Work/);
  });

  it("a card the employee cannot finish goes BLOCKED with the question, and the partners are told", async () => {
    const id = await card("Deal flow: Helios Grid");
    const out = await sweepOnce(env, NOW, {
      // 0173: a card cannot reach BLOCKED by raw UPDATE any more — the trigger refuses a block
      // that does not say what stopped it and how to clear it. The loop goes through `blockCard`.
      general: async (e, _ctx, cardId) => {
        await blockCard(e, { id: cardId, title: "Deal flow: Helios Grid", firm_scope: "west-peek", owner_id: "aie_wyatt" }, {
          reason: "a_question_for_you",
          trying: "Deal flow: Helios Grid",
          employee: "Wyatt",
          detail: "Is a $2M pre-seed inside the mandate?",
        });
        return { finished: false, blocked: true, detail: "Is a $2M pre-seed inside the mandate?", steps: [{ action: "blocked", detail: "Is a $2M pre-seed inside the mandate?" }] };
      },
    });
    expect(out.outcome).toBe("BLOCKED");
    const n = await notices(id);
    expect(n[0]!.title).toMatch(/Wyatt is blocked on/);
    expect(n[0]!.severity).toBe("WARNING");
    // WHAT SHE READS: a plain sentence, the assignment in her words, and what would clear it.
    const blocked = await state(id);
    expect(blocked.next_action).toMatch(/Wyatt needs something from you/);
    expect(blocked.next_action).toMatch(/Is a \$2M pre-seed inside the mandate\?/);
    expect(blocked.next_action).not.toMatch(/work_card|next_action|BLOCKED/);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("a run that took its steps and ran out is PROGRESSED, costs no attempt, and the next tick continues the same card", async () => {
    const id = await card("Deal flow: Helios Grid");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'IN_PROGRESS', work_steps = 5 WHERE id = ?1").bind(id).run();
    let askedFor: number | null = null;
    const out = await sweepOnce(env, NOW, {
      general: async (_e, _ctx, _cardId, options) => {
        askedFor = options.maxSteps;
        return { finished: false, blocked: false, detail: "Searched …", steps: [{ action: "search", detail: "Searched …" }, { action: "note", detail: "nothing live" }] };
      },
    });
    expect(askedFor, "the sweep asks for a few steps per tick, not the whole run").toBe(STEPS_PER_TICK);
    expect(out.outcome).toBe("PROGRESSED");
    expect(out.summary).toMatch(/The next tick continues it/);
    const s = await state(id);
    expect(s.state).toBe("IN_PROGRESS");
    expect(s.work_attempts, "an invocation that did its work is not an attempt lost").toBe(0);
    expect(s.lease_until).toBeNull();
    const steps = (await env.WP_OS_DB.prepare("SELECT work_steps FROM work_card WHERE id = ?1").bind(id).first<{ work_steps: number }>())!.work_steps;
    expect(steps, "a continued card keeps its step count; only a reopened (OPEN) card starts again").toBe(5);
    const again = await claimNextCard(env, new Date(NOW.getTime() + 60_000));
    expect(again?.id).toBe(id);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED', lease_until = NULL WHERE id = ?1").bind(id).run();
  });

  it("a card a person reopens starts its step allowance again", async () => {
    const id = await card("Reopened");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'OPEN', work_steps = 8 WHERE id = ?1").bind(id).run();
    const claimed = await claimNextCard(env, NOW);
    expect(claimed?.id).toBe(id);
    const steps = (await env.WP_OS_DB.prepare("SELECT work_steps FROM work_card WHERE id = ?1").bind(id).first<{ work_steps: number }>())!.work_steps;
    expect(steps).toBe(0);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED', lease_until = NULL WHERE id = ?1").bind(id).run();
  });

  it("three failed attempts end in BLOCKED with the failure on the card, never a fourth retry", async () => {
    const id = await card("Find accelerators in Texas");
    const failing = async () => ({ finished: false, blocked: false, detail: "provider returned 429", steps: [{ action: "failed", detail: "provider returned 429" }] });
    for (let i = 1; i < MAX_WORK_ATTEMPTS; i++) {
      const out = await sweepOnce(env, new Date(NOW.getTime() + i * 60_000), { general: failing });
      expect(out.outcome).toBe("FAILED");
      expect(out.status, "an attempt that needs another go is not a failed run").toBe("SUCCEEDED");
      expect(out.summary).toMatch(/will be tried again/);
      expect((await state(id)).state).toBe("IN_PROGRESS");
    }
    const last = await sweepOnce(env, new Date(NOW.getTime() + MAX_WORK_ATTEMPTS * 60_000), { general: failing });
    expect(last.outcome).toBe("BLOCKED");
    const s = await state(id);
    expect(s.state).toBe("BLOCKED");
    // THE PARTNER'S SENTENCE CARRIES NO MACHINE DETAIL (0173). The failure itself is kept, on the
    // card's own record where an engineer looks, and not in the line she reads.
    expect(s.next_action).toMatch(/Wyatt tried three times and could not get this done/);
    expect(s.next_action).toMatch(/Find accelerators in Texas/);
    expect(s.next_action).not.toMatch(/provider returned 429/);
    const found = (await env.WP_OS_DB.prepare("SELECT description FROM work_card WHERE id = ?1").bind(id).first<{ description: string | null }>())!;
    expect(found.description).toMatch(/provider returned 429/);
    // And it is not picked up again.
    const next = await sweepOnce(env, new Date(NOW.getTime() + 10 * 60_000), { general: failing });
    expect(next.card?.id).not.toBe(id);
  });

  it("a third attempt killed mid-run (lease expired, cap reached, still IN_PROGRESS) is settled BLOCKED on the next sweep, filed as ours with the last failure kept", async () => {
    const id = await card("Deal flow: Helios Grid (killed)");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'IN_PROGRESS', work_attempts = ?2, lease_until = ?3 WHERE id = ?1")
      .bind(id, MAX_WORK_ATTEMPTS, new Date(NOW.getTime() - 60_000).toISOString())
      .run();
    /*
     * AND WHAT THE LAST ATTEMPT SAID IS CARRIED (18 Sep 2026). This used to assert only the
     * catalogue's generic sentence; the card already holds `work_last_failure`, written on every
     * failed attempt and phrased for a partner, and blocking without it throws away the only
     * material saying what actually happened. Rewritten stricter: the sentence AND the failure.
     */
    await env.WP_OS_DB.prepare("UPDATE work_card SET work_last_failure = ?2 WHERE id = ?1")
      .bind(id, "Attempt 3 of 3 was refused by the Anthropic lane — the account behind it has run out of credit.")
      .run();
    const settled = await settleAbandonedCards(env, NOW);
    expect(settled.map((c) => c.id)).toContain(id);
    const s = await state(id);
    expect(s.state).toBe("BLOCKED");
    expect(s.lease_until).toBeNull();
    expect(s.next_action).toMatch(/used every attempt on this and it stopped without reporting/);
    const stored = await env.WP_OS_DB.prepare("SELECT block_needed, block_stopped, block_who, block_raw FROM work_card WHERE id = ?1")
      .bind(id)
      .first<{ block_needed: string; block_stopped: string; block_who: string; block_raw: string }>();
    // Ours to fix (25 Dec 2026): the reader is told nothing is needed, and the engineer keeps the failure.
    expect(stored!.block_who).toBe("ENGINEER");
    expect(stored!.block_needed).toBe(OUR_SIDE_NEEDED);
    expect(stored!.block_raw).toContain("run out of credit");
    // …and the one-sentence standard still holds on the sentence itself.
    expect(stored!.block_stopped.match(/[.!?]\s+[A-Z]/)).toBeNull();
    expect((await notices(id))[0]!.title).toMatch(/is blocked on/);
    // A card whose lease is still held is a run in flight, not abandoned.
    const live = await card("Still running");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'IN_PROGRESS', work_attempts = ?2, lease_until = ?3 WHERE id = ?1")
      .bind(live, MAX_WORK_ATTEMPTS, new Date(NOW.getTime() + 60_000).toISOString())
      .run();
    expect((await settleAbandonedCards(env, NOW)).map((c) => c.id)).not.toContain(live);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(live).run();
  });

  it("a DECK_REWORK card is worked by the deck runner, not the four-move loop", async () => {
    const id = await card("Rebuild the LP deck as v12", "aie_preston");
    await env.WP_OS_DB.prepare("UPDATE work_card SET kind = 'DECK_REWORK' WHERE id = ?1").bind(id).run();
    let generalCalled = false;
    let deckCalled = false;
    const out = await sweepOnce(env, new Date(NOW.getTime() + 20 * 60_000), {
      general: async () => { generalCalled = true; return { finished: true, blocked: false, detail: "", steps: [] }; },
      deckRework: async (e, c) => {
        deckCalled = true;
        await e.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = ?1").bind(c.id).run();
        return { finished: true, blocked: false, detail: "v12 is proposed on Fund strategy" };
      },
    });
    expect(deckCalled).toBe(true);
    expect(generalCalled).toBe(false);
    expect(out.outcome).toBe("DONE");
  });

  it("a slow attempt keeps its lease while it works: the next tick does not claim it again mid-search (wc_bd8b68cb, 14 Nov 2026)", async () => {
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE state IN ('OPEN','IN_PROGRESS','BLOCKED')").run();
    const id = await card("A month that searches for longer than one lease");
    let firstLease = "";
    let reclaimed: string | null | undefined;
    const out = await sweepOnce(
      env,
      NOW,
      {
        general: async () => {
          firstLease = (await state(id)).lease_until!;
          // Still working: wait until the lease has moved on (or give up after 30 s, which is the failure).
          for (const until = Date.now() + 30_000; Date.now() < until && (await state(id)).lease_until === firstLease;) await new Promise((r) => setTimeout(r, 10));
          // The next tick arrives just after the lease the claim was given, while this attempt is still searching.
          const next = await claimNextCard(env, new Date(new Date(firstLease).getTime() + 1));
          reclaimed = next?.id ?? null;
          return { finished: true, blocked: false, detail: "done after a long search", steps: [{ action: "note", detail: "done" }] };
        },
      },
      { leaseRenewMs: 20 },
    );
    expect(out.card?.id).toBe(id);
    expect(reclaimed, "the card was claimed again while its first attempt was still working").not.toBe(id);
    const after = await state(id);
    expect(after.work_attempts, "one attempt, not a restart").toBe(1);
    expect(after.lease_until, "the lease is released when the attempt ends, and no renewal outlives it").toBeNull();
  });

  it("with nothing waiting the sweep says so and touches nothing", async () => {
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE state IN ('OPEN','IN_PROGRESS','BLOCKED')").run();
    const out = await sweepOnce(env, NOW);
    expect(out.outcome).toBe("NOTHING_WAITING");
    expect(out.card).toBeNull();
  });
});

describe("one job per tick", () => {
  it("seeds the sweep ACTIVE every five minutes and puts the deck rebuild back to on-request", async () => {
    const sweep = await env.WP_OS_DB.prepare("SELECT status, schedule_kind, interval_minutes FROM scheduled_job WHERE job_key = 'employee_work_sweep'").first<{ status: string; schedule_kind: string; interval_minutes: number }>();
    expect(sweep).toMatchObject({ status: "ACTIVE", schedule_kind: "INTERVAL", interval_minutes: 5 });
    // "On request" used to be spelled PAUSED-with-a-note; since 0169 it is a schedule kind of its
    // own with no clock, and the row is ACTIVE because there is no timer to pause.
    const deck = await env.WP_OS_DB.prepare("SELECT status, schedule_kind, next_run_at FROM scheduled_job WHERE job_key = 'deck_rebuild'").first<{ status: string; schedule_kind: string; next_run_at: string | null }>();
    expect(deck).toMatchObject({ status: "ACTIVE", schedule_kind: "ON_REQUEST", next_run_at: null });
  });

  it("runs only the single most overdue job on a scheduled tick, leaving the rest for the next tick", async () => {
    await env.WP_OS_DB.prepare("UPDATE scheduled_job SET status = 'PAUSED'").run();
    const at = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
    for (const [id, key, due] of [["sj_t_a", "t_a", at(30)], ["sj_t_b", "t_b", at(10)], ["sj_t_c", "t_c", at(20)]] as const) {
      await env.WP_OS_DB.prepare(
        `INSERT INTO scheduled_job (id, job_key, name, kind, schedule_kind, interval_minutes, target_kind, task_class, budget_usd, data_class, status, created_by, firm_scope, next_run_at)
         VALUES (?1, ?2, ?2, 'INTELLIGENCE', 'INTERVAL', 60, 'SYSTEM', 'OPERATIONS', 0, 'INTERNAL', 'ACTIVE', 'test', 'west-peek', ?3)`,
      ).bind(id, key, due).run();
    }
    const results = await runDueJobs(env, NOW);
    /*
     * STRICTER SINCE 19 Sep 2026: the tick serves the morning brief BEFORE it picks a job, and says
     * so with a `_morning_brief` line whenever a brief was owed — so the job list is still exactly
     * one job, and the brief line, when present, must name a partner and land in a terminal state.
     * A tick that quietly built a brief, or that ran two jobs, both fail here.
     */
    const jobs = results.filter((r) => r.job_key !== "_morning_brief");
    expect(jobs.map((r) => r.job_key)).toEqual(["t_a"]);
    for (const b of results.filter((r) => r.job_key === "_morning_brief")) {
      expect(b.summary).toMatch(/^Morning brief for fu_/);
      expect(["READY", "FAILED"]).toContain(b.status);
    }
    const still = (await env.WP_OS_DB.prepare("SELECT job_key FROM scheduled_job WHERE status = 'ACTIVE' AND next_run_at <= ?1 ORDER BY next_run_at").bind(NOW.toISOString()).all<{ job_key: string }>()).results ?? [];
    expect(still.map((r) => r.job_key)).toEqual(["t_c", "t_b"]);
  });

});

describe("the employee sees what the firm already holds", () => {
  it("a card titled for a company carries the company record and its deck reading into the history", async () => {
    const { companyKnowledge } = await import("../src/worker/services/employeeWork");
    await env.WP_OS_DB.prepare(
      "INSERT INTO canonical_company (id, canonical_name, status, privacy_label, created_by, firm_scope, sector, one_liner) VALUES ('cc_sensori_t', 'Sensori', 'ACTIVE', 'INTERNAL', 'test', 'west-peek', 'Functional beverage / CPG', 'A 12oz functional non-alcoholic sparkling beverage.')",
    ).run();
    await env.WP_OS_DB.prepare(
      "INSERT INTO pending_deck (id, company_id, filename, object_key, bytes, state, applied_json, firm_scope, read_at) VALUES ('pdk_t', 'cc_sensori_t', 'Sensori Deck.eml', 'k', 1, 'READ', ?1, 'west-peek', '2026-08-24T02:01:20.265Z')",
    ).bind(JSON.stringify({ claims: ["61% of U.S. adults plan to drink less", "$4.2M ARR run-rate"], missing: ["Team bios"] })).run();
    const lines = await companyKnowledge(env, "Deck: Sensori Deck");
    expect(lines[0]).toMatch(/record for Sensori: sector Functional beverage/);
    expect(lines[1]).toMatch(/Their deck \(Sensori Deck\.eml, read 2026-08-24\) claims: 61% of U\.S\. adults/);
    expect(lines[2]).toMatch(/does not say: Team bios/);
    expect(await companyKnowledge(env, "Find accelerators in Texas")).toEqual([]);
  });

  it("a deck queued against the card itself is found even when no company was matched from the subject", async () => {
    const { companyKnowledge } = await import("../src/worker/services/employeeWork");
    const id = await card("Deck: Nobody Knows This One");
    await env.WP_OS_DB.prepare(
      "INSERT INTO pending_deck (id, company_id, work_card_id, filename, object_key, bytes, state, applied_json, firm_scope, read_at) VALUES ('pdk_t_card', NULL, ?1, 'Fwd deck.eml', 'k2', 1, 'READ', ?2, 'west-peek', '2026-09-14T02:01:20.265Z')",
    ).bind(id, JSON.stringify({ claims: ["Raising $1.5M pre-seed"], missing: [] })).run();
    const lines = await companyKnowledge(env, "Deck: Nobody Knows This One", id);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/Their deck \(Fwd deck\.eml, read 2026-09-14\) claims: Raising \$1\.5M/);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("a deck that could NOT be read is told to the employee as that fact, not as silence", async () => {
    const { companyKnowledge } = await import("../src/worker/services/employeeWork");
    const id = await card("Deck: Unreadable Co");
    await env.WP_OS_DB.prepare(
      "INSERT INTO pending_deck (id, company_id, work_card_id, filename, object_key, bytes, state, detail, firm_scope, read_at) VALUES ('pdk_t_failed', NULL, ?1, 'deck.eml', 'k3', 1, 'FAILED', 'the attachment is a .pptx, not a PDF', 'west-peek', '2026-09-14T02:01:20.265Z')",
    ).bind(id).run();
    const lines = await companyKnowledge(env, "Deck: Unreadable Co", id);
    expect(lines[0]).toMatch(/could NOT be read: the attachment is a \.pptx/);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("the sweep WAITS for a queued deck instead of working the card from an empty body, and the wait costs no attempt", async () => {
    const id = await card("Deck: Still Arriving");
    await env.WP_OS_DB.prepare(
      "INSERT INTO pending_deck (id, company_id, work_card_id, filename, object_key, bytes, state, firm_scope) VALUES ('pdk_t_pending', NULL, ?1, 'Still Arriving.eml', 'k4', 7000000, 'PENDING', 'west-peek')",
    ).bind(id).run();
    let worked = false;
    const out = await sweepOnce(env, new Date(NOW.getTime() + 30 * 60_000), {
      general: async () => { worked = true; return { finished: true, blocked: false, detail: "", steps: [] }; },
    });
    expect(out.outcome).toBe("WAITING_ON_DECK");
    expect(out.summary).toMatch(/waiting for its deck \(Still Arriving\.eml\) to be read/);
    expect(worked, "the employee must not be handed a deck card before the deck is read").toBe(false);
    const s = await state(id);
    expect(s.state).toBe("OPEN");
    expect(s.work_attempts).toBe(0);
    expect(s.lease_until, "parked until the reader has had a turn").not.toBeNull();
    // Once the reader is done the card is worked as normal on the next free tick.
    await env.WP_OS_DB.prepare("UPDATE pending_deck SET state = 'READ', applied_json = '{\"claims\":[\"x\"]}' WHERE id = 'pdk_t_pending'").run();
    const later = await sweepOnce(env, new Date(NOW.getTime() + 50 * 60_000), {
      general: async (e, _ctx, cardId) => {
        worked = true;
        await e.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = ?1").bind(cardId).run();
        return { finished: true, blocked: false, detail: "read it", steps: [] };
      },
    });
    expect(later.card?.id).toBe(id);
    expect(worked).toBe(true);
    expect((await state(id)).work_attempts).toBe(1);
  });
});

// ── Spending every attempt is a terminal state (18 Sep 2026) ──────────────────────────────────

/**
 * "Draft event kit: October workshop with Kirx Diaz" — `state = OPEN`, `work_attempts = 3`,
 * fourteen hours untouched, and it was the thing the owner most wanted that day.
 *
 * `claimNextCard` takes OPEN and IN_PROGRESS cards UNDER the ceiling, so nothing could pick it up;
 * it was not BLOCKED, so none of PR #94's machinery applied — no reason, no doors, no nag. On the
 * Work page it read as ordinary open work.
 *
 * Both routes into that state are reproduced here before they are proven closed.
 */
describe("a card that has spent every attempt", () => {
  async function spent(title: string, attempts = MAX_WORK_ATTEMPTS): Promise<string> {
    const id = await card(title);
    // Written with state IN_PROGRESS, which is legal: it is what every third claim writes.
    await env.WP_OS_DB.prepare(
      "UPDATE work_card SET state = 'IN_PROGRESS', work_attempts = ?2, lease_until = NULL, work_last_failure = ?3 WHERE id = ?1",
    )
      .bind(id, attempts, "Attempt 3 of 3 was refused by the Anthropic lane — the account behind it has run out of credit.")
      .run();
    return id;
  }

  it("is unclaimable — which is why it must never be left in a claimable state", async () => {
    const id = await spent("Draft event kit: October workshop with Kirx Diaz");
    // The premise, stated rather than assumed: at the ceiling the picker cannot see it, however
    // many times it is asked — and it is the ONLY claimable card on the board here.
    for (let i = 0; i < 3; i++) {
      const claimed = await claimNextCard(env, NOW);
      expect(claimed?.id, "a card at the ceiling is invisible to the picker").not.toBe(id);
      if (claimed) {
        await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(claimed.id).run();
      }
    }
    expect((await state(id)).state, "and it is still sitting there, untouched and unexplained").toBe("IN_PROGRESS");
  });

  it("is settled BLOCKED even with NO LEASE AT ALL — the shape the old query excluded", async () => {
    const id = await spent("Draft event kit: no lease left behind");
    /*
     * `releaseLease` nulls the lease in the sweep's `finally` on EVERY tick, so the ordinary dead
     * card has no lease. The old settler required `lease_until IS NOT NULL AND lease_until < now`,
     * which excluded exactly this row — it was written for a run killed so hard the `finally`
     * never ran, and the common case was never the uncommon one.
     */
    const settled = await settleAbandonedCards(env, NOW);
    expect(settled.map((c) => c.id)).toContain(id);
    const s = await state(id);
    expect(s.state).toBe("BLOCKED");
    const stored = await env.WP_OS_DB.prepare(
      "SELECT block_stopped, block_needed, block_who, block_raw, block_actions_json, block_nag_at FROM work_card WHERE id = ?1",
    )
      .bind(id)
      .first<{ block_stopped: string; block_needed: string; block_who: string; block_raw: string; block_actions_json: string; block_nag_at: string }>();
    // #94's machinery now applies to it: a reason, the doors, and a nag. Ours to fix, so no partner doors.
    expect(stored!.block_stopped).toContain("used every attempt");
    expect(stored!.block_needed).toBe(OUR_SIDE_NEEDED);
    expect(stored!.block_raw).toContain("run out of credit");
    expect(stored!.block_who).toBe("ENGINEER");
    expect(JSON.parse(stored!.block_actions_json).length).toBeGreaterThan(0);
    expect(stored!.block_actions_json).not.toMatch(/"(ANSWER|CHANGE|DROP)"/);
    expect(stored!.block_nag_at).not.toBeNull();
  });

  it("is settled BLOCKED from OPEN — the state the Kirx card was actually in", async () => {
    const id = await card("Draft event kit: sitting in OPEN at the ceiling");
    /*
     * WRITTEN PAST THE TRIGGER ON PURPOSE. Migration 0194 refuses this state, which is the point —
     * so the only way to reproduce the production row is to drop the guard for one statement and
     * put it straight back. Doing it any other way would be testing a state the database now
     * forbids by pretending it is reachable.
     */
    await env.WP_OS_DB.exec("DROP TRIGGER work_card_spent_attempts_cannot_be_open_update");
    try {
      await env.WP_OS_DB.prepare(
        "UPDATE work_card SET state = 'OPEN', work_attempts = ?2, lease_until = NULL, work_last_failure = ?3 WHERE id = ?1",
      )
        .bind(id, MAX_WORK_ATTEMPTS, "Attempt 3 of 3 had nowhere to send the work — every model is switched off or unavailable.")
        .run();
    } finally {
      await env.WP_OS_DB.exec(
        "CREATE TRIGGER IF NOT EXISTS work_card_spent_attempts_cannot_be_open_update BEFORE UPDATE ON work_card WHEN NEW.state = 'OPEN' BEGIN SELECT RAISE(ABORT, 'a card with no attempts left cannot be OPEN (0194)') WHERE COALESCE(NEW.work_attempts, 0) >= 3; END",
      );
    }

    const settled = await settleAbandonedCards(env, NOW);
    expect(settled.map((c) => c.id), "an OPEN card at the ceiling must be settled").toContain(id);
    const s = await state(id);
    expect(s.state).toBe("BLOCKED");
    expect(s.next_action).toMatch(/used every attempt/);
  });

  it("a card still being worked on its last attempt is LEFT ALONE", async () => {
    const id = await card("Being worked right now, on its third go");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'IN_PROGRESS', work_attempts = ?2, lease_until = ?3 WHERE id = ?1")
      .bind(id, MAX_WORK_ATTEMPTS, new Date(NOW.getTime() + 60_000).toISOString())
      .run();
    /*
     * THE ASYMMETRY THAT KEEPS THIS HONEST. IN_PROGRESS at the ceiling with a LIVE lease is a run
     * in flight, and blocking it out from under the run would be a worse bug than the one being
     * fixed. It is also why migration 0194 guards OPEN only: this exact row is legal.
     */
    expect((await settleAbandonedCards(env, NOW)).map((c) => c.id)).not.toContain(id);
    expect((await state(id)).state).toBe("IN_PROGRESS");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });

  it("CANNOT be written into OPEN at all — the database refuses it", async () => {
    const id = await spent("Draft event kit: the database says no");
    /*
     * The rule that makes the state unreachable rather than merely repaired. 0173's precedent: a
     * rule that lives only in a service is outrun by the next service.
     */
    await expect(
      env.WP_OS_DB.prepare("UPDATE work_card SET state = 'OPEN' WHERE id = ?1").bind(id).run(),
    ).rejects.toThrow();
    expect((await state(id)).state, "the refused write changed nothing").toBe("IN_PROGRESS");

    // …and the claim itself, which writes the very same ceiling, is untouched by the rule.
    const fresh = await card("A card with attempts to spare");
    const claimed = await claimNextCard(env, NOW);
    expect(claimed).not.toBeNull();
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id IN (?1, ?2)").bind(fresh, claimed!.id).run();
  });
});

/**
 * WHOSE TURN IT IS (28 Dec 2026). The queue was created_at alone: a partner's email waited behind every older batch
 * card, and URGENT meant nothing.
 */
describe("a partner's email goes before batch work, and batch work still gets its turn", () => {
  const WHEN = new Date("2026-12-28T12:00:00.000Z");
  const minutesOld = (m: number) => new Date(WHEN.getTime() - m * 60_000).toISOString();
  let db: TestDb;
  let e: Env;

  async function put(title: string, ageMinutes: number, o: { source?: "EMAIL" | "PAGE" | "SCHEDULE"; priority?: string } = {}): Promise<string> {
    const { id } = await createWorkCardInternal(e, sweepIdentity(), {
      title, description: "test", owner_type: "AI", owner_id: o.source ? "aie_wren" : "aie_wyatt", firm_scope: "west-peek",
    });
    await e.WP_OS_DB.prepare("UPDATE work_card SET created_at = ?2, priority = ?3 WHERE id = ?1").bind(id, minutesOld(ageMinutes), o.priority ?? "NORMAL").run();
    if (o.source) await openPartnerSession(e, { cardId: id, request: title, requestedBy: "partner@example.com", source: o.source, employeeId: "aie_wren" });
    return id;
  }
  /** Runners that finish a batch card or park a session, note who was worked, and move the clock `ms` per card. */
  function bench(ms = 0) {
    const worked: string[] = [];
    let at = 0;
    const general = async (_e: Env, _c: unknown, id: string) => {
      worked.push(id);
      at += ms;
      await e.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = ?1").bind(id).run();
      return { finished: true, blocked: false, detail: "done", steps: [] };
    };
    const partnerSession = async (_e: Env, card: SweepCard) => {
      worked.push(card.id);
      at += ms;
      return { finished: false, blocked: false, progressed: true, held: true, detail: "parked" };
    };
    return { worked, runners: { general, partnerSession } as never, clock: () => at };
  }

  beforeAll(async () => {
    db = await createTestDb();
    e = makeTestEnv(db.db);
  });
  afterAll(async () => {
    await disposeTestDb(db);
  });
  beforeEach(async () => {
    await e.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED', lease_until = NULL").run();
  });

  it("a newer partner email is claimed before 20 older batch cards; a scheduled or page session is not", async () => {
    const batch: string[] = [];
    for (let i = 0; i < 20; i++) batch.push(await put(`Batch ${i}`, 600 - i));
    await put("Daily work", 20, { source: "SCHEDULE" });
    await put("From the page", 15, { source: "PAGE" });
    const email = await put("A partner's email", 5, { source: "EMAIL" });
    expect((await claimNextCard(e, WHEN))?.id).toBe(email);
    // The email is leased now, so it is not due: the oldest batch card is next.
    expect((await claimNextCard(e, WHEN))?.id).toBe(batch[0]);
  });

  it("URGENT goes first among partner emails, then among the rest", async () => {
    const batch = await put("Batch", 600);
    const urgentBatch = await put("Urgent batch", 300, { priority: "URGENT" });
    const email = await put("Email", 50, { source: "EMAIL" });
    const urgentEmail = await put("Urgent email", 5, { source: "EMAIL", priority: "URGENT" });
    const order: Array<string | undefined> = [];
    for (let i = 0; i < 4; i++) order.push((await claimNextCard(e, WHEN))?.id);
    expect(order).toEqual([urgentEmail, email, urgentBatch, batch]);
  });

  it("a tick full of partner emails still works the oldest batch cards", async () => {
    const batch = [await put("Batch a", 600), await put("Batch b", 500), await put("Batch c", 400)];
    const emails: string[] = [];
    for (let i = 0; i < 8; i++) emails.push(await put(`Email ${i}`, 60 - i, { source: "EMAIL" }));
    const b = bench();
    await sweepTick(e, WHEN, b.runners, { clock: b.clock });
    expect(b.worked).toEqual([emails[0], batch[0], emails[1], batch[1], emails[2], batch[2]]);
  });

  it("an email that uses the whole tick does not cost the oldest card its turn; a long batch card still ends the tick", async () => {
    const oldest = await put("Oldest", 600);
    const second = await put("Second", 500);
    await put("Third", 400);
    const email = await put("Email", 5, { source: "EMAIL" });
    const long = bench(90_000);
    await sweepTick(e, WHEN, long.runners, { clock: long.clock });
    expect(long.worked).toEqual([email, oldest]);
    const alone = bench(90_000);
    await sweepTick(e, WHEN, alone.runners, { clock: alone.clock });
    expect(alone.worked).toEqual([second]);
  });
});
