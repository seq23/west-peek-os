import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { openAssignmentCard } from "../src/worker/services/dealIntake";
import { siteCardDecision } from "../src/worker/services/emailRouting";
import { EMAILED_TASK_LIMITS } from "../src/shared/intake/partnerAuthority";
import { parseReplyIntent, type PartnerWordsInput, type ReplyIntentReader } from "../src/worker/services/replyIntent";
import { readsSites } from "./helpers/siteReader";
import { replyIntent } from "./helpers/aiShapes";

/*
 * A FOLLOW-UP JOINS THE JOB ITS MEANING IS ABOUT (her words 9 Dec 2026: "any email i send it needs to read and be
 * intelligent and figure out which site we are referring to it doesnt matter who emails about what site"). Before, the
 * join-or-new decision for a partner's open site jobs (`emailRouting.ts#siteCardDecision`) went by the hosts written
 * anywhere in the email, a signature's link included: her "topbarz edits" email, signed "West Peek Ventures
 * <https://westpeek.ventures>", read as a fund-site email. Now the one plain-words read of the whole email chooses the
 * sites; the hosts written, his profile's names and his open jobs are hints. No reader answered: he is asked which job.
 */

let t: TestDb;
let env: Env;
const SEQUOIA = "sequoia@westpeek.ventures";
const AUTH = `mx.cloudflare.net; spf=pass smtp.mailfrom=${SEQUOIA}; dkim=pass header.d=westpeek.ventures; dmarc=pass`;
const SIGNATURE = "\n\nSequoia Taylor\nGeneral Partner\nWest Peek Ventures <https://westpeek.ventures>\nDisclosures <https://westpeek.ventures/disclosures>";

const mail = (subject: string, body: string) => ({ fromHeader: `Sequoia Taylor <${SEQUOIA}>`, authenticationResults: AUTH, subject, raw: [`From: Sequoia Taylor <${SEQUOIA}>`, "To: os@joinwestpeek.com", `Subject: ${subject}`, "", body].join("\n") });

/** No reader answered: every lane out (the shape `replyReaderOver` returns then). */
const noReader: ReplyIntentReader = async (_e, input) => ({ kind: "CONTINUE", changes: input.text, question: null, reading: { kind: "ANSWERS", text: input.text }, approves: false, source: "FALLBACK", door: null, seat: null, nothing: false, reason: "no reader answered (SEAT: out; WORKERS_AI: out; GEMINI: out)", aiRunId: null });

