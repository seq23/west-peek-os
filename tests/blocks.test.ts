import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { answerBlock, blockCard, blockOf, PARTNER_ANSWER_MAX, recordPartnerBack, resurfaceStaleBlocks } from "../src/worker/services/blocks";
import { partnerBackIn } from "../src/shared/work/partnerBackBy";
import { claimNextCard, sweepIdentity, sweepOnce } from "../src/worker/services/workSweep";
import { auditCatalogue, BLOCK_REASONS, describeBlock, plainLanguageProblems } from "../src/shared/work/blocks";

/**
 * A BLOCK SHE CAN CLEAR HERSELF (16 Sep 2026).
 *
 * Operator: "parker is blocked on an assignment i gave him and i dont understand what he is blocked
 * on and how to help him myself … the reasoning sounds too technical." This proves, without a model
 * and without a network, the four things that claim rests on:
 *
 *   1. every block the system can write says what was being done, what stopped it, what would clear
 *      it and who can provide that — in prose with no stack trace, error code, table name or
 *      internal stage name in it;
 *   2. a block that does NOT say those things cannot be written at all: the row is refused by the
 *      database, whoever wrote the UPDATE;
 *   3. THE ANSWER REACHES THE NEXT RUN. Block → she answers → the sweep claims the card again →
 *      the employee's prompt carries her words. An answer that is recorded and never read is worse
 *      than no button, so this is the test that matters;
 *   4. nothing stays stuck silently: an unanswered block rings again rather than ageing out.
 */

let t: TestDb;
let env: Env;
const NOW = new Date("2026-09-16T12:00:00.000Z");
const PARTNER = "fu_sequoia_taylor";

async function card(title: string, owner = "aie_parker"): Promise<{ id: string; title: string; firm_scope: string; owner_id: string }> {
  const c = await createWorkCardInternal(env, sweepIdentity(), {
    title,
    owner_type: "AI",
    owner_id: owner,
    priority: "NORMAL",
    firm_scope: "west-peek",
  });
  return { id: c.id, title, firm_scope: "west-peek", owner_id: owner };
}

async function row(id: string) {
  return (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Record<string, unknown>>())!;
}

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
});
afterAll(async () => { await disposeTestDb(t); });

describe("every block reads as one plain sentence", () => {
  it("the whole catalogue passes its own standard", () => {
    const audited = auditCatalogue();
    // HARD-FAIL ON AN EMPTY LOOP: a catalogue that shrank to nothing would otherwise pass here by
    // examining no items, which is the defect class this repo names as "runs but inert".
    expect(audited.length, "the catalogue must not be empty").toBe(BLOCK_REASONS.length);
    expect(audited.length).toBeGreaterThan(5);
    for (const a of audited) expect(a.problems, `${a.reason}: ${a.problems.join("; ")}`).toEqual([]);
  });

  it("says how many times a card was really tried, and states no count it was not given", () => {
    const facts = { trying: "Publish the page", employee: "Porter" };
    const stopped = (attempts?: number) => describeBlock("tried_and_could_not_finish", { ...facts, attempts }).stopped;
    expect(stopped(1)).toContain("tried once");
    expect(stopped(2)).toContain("tried twice");
    expect(stopped(3)).toContain("tried three times");
    expect(stopped(undefined)).not.toMatch(/tried|times|once|twice/);
  });

  it("refuses the sentences that were actually on cards before this", () => {
    // Every one of these is a real stored reason from this repo or from production.
    const real = [
      "DISCOVER: the judgement pass failed: the judgement was routed to the search model.",
      "asset_id null on evt_deck.",
      "The deck could not be rendered: TypeError: browser is undefined.",
      "This card is marked BLOG_HELP but carries no parsed request.",
      "runDeckRework() returned no document.",
      "The provider returned HTTP 429 and the run was retried.",
    ];
    for (const s of real) expect(plainLanguageProblems(s), s).not.toEqual([]);
    expect(plainLanguageProblems("Parker needs something from you before this can go any further.")).toEqual([]);
  });

  it("names who can clear it, and never asks her for something only an engineer can give", () => {
    const render = describeBlock("the_file_would_not_build", { trying: "Rebuild the deck", employee: "Preston" });
    expect(render.who).toBe("ENGINEER");
    expect(render.actions.map((a) => a.key)).toContain("ESCALATE");
    expect(render.actions.map((a) => a.key)).not.toContain("ANSWER");
    const question = describeBlock("a_question_for_you", { trying: "Deal flow", employee: "Wyatt", detail: "Is $2M pre-seed in the mandate?" });
    expect(question.who).toBe("SEQUOIA");
    expect(question.needed).toBe("Is $2M pre-seed in the mandate?");
  });
});

