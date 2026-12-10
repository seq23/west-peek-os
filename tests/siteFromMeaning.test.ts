import { replyIntent } from "./helpers/aiShapes";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { openAssignmentCard } from "../src/worker/services/dealIntake";
import { EMAILED_TASK_LIMITS } from "../src/shared/intake/partnerAuthority";
import { parseReplyIntent, partnerWordsPrompt, type PartnerWordsInput, type ReplyIntentReader } from "../src/worker/services/replyIntent";

/*
 * THE SITE FROM MEANING (her words 9 Dec 2026: "any email i send it needs to read and be intelligent and figure out
 * which site we are referring to it doesnt matter who emails about what site"). Real case inm_46c82a57 / wc_875da6aa:
 * "topbarz edits from scooter", sent by Sequoia, was filed under westpeek.ventures because her signature links it, and
 * the door's "Got it" said so. The door's model read of the whole email now chooses the site; the sender, the address
 * and the signature are hints only, and no "Got it" goes before a read has decided.
 */

let t: TestDb;
let env: Env;
const SEQUOIA = "sequoia@westpeek.ventures";
const SIGNATURE = "\n\nSequoia Taylor\nGeneral Partner\nWest Peek Ventures <https://westpeek.ventures>\nDisclosures <https://westpeek.ventures/disclosures>";
// The real email's opening asks (inm_46c82a57), and its real signature.
const TOPBARZ_EDITS = "google flow logo change\n\nget in line button needs to be a square not an oval to be consistent\n\nwhen switching people in and out of booth ------ timing mismatch\n\nscooter will email a google doc for official rules they need to be updated" + SIGNATURE;

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_porter', 'aie_walker', 'aie_wren')").run();
  // Registered in production by Scooter's email (0255); the test DB holds only the seeded rows.
  await env.WP_OS_DB.prepare(
    `INSERT INTO web_property_registry (id, host, repo, github_repo, site, words_json, aliases_json, pages_host, seeded, requested_by, firm_scope, position)
     VALUES ('wpr_topbarz', 'voting.topbarz.xyz', 'topbarz-voting', 'seq23/topbarz-voting', '.', '["top barz","topbarz","the voting site"]', '[]', NULL, 0, 'scooter@westpeek.ventures', 'west-peek', 100)`,
  ).run();
});
afterAll(async () => disposeTestDb(t));

/** A reader that records what it was shown and answers as a model would, choosing `sites`. */
function readerChoosing(sites: string[] | undefined, seen: PartnerWordsInput[] = []): ReplyIntentReader {
  return async (_e, input) => {
    seen.push(input);
    return { ...parseReplyIntent(replyIntent({ intent: "CONTINUE", door: "BUILD", buildIn: "EXISTING", reason: "site edits", ...(sites ? { sites } : {}) }), input.text), aiRunId: "run_site" };
  };
}
/** No reader answered: every lane out (the shape `replyReaderOver` returns then). */
const noReader: ReplyIntentReader = async (_e, input) => ({ kind: "CONTINUE", changes: input.text, question: null, reading: { kind: "ANSWERS", text: input.text }, approves: false, source: "FALLBACK", door: null, seat: null, nothing: false, reason: "no reader answered (SEAT: out; WORKERS_AI: out; GEMINI: out)", aiRunId: null });

async function door(subject: string, raw: string, readWords: ReplyIntentReader, from = SEQUOIA) {
  const chief = await openAssignmentCard(env, { subject, partnerAddress: from, chiefOfStaff: "Wren", raw, limits: EMAILED_TASK_LIMITS, emlKey: null, readWords });
  const job = await env.WP_OS_DB.prepare(
    "SELECT c.id, c.title, w.property_host, w.target_repo, c.request_json FROM work_card c JOIN web_property_change w ON w.work_card_id = c.id WHERE c.assigned_from_card_id = ?1",
  ).bind(chief).first<{ id: string; title: string; property_host: string | null; target_repo: string | null; request_json: string }>();
  const gotIt = job ? await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card_notice WHERE work_card_id = ?1 AND kind = 'RECEIVED'").bind(job.id).first<{ n: number }>() : null;
  return { chief, job, gotIts: gotIt?.n ?? 0 };
}