async function openJob(subject: string, body: string, site: string): Promise<string> {
  const chief = await openAssignmentCard(env, { subject, partnerAddress: SEQUOIA, chiefOfStaff: "Wren", raw: body, limits: EMAILED_TASK_LIMITS, emlKey: null, readWords: readsSites([site]) });
  const job = await env.WP_OS_DB.prepare("SELECT c.id FROM work_card c WHERE c.assigned_from_card_id = ?1").bind(chief).first<{ id: string }>();
  expect(job, `a ${site} job was opened`).not.toBeNull();
  return job!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
  } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request) => {
    if (String(url).includes("api.resend.com")) return new Response(JSON.stringify({ id: `re_${crypto.randomUUID()}` }), { status: 200 });
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_porter', 'aie_walker', 'aie_wren')").run();
  await env.WP_OS_DB.prepare(
    `INSERT INTO web_property_registry (id, host, repo, github_repo, site, words_json, aliases_json, pages_host, seeded, requested_by, firm_scope, position)
     VALUES ('wpr_topbarz', 'voting.topbarz.xyz', 'topbarz-voting', 'seq23/topbarz-voting', '.', '["top barz","topbarz","the voting site"]', '[]', NULL, 0, 'scooter@westpeek.ventures', 'west-peek', 100)`,
  ).run();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

describe("which open site job a new email joins comes from the read of the whole email", () => {
  beforeEach(async () => {
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE state NOT IN ('DONE', 'CANCELLED')").run();
  });

  it("inm_46c82a57's shape: Top Barz edits signed with a westpeek.ventures link join the open Top Barz job, never a new fund-site job", async () => {
    const topbarz = await openJob("Top Barz entry page", "Build the Top Barz entry page.", "voting.topbarz.xyz");
    const seen: PartnerWordsInput[] = [];
    const d = await siteCardDecision(env, mail("topbarz edits from scooter", "get in line button needs to be a square not an oval to be consistent" + SIGNATURE), null, readsSites(["voting.topbarz.xyz"], async (e, input) => {
      seen.push(input);
      return noReader(e, input);
    }));
    expect(d.kind).toBe("JOIN");
    expect(d.kind === "JOIN" && d.cardId).toBe(topbarz);
    // The reader saw the whole email, the site list, his open job, and the signature's guess labelled as a hint.
    expect(seen[0]!.text).toContain("topbarz edits from scooter");
    // The read is told who wrote, so their own chief takes it (13 Dec 2026).
    expect(seen[0]!.from).toBe(SEQUOIA);
    expect(seen[0]!.sites?.list).toContain("voting.topbarz.xyz");
    expect(seen[0]!.sites?.hints).toMatch(/signature included, would suggest westpeek\.ventures/);
    expect(seen[0]!.sites?.hints).toMatch(/open website jobs are for voting\.topbarz\.xyz/);
  });

  it("the same signature never joins the fund-site job when the email is about Top Barz: a new job", async () => {
    await openJob("Fund page copy", "Update the fund site's team section.", "westpeek.ventures");
    const d = await siteCardDecision(env, mail("topbarz edits", "get in line button needs to be a square" + SIGNATURE), null, readsSites(["voting.topbarz.xyz"]));
    expect(d.kind).toBe("NEW");
  });

  it("an email the read says is about the fund site joins the fund-site job, the same signature and all", async () => {
    const fund = await openJob("Fund page copy", "Update the fund site's team section.", "westpeek.ventures");
    const d = await siteCardDecision(env, mail("one more on the team page", "Add Scooter's new title too." + SIGNATURE), null, readsSites(["westpeek.ventures"]));
    expect(d.kind === "JOIN" && d.cardId).toBe(fund);
  });

  it("an email about the open job's site AND another site is a new job (17 Nov rule, now from the read)", async () => {
    await openJob("Top Barz entry page", "Build the Top Barz entry page.", "voting.topbarz.xyz");
    const d = await siteCardDecision(env, mail("analytics everywhere", "Put Google Analytics on Top Barz and the events platform." + SIGNATURE), null, readsSites(["voting.topbarz.xyz", "westpeek.live"]));
    expect(d.kind).toBe("NEW");
  });

  it("no reader answered: he is asked which job (UNCLEAR), never joined or split on the addresses", async () => {
    await openJob("Top Barz entry page", "Build the Top Barz entry page.", "voting.topbarz.xyz");
    const d = await siteCardDecision(env, mail("topbarz edits", "get in line button needs to be a square" + SIGNATURE), null, noReader);
    expect(d.kind).toBe("UNCLEAR");
  });

  it("joins the job the reader chose even when the message rules out a new site", async () => {
    const job = await openJob("Entry page", "Build the contest entry page.", "voting.topbarz.xyz");
    let openJobs: string | undefined;
    const read: ReplyIntentReader = async (_env, input) => {
      openJobs = input.sites?.openJobs;
      return { ...parseReplyIntent(replyIntent({ sites: [], websiteJob: job }), input.text), aiRunId: null };
    };
    const decision = await siteCardDecision(env, mail("Porter, entry page", "This is not a new site. Keep working on the entry page." + SIGNATURE), null, read);
    expect(decision).toMatchObject({ kind: "JOIN", cardId: job });
    expect(openJobs).toContain(job);
  });

  it("asks which job when the reader cannot choose, even with one open job", async () => {
    await openJob("Entry page", "Build the contest entry page.", "voting.topbarz.xyz");
    const read: ReplyIntentReader = async (_env, input) => ({
      ...parseReplyIntent(replyIntent({ sites: [], websiteJob: "ASK" }), input.text),
      aiRunId: null,
    });
    const decision = await siteCardDecision(env, mail("Porter, page edits", "Could you revise the heading?" + SIGNATURE), null, read);
    expect(decision.kind).toBe("UNCLEAR");
  });
});