describe("a block with no reason cannot be written", () => {
  it("the database refuses it, whoever writes the UPDATE", async () => {
    const c = await card("A card that stops for no stated reason");
    await expect(
      env.WP_OS_DB.prepare("UPDATE work_card SET state = 'BLOCKED', next_action = 'it broke' WHERE id = ?1").bind(c.id).run(),
    ).rejects.toThrow(/a block must say what was being done/);
    expect((await row(c.id)).state).toBe("OPEN");
  });

  it("and a reason that is not fit to read is refused before it reaches the database", async () => {
    const c = await card("A card with an engineer's sentence on it");
    // The catalogue is the only way in, so this is proven by asking it for a reason it does not
    // have rather than by hand-rolling a bad one — which is the point.
    await expect(
      blockCard(env, c, { reason: "not_a_real_reason" as never, trying: c.title, employee: "Parker" }),
    ).rejects.toThrow();
    expect((await row(c.id)).state).toBe("OPEN");
  });
});

describe("the owner clears it herself", () => {
  it("BLOCK → SHE ANSWERS → THE EMPLOYEE'S NEXT RUN READS HER ANSWER", async () => {
    // One card in the queue, so "the sweep claimed THIS one" means what it says.
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE state IN ('OPEN','IN_PROGRESS')").run();
    const c = await card("Find out whether Helios Grid is still raising");
    await blockCard(env, c, {
      reason: "a_question_for_you",
      trying: c.title,
      employee: "Parker",
      detail: "Is a $2M pre-seed inside the mandate?",
    }, NOW);

    const blocked = await row(c.id);
    expect(blocked.state).toBe("BLOCKED");
    expect(blockOf(blocked as never)!.actions.map((a) => a.key)).toEqual(["ANSWER", "CHANGE", "DROP"]);
    // A blocked card is invisible to the sweep — which is exactly why an answer has to reopen it.
    expect(await claimNextCard(env, NOW)).toBeNull();

    const out = await answerBlock(env, c.id, PARTNER, { action: "ANSWER", text: "Yes — anything up to $3M is in the mandate." });
    expect(out.ok).toBe(true);
    expect(out.state).toBe("OPEN");

    const reopened = await row(c.id);
    expect(reopened.work_attempts, "a card she answered starts its attempts again").toBe(0);
    expect(reopened.block_answer).toMatch(/up to \$3M/);

    // AND THE EMPLOYEE ACTUALLY READS IT. The general loop re-reads unanswered notes on every step
    // and places them above the original brief; the prompt is the proof, not the row.
    let promptSeen = "";
    const swept = await sweepOnce(env, new Date(NOW.getTime() + 60_000), {
      general: async (e, _ctx, cardId) => {
        const notes = await e.WP_OS_DB.prepare("SELECT body FROM work_card_note WHERE work_card_id = ?1 AND acknowledged_at IS NULL")
          .bind(cardId)
          .all<{ body: string }>();
        promptSeen = (notes.results ?? []).map((n) => n.body).join("\n");
        return { finished: true, blocked: false, detail: "done", steps: [{ action: "done", detail: "done" }] };
      },
    });
    expect(swept.card?.id, "the sweep picks the answered card up again").toBe(c.id);
    expect(promptSeen, "her answer is in front of the employee on its next step").toMatch(/up to \$3M/);
  });

  it("a long answer is kept whole — the last item of her change list is still on the card", async () => {
    // 9 Oct 2026: Scooter's 1,317-character change list was cut at 1,000; the rebuild lost the FAQ
    // and "keep it in preview". Every item she wrote, the last one included, must survive.
    const c = await card("Change voting.topbarz.xyz: the entry page");
    await blockCard(env, c, { reason: "a_question_for_you", trying: c.title, employee: "Porter", detail: "Your word on the preview." }, NOW);
    const items = Array.from({ length: 14 }, (_, i) => `- Change number ${i + 1}: move the rules link, add the Instagram field, show the prize.`);
    const answer = `Hey Porter,\n\n${items.join("\n")}\n\nPlease keep the site in preview. Nothing should go live until I approve.`;
    expect(answer.length).toBeGreaterThan(1000);
    expect(answer.length).toBeLessThan(PARTNER_ANSWER_MAX);

    const out = await answerBlock(env, c.id, PARTNER, { action: "ANSWER", text: answer });
    expect(out.ok).toBe(true);
    const reopened = await row(c.id);
    expect(reopened.block_answer, "the answer the next run reads is the whole answer").toBe(answer);
    expect(reopened.block_answer).toMatch(/keep the site in preview/);
  });

  it("saying yes to a page grants the permission, not just the sentiment", async () => {
    const c = await card("Check whether Sensori still lists a VP of Sales");
    await blockCard(env, c, {
      reason: "permission_to_open_a_page",
      trying: c.title,
      employee: "Wyatt",
      url: "https://sensori.example/team",
    }, NOW);
    expect((await row(c.id)).allows_browser).toBe(0);

    const out = await answerBlock(env, c.id, PARTNER, { action: "ANSWER", choice: "allow_page" });
    expect(out.ok).toBe(true);
    const after = await row(c.id);
    expect(after.allows_browser, "yes means the page can be opened, with no second button anywhere").toBe(1);
    expect(after.state).toBe("OPEN");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(c.id).run();
  });

  it("dropping it needs a reason and keeps it — a decision not to act is a decision", async () => {
    const c = await card("Something not worth doing");
    await blockCard(env, c, { reason: "a_question_for_you", trying: c.title, employee: "Parker", detail: "Which month?" }, NOW);
    const refused = await answerBlock(env, c.id, PARTNER, { action: "DROP" });
    expect(refused.ok).toBe(false);
    expect((await row(c.id)).state).toBe("BLOCKED");

    const out = await answerBlock(env, c.id, PARTNER, { action: "DROP", text: "We are not running this series." });
    expect(out.ok).toBe(true);
    const after = await row(c.id);
    expect(after.state).toBe("CANCELLED");
    expect(after.description).toMatch(/not running this series/);
  });

  it("escalating does NOT clear the work — it changes who is being asked, and says so", async () => {
    const c = await card("Rebuild the deck");
    await blockCard(env, c, { reason: "the_file_would_not_build", trying: c.title, employee: "Preston" }, NOW);
    const out = await answerBlock(env, c.id, PARTNER, { action: "ESCALATE", text: "The PDF never comes out." });
    expect(out.ok).toBe(true);
    const after = await row(c.id);
    expect(after.state, "a block sent to an engineer is still a block").toBe("BLOCKED");
    expect(after.block_who).toBe("ENGINEER");
    expect(after.block_nag_at, "and it keeps ringing until they have fixed it").not.toBeNull();
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(c.id).run();
  });
});