describe("the site an email is about comes from the read of the whole email", () => {
  beforeEach(async () => {
    // One job per test: earlier cards are history, never "the one you had me on".
    await env.WP_OS_DB.prepare("UPDATE work_card SET created_at = '2020-01-01T00:00:00.000Z'").run();
  });

  it("inm_46c82a57: Top Barz edits sent on Scooter's behalf, signed with a westpeek.ventures link, are filed under Top Barz", async () => {
    const seen: PartnerWordsInput[] = [];
    const { job, gotIts } = await door("topbarz edits from scooter", TOPBARZ_EDITS, readerChoosing(["voting.topbarz.xyz"], seen));
    expect(job?.target_repo).toBe("topbarz-voting");
    expect(job?.property_host).toBe("voting.topbarz.xyz");
    expect(job?.title).not.toMatch(/westpeek\.ventures/);
    expect(JSON.parse(job!.request_json).site_from).toBe("READ");
    // The read decided, so the door's Got it goes (and names the right site).
    expect(gotIts).toBe(1);
    // The reader saw the WHOLE email, the site list, and the signature's guess labelled as a hint.
    expect(seen[0]!.text).toContain("topbarz edits from scooter");
    expect(seen[0]!.text).toContain("westpeek.ventures");
    expect(seen[0]!.sites?.list).toContain("voting.topbarz.xyz");
    expect(seen[0]!.sites?.hints).toContain(SEQUOIA);
    expect(seen[0]!.sites?.hints).toContain("westpeek.ventures");
  });

  it("the same sender writes about two different sites: each is filed where its words say, never by her address", async () => {
    const live = await door("Fix the RSVP button", "The RSVP button on the events platform does nothing on my phone." + SIGNATURE, readerChoosing(["westpeek.live"]));
    expect(live.job?.target_repo).toBe("westpeek-live");
    const fund = await door("Fund page copy", "Update the fund site's team section with Scooter's new title." + SIGNATURE, readerChoosing(["westpeek.ventures"]));
    expect(fund.job?.property_host).toBe("westpeek.ventures");
  });

  it("a site named only in the body (no host anywhere but the signature) is the read's choice", async () => {
    const { job } = await door("quick edits", "For Top Barz: make the get in line button square." + SIGNATURE, readerChoosing(["voting.topbarz.xyz"]));
    expect(job?.target_repo).toBe("topbarz-voting");
  });

  it("an email about none of the sites is no website job, whatever the signature links", async () => {
    const { job } = await door("LP update timing", "Can we move the LP update to Friday?" + SIGNATURE, async (_e, input) => ({ ...parseReplyIntent(replyIntent({ intent: "CONTINUE", door: "ROUTE", seat: "Walker", reason: "fund work", sites: [] }), input.text), aiRunId: null }));
    expect(job).toBeNull();
  });

  it("a host the reader made up is dropped, never filed", async () => {
    const { job } = await door("topbarz edits", TOPBARZ_EDITS, readerChoosing(["topbarz.example"]));
    // BUILD on an existing site it could not name: unresolved, Porter asks, never the signature's site.
    expect(job?.property_host ?? null).not.toBe("westpeek.ventures");
  });

  it("a site the read names that is not registered yet is never swapped for the site of her last job", async () => {
    // Her fund-site job from this week is on record; this email is about a site nobody registered.
    await door("Fund page copy", "Update the fund site's team section." + SIGNATURE, readerChoosing(["westpeek.ventures"]));
    const { job } = await door("contest page", "Build an entry page on culturecon-contest.xyz for the contest." + SIGNATURE, readerChoosing(["culturecon-contest.xyz"]));
    expect(job).not.toBeNull();
    expect(job?.property_host ?? null, "not the site she had Porter on last").not.toBe("westpeek.ventures");
    expect(job?.title).not.toMatch(/westpeek\.ventures/);
  });

  it("no reader answered: nothing is acted on (no job on the signature's site, no hand-off, no Got it); it waits for a read on the chief's desk", async () => {
    const { chief, job, gotIts } = await door("topbarz edits from scooter", TOPBARZ_EDITS, noReader);
    expect(job, "no job is opened on a guessed site").toBeNull();
    expect(gotIts).toBe(0);
    const held = await env.WP_OS_DB.prepare("SELECT owner_id, state, next_action FROM work_card WHERE id = ?1").bind(chief).first<{ owner_id: string; state: string; next_action: string | null }>();
    expect(held?.owner_id, "still the chief's").toBe("aie_wren");
    expect(held?.state, "not handed on or closed").not.toBe("DONE");
    expect(held?.next_action ?? "").toMatch(/waiting for a model to read/i);
    const handed = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card WHERE assigned_from_card_id = ?1").bind(chief).first<{ n: number }>();
    expect(handed?.n, "nobody was handed it").toBe(0);
  });

  it("the prompt names the list and calls the sender, the address and the signature hints, never the answer", () => {
    const p = partnerWordsPrompt({ cardId: "c", firmScope: "west-peek", text: "x", sites: { list: "- voting.topbarz.xyz (repo topbarz-voting)", hints: "sent by a@b" } });
    expect(p).toContain("voting.topbarz.xyz");
    expect(p).toMatch(/hints only, never the answer/i);
    // Without a list (a reply on a job), the reader is not asked for sites.
    expect(partnerWordsPrompt({ cardId: "c", firmScope: "west-peek", text: "x" })).not.toContain("The sites:");
  });
});