/**
 * 0302 (owner, 13 Nov 2026): a partner answered a preview with "i will come back with edits this
 * weekend". The card takes him at his word: no reminder before the time he named has passed.
 */
describe("a partner who says when he will be back is not reminded before then (0302)", () => {
  it("reads only a first-person promise that names when, and lands on the working morning after it, Central time", () => {
    const FRI = new Date("2026-11-13T15:30:00.000Z"); // Friday 9:30 AM CT
    const said = partnerBackIn("looks great --a few edits but overall this is great, let's keep building\nwhat we can. i will come back with edits this weekend.\n\nOn Fri, Nov 13, 2026 at 8:28 AM Porter wrote:\n> I will send the preview tomorrow.", FRI);
    expect(said?.back_at, "Monday 16 Nov, 8:00 AM CT").toBe("2026-11-16T14:00:00.000Z");
    expect(said?.words).toBe("i will come back with edits this weekend.");
    expect(partnerBackIn("I'll get back to you tomorrow.", FRI)?.back_at, "the morning after tomorrow").toBe("2026-11-15T14:00:00.000Z");
    expect(partnerBackIn("We will send the photos Tuesday.", FRI)?.back_at).toBe("2026-11-18T14:00:00.000Z");
    // In summer the same morning is 13:00 UTC.
    expect(partnerBackIn("I will review this weekend.", new Date("2026-07-10T15:00:00.000Z"))?.back_at).toBe("2026-07-13T13:00:00.000Z");
    for (const no of ["The launch is this weekend.", "Looks great, approved.", "I will come back with edits.", "> I will come back with edits this weekend."]) {
      expect(partnerBackIn(`ok\n${no}`, FRI), no).toBeNull();
    }
  });

  it("the block's reminder stays silent until that time has passed, then rings as it always did", async () => {
    await env.WP_OS_DB.prepare("UPDATE work_card SET block_nag_at = NULL WHERE state = 'BLOCKED'").run();
    const c = await card("A preview he will come back to");
    await blockCard(env, c, { reason: "a_question_for_you", trying: c.title, employee: "Porter", detail: "Your word on the preview." }, NOW);
    // NOW is Wednesday 16 Sep 2026, 7:00 AM CT. "this weekend" → Monday 21 Sep, 8:00 AM CT.
    const back = await recordPartnerBack(env, c.id, partnerBackIn("Looks great. I will come back with edits this weekend.", NOW), "Scooter");
    expect(back?.back_at).toBe("2026-09-21T13:00:00.000Z");
    expect(String((await env.WP_OS_DB.prepare("SELECT description FROM work_card WHERE id = ?1").bind(c.id).first<{ description: string }>())?.description)).toContain("I will come back with edits this weekend.");
    for (const hours of [26, 50, 98, 120]) {
      expect((await resurfaceStaleBlocks(env, new Date(NOW.getTime() + hours * 3_600_000))).map((r) => r.id), `${hours}h on: before Monday morning`).not.toContain(c.id);
    }
    expect((await row(c.id)).block_nags, "no reminder was counted").toBe(0);
    const after = await resurfaceStaleBlocks(env, new Date("2026-09-21T13:05:00.000Z"));
    expect(after.map((r) => r.id), "Monday 8:05 AM CT: the time he named has passed").toContain(c.id);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(c.id).run();
  });
});

describe("nothing stays stuck silently", () => {
  it("a recurring job's block is closed as replaced once a later run of the same job has opened (21 Nov 2026: closed, not only silenced)", async () => {
    await env.WP_OS_DB.prepare("UPDATE work_card SET block_nag_at = NULL WHERE state = 'BLOCKED'").run();
    const old = await card("Walker: West Peek Productions hire search (2026-W42)", "aie_walker");
    await env.WP_OS_DB.prepare("UPDATE work_card SET kind = 'PRODUCTIONS_HIRE_SEARCH', created_at = '2026-09-14T14:00:00.000Z' WHERE id = ?1").bind(old.id).run();
    await blockCard(env, old, { reason: "a_question_for_you", trying: old.title, employee: "Walker", detail: "Widen the search?" }, NOW);
    const later = new Date(NOW.getTime() + 50 * 3_600_000);
    expect((await resurfaceStaleBlocks(env, later)).map((r) => r.id), "still last week's only run: it rings").toContain(old.id);
    const next = await card("Walker: West Peek Productions hire search (2026-W43)", "aie_walker");
    await env.WP_OS_DB.prepare("UPDATE work_card SET kind = 'PRODUCTIONS_HIRE_SEARCH', state = 'DONE', created_at = '2026-09-21T14:00:00.000Z' WHERE id = ?1").bind(next.id).run();
    expect((await row(next.id)).created_by, "opened by the job, not a person").toMatch(/^system:/);
    expect((await resurfaceStaleBlocks(env, new Date(later.getTime() + 26 * 3_600_000))).map((r) => r.id), "a later run replaced it").not.toContain(old.id);
    expect((await row(old.id)).block_nags, "and nothing was counted").toBe(1);
    expect((await row(old.id)).state, "closed as replaced").toBe("CANCELLED");
    expect(String((await row(old.id)).description)).toContain(`closed as replaced by a later run (card ${next.id})`);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id IN (?1, ?2)").bind(old.id, next.id).run();
  });

  it("an unanswered block rings again about two days on, and keeps ringing on the cadence", async () => {
    await env.WP_OS_DB.prepare("UPDATE work_card SET block_nag_at = NULL WHERE state = 'BLOCKED'").run();
    const c = await card("Something nobody has looked at");
    await blockCard(env, c, { reason: "a_question_for_you", trying: c.title, employee: "Parker", detail: "Which month?" }, NOW);

    // Before two days: nothing rings (21 Nov 2026 cadence: about 2 days, then 7, then every 14).
    expect((await resurfaceStaleBlocks(env, new Date(NOW.getTime() + 26 * 3_600_000))).map((r) => r.id)).not.toContain(c.id);

    const later = new Date(NOW.getTime() + 50 * 3_600_000);
    const rung = await resurfaceStaleBlocks(env, later);
    expect(rung.map((r) => r.id)).toContain(c.id);
    expect((await row(c.id)).block_nags).toBe(1);
    const notices = await env.WP_OS_DB.prepare(
      "SELECT title, body FROM notification WHERE object_id = ?1 ORDER BY created_at DESC",
    ).bind(c.id).all<{ title: string; body: string }>();
    expect(notices.results![0]!.title).toMatch(/Still waiting on you/);
    // 0254 (R7/R8 for every kind): the reminder is the block's three parts, cleared by email — never "on the Work page".
    expect(notices.results![0]!.body).toMatch(/^Waiting on: .+[.?!] Why: .+[.?!] To clear it by email: .+[.?!]/s);
    expect(notices.results![0]!.body).not.toMatch(/Work page/);

    // Answered, it stops ringing.
    await answerBlock(env, c.id, PARTNER, { action: "ANSWER", text: "October." });
    expect((await resurfaceStaleBlocks(env, new Date(later.getTime() + 8 * 24 * 3_600_000))).map((r) => r.id)).not.toContain(c.id);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(c.id).run();
  });
});

/**
 * DROP AUTO-NOTIFIES THE REQUESTER (Fix 3, her explicit ask, 22 Sep 2026).
 *
 * Dropping a card only ever cancelled it — the partner who originally asked for the work, if there
 * was one, learned it was dropped by asking. One case (Scooter's) had to be hand-filed as a
 * `preview_approval` because nothing did this automatically. `answerBlock`'s DROP branch now files
 * one through the same lane every other partner-facing notice uses: PENDING, `lane_reason =
 * 'ASKED_FOR'`, never sent directly.
 */
describe("dropping a card tells whoever asked for it (Fix 3)", () => {
  async function cardAskedByEmail(title: string, requestedByEmail: string | null): Promise<{ id: string; firm_scope: string }> {
    const c = await card(title);
    if (requestedByEmail) {
      await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = ?2 WHERE id = ?1").bind(c.id, requestedByEmail).run();
    }
    await blockCard(env, c, { reason: "a_question_for_you", trying: c.title, employee: "Parker", detail: "Which month?" }, NOW);
    return { id: c.id, firm_scope: c.firm_scope };
  }

  it("files exactly one PENDING preview_approval, lane ASKED_FOR, when the card has a known requester", async () => {
    const c = await cardAskedByEmail("Asked for by email, then dropped", "scooter@westpeek.ventures");

    const before = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM preview_approval WHERE work_card_id = ?1").bind(c.id).first<{ n: number }>();
    expect(before!.n, "nothing should exist before the drop").toBe(0);

    const out = await answerBlock(env, c.id, PARTNER, { action: "DROP", text: "Not worth doing this quarter." });
    expect(out.ok).toBe(true);
    expect(out.state).toBe("CANCELLED");

    const filed = await env.WP_OS_DB
      .prepare("SELECT * FROM preview_approval WHERE work_card_id = ?1")
      .bind(c.id)
      .all<{ state: string; lane_reason: string; recipient: string; owner_firm_user_id: string; subject: string; body_text: string }>();
    const rows = filed.results ?? [];
    expect(rows, "dropping a card with a known requester must file exactly one notice").toHaveLength(1);
    expect(rows[0]!.state).toBe("PENDING");
    expect(rows[0]!.lane_reason).toBe("ASKED_FOR");
    expect(rows[0]!.recipient).toBe("scooter@westpeek.ventures");
    // Filed on the requester's own Home — Scooter's drop is Scooter's to send, send back or dismiss.
    expect(rows[0]!.owner_firm_user_id).toBe("fu_scooter_taylor");
    expect(rows[0]!.body_text, "the typed drop reason must reach the draft, not just the card").toMatch(/Not worth doing this quarter/);
  });

  it("never sends directly — the drop notice is never anything but PENDING", async () => {
    const c = await cardAskedByEmail("Never sent directly", "sequoia@westpeek.ventures");
    await answerBlock(env, c.id, PARTNER, { action: "DROP", text: "Superseded by other work." });
    const filed = await env.WP_OS_DB.prepare("SELECT state FROM preview_approval WHERE work_card_id = ?1").bind(c.id).first<{ state: string }>();
    expect(filed!.state, "a drop notice must wait for her Send it, never go out on its own").toBe("PENDING");
  });

  it("skips silently when the card has no known requester", async () => {
    const c = await cardAskedByEmail("Nobody asked for this one", null);
    const out = await answerBlock(env, c.id, PARTNER, { action: "DROP", text: "Cancelling this one." });
    expect(out.ok).toBe(true);

    const filed = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM preview_approval WHERE work_card_id = ?1").bind(c.id).first<{ n: number }>();
    expect(filed!.n, "a card nobody asked for by email must not produce a notice to nobody").toBe(0);
  });
});

describe("a card our own fault stopped is tried once after the next deploy", () => {
  it("retries it once on a newer build: never on an older one, never twice, never a question, never with no version", async () => {
    const { retryFaultBlocksAfterDeploy } = await import("../src/worker/services/blocks");
    const build = (timestamp: string) => ({ ...env, WP_OS_VERSION_METADATA: { id: "v", tag: "", timestamp } });
    const fault = await card("Deploy retry: our fault");
    const question = await card("Deploy retry: a question");
    const stop = () => blockCard(env, fault, { reason: "stopped_part_way", trying: fault.title, employee: "Parker", who: "SEQUOIA", detail: "It stopped part way through the job." });
    await stop();
    await blockCard(env, question, { reason: "a_question_for_you", trying: question.title, employee: "Parker", who: "SEQUOIA", detail: "Which page should carry it?" });

    expect(await retryFaultBlocksAfterDeploy(env)).toEqual([]);
    expect(await retryFaultBlocksAfterDeploy(build("2020-01-01T00:00:00.000Z")), "the build that stopped it is not a fix").toEqual([]);
    const first = await retryFaultBlocksAfterDeploy(build("2099-01-01T00:00:00.000Z"));
    expect(first).toContain(fault.id);
    expect(first).not.toContain(question.id);
    expect((await row(fault.id)).state).toBe("OPEN");
    expect((await row(question.id)).state).toBe("BLOCKED");

    await stop();
    expect(await retryFaultBlocksAfterDeploy(build("2099-02-01T00:00:00.000Z")), "once per card, ever").not.toContain(fault.id);
    expect((await row(fault.id)).state).toBe("BLOCKED");
  });

  it("the work sweep itself runs that retry: nobody has to call it", async () => {
    const wired = await card("Deploy retry: run by the sweep");
    await blockCard(env, wired, { reason: "stopped_part_way", trying: wired.title, employee: "Parker", who: "SEQUOIA", detail: "It stopped part way through the job." });
    expect((await row(wired.id)).state).toBe("BLOCKED");

    await sweepOnce({ ...env, WP_OS_VERSION_METADATA: { id: "v", tag: "", timestamp: "2099-03-01T00:00:00.000Z" } }, new Date(), {
      general: async () => ({ finished: true, blocked: false, detail: "done", steps: [{ action: "done", detail: "done" }] }),
    });
    expect((await row(wired.id)).state).not.toBe("BLOCKED");
  });
});

/**
 * A DEPLOY RETRIES ONLY WHAT IT COULD HAVE FIXED (25 Dec 2026). An unrelated Worker deploy reopened a card whose Mac
 * git step had failed; it failed the same way and pinged a partner again.
 */
describe("the after-deploy retry reopens a card only when the part that failed changed", () => {
  const GIT = "Command failed: git worktree add /tmp/w origin/main\nfatal: '/tmp/w' already exists";
  const SCHEMA = "D1_ERROR: no such column: work_card.porter_repair_id";
  const at = (mac: string | undefined, worker: string | undefined, year = 2099): Env => ({
    ...env,
    WP_OS_MAC_CODE: mac,
    WP_OS_WORKER_CODE: worker,
    WP_OS_VERSION_METADATA: { id: "v", tag: "", timestamp: `${year}-01-01T00:00:00.000Z` },
  });
  // Its own employee: the block above has nearly used Parker's twenty cards an hour.
  const mine = (title: string) => card(title, "aie_wyatt");
  const stop = async (e: Env, c: Awaited<ReturnType<typeof card>>, detail: string, reason: "stopped_part_way" | "a_lane_refused_the_work" = "stopped_part_way") =>
    blockCard(e, c, { reason, trying: c.title, employee: "Parker", who: "SEQUOIA", detail, ...(reason === "a_lane_refused_the_work" ? { laneKey: "claude_seat", lane: "Claude" } : {}) });
  const retried = async (e: Env) => {
    const { retryFaultBlocksAfterDeploy } = await import("../src/worker/services/blocks");
    return retryFaultBlocksAfterDeploy(e);
  };
  const failed = (id: string) =>
    env.WP_OS_DB.prepare("SELECT failing_side AS side, failing_step AS step, failing_code AS code FROM work_card WHERE id = ?1")
      .bind(id)
      .first<{ side: string | null; step: string | null; code: string | null }>();

  it("0353 adds the three columns and records itself once", async () => {
    const columns = (await env.WP_OS_DB.prepare("SELECT name FROM pragma_table_info('work_card')").all<{ name: string }>()).results!.map((c) => c.name);
    expect(columns).toEqual(expect.arrayContaining(["failing_side", "failing_step", "failing_code"]));
    const n = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM schema_version WHERE migration = '0353_block_failing_side'").first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it("records which side failed, at which step, and the code of that side", async () => {
    const e = at("m1", "w1");
    const mac = await mine("Side: mac git");
    const worker = await mine("Side: worker schema");
    const push = await mine("Side: push refused");
    const lane = await mine("Side: lane");
    const question = await mine("Side: a question");
    const unknown = await mine("Side: unclassified");
    await stop(e, mac, GIT);
    await stop(e, worker, SCHEMA);
    await blockCard(e, push, { reason: "the_push_was_refused", trying: push.title, employee: "Parker", who: "SEQUOIA", detail: "The push was refused." });
    await stop(e, lane, "The model refused.", "a_lane_refused_the_work");
    await blockCard(e, question, { reason: "a_question_for_you", trying: question.title, employee: "Parker", who: "SEQUOIA", detail: "Which page?" });
    await stop(e, unknown, "It stopped part way through the job.");

    expect(await failed(mac.id)).toEqual({ side: "mac", step: "worktree", code: "m1" });
    expect(await failed(worker.id)).toEqual({ side: "worker", step: "sweep", code: "w1" });
    expect(await failed(push.id)).toEqual({ side: "mac", step: "push", code: "m1" });
    expect(await failed(lane.id)).toEqual({ side: "lane", step: "claude_seat", code: "w1/m1" });
    expect(await failed(question.id)).toEqual({ side: "partner", step: null, code: null });
    expect(await failed(unknown.id)).toEqual({ side: null, step: null, code: null });
    // Out of the later tests' way: held cards are never retried.
    await env.WP_OS_DB.prepare("UPDATE work_card SET held_at = blocked_at, held_reason = 'out of the way of the later tests' WHERE id IN (?1, ?2, ?3, ?4, ?5, ?6)")
      .bind(mac.id, worker.id, push.id, lane.id, question.id, unknown.id)
      .run();
  });

  it("a Worker deploy never reopens a Mac fault; a change to the Mac script reopens it once", async () => {
    const c = await mine("Mac git fault");
    await stop(at("m1", "w1"), c, GIT);

    expect(await retried(at("m1", "w2")), "only the Worker changed").not.toContain(c.id);
    expect((await row(c.id)).state).toBe("BLOCKED");
    expect(await retried(at("m2", "w2")), "the Mac script changed").toContain(c.id);
    expect((await row(c.id)).state).toBe("OPEN");

    await stop(at("m2", "w2"), c, GIT);
    expect(await retried(at("m3", "w2", 2100)), "once per card, ever").not.toContain(c.id);
  });

  it("a Worker fault waits for the Worker's own code; a model route takes either", async () => {
    const worker = await mine("Worker schema fault");
    const lane = await mine("Lane fault");
    await stop(at("m1", "w1"), worker, SCHEMA);
    await stop(at("m1", "w1"), lane, "The model refused.", "a_lane_refused_the_work");

    const same = await retried(at("m1", "w1"));
    expect(same).not.toContain(worker.id);
    expect(same).not.toContain(lane.id);
    const macOnly = await retried(at("m2", "w1"));
    expect(macOnly).not.toContain(worker.id);
    expect(macOnly).toContain(lane.id);
    expect(await retried(at("m2", "w2"))).toContain(worker.id);
  });

  it("unknown code is never a change: none recorded, or none deployed", async () => {
    const blind = await mine("Blocked with no code recorded");
    const sighted = await mine("Deployed with no code");
    await stop(at(undefined, undefined), blind, GIT);
    await stop(at("m1", "w1"), sighted, GIT);

    // The Mac code is the same here, so `sighted` stays stopped for the two checks below.
    expect(await retried(at("m1", "w9")), "nothing to compare with").not.toContain(blind.id);
    expect(await retried(at(undefined, "w9")), "this build does not say what it carries").not.toContain(sighted.id);
    expect(await retried(at("", "w9")), "an empty string is not a commit").not.toContain(sighted.id);
  });

  it("a card the chief or the developer holds is theirs: a deploy never reopens it under them", async () => {
    const { appendEvent } = await import("../src/worker/events");
    const hold = (c: { id: string; firm_scope: string }, eventType: string, payload: Record<string, unknown>) =>
      appendEvent(env, { eventType, actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: c.id, firmScope: c.firm_scope, payload });
    const chief = await mine("Held by the chief");
    const developer = await mine("Held for the developer");
    const unsent = await mine("The hand-off failed");
    const earlier = await mine("Handed over for an earlier stop");
    await hold(earlier, "work_card.stuck_chief_handed", { at: "2020-01-01T00:00:00.000Z", ok: true });
    for (const c of [chief, developer, unsent, earlier]) await stop(at("m1", "w1"), c, GIT);
    const now = new Date(Date.now() + 1000).toISOString();
    await hold(chief, "work_card.stuck_chief_handed", { at: now, to: "aie_wren", ok: true });
    await hold(developer, "work_card.stuck_developer_held", { at: now });
    await hold(unsent, "work_card.stuck_chief_handed", { at: now, to: "aie_wren", ok: false });

    const out = await retried(at("m2", "w1"));
    expect(out).not.toContain(chief.id);
    expect(out).not.toContain(developer.id);
    expect(out, "nobody took it").toContain(unsent.id);
    expect(out, "that hand-off was for an older stop").toContain(earlier.id);
  });
});
