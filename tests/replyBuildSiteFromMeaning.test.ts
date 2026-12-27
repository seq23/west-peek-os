import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { systemIdentity } from "../src/worker/services/dealIntake";
import { startThread, steerFromReply } from "../src/worker/services/emailThread";
import { threadReference } from "../src/shared/email/thread";
import type { PartnerWordsInput, ReplyIntentReader } from "../src/worker/services/replyIntent";
import { readsSites } from "./helpers/siteReader";
import { seeHeld } from "./helpers/ownerPage";

/*
 * A REPLY THAT ASKS FOR A BUILD NAMES ITS SITE BY MEANING (9 Dec 2026, review of #686). The door and the follow-up router
 * took the site from the read; a reply on a finished job that asks for a new build still took it from the hosts written
 * in the reply, a signature's link included, and its Got it named that site. "New build for the Top Barz site", signed
 * with her westpeek.ventures link, was filed under westpeek.ventures.
 */

let t: TestDb;
let env: Env;
const SEQUOIA = "sequoia@westpeek.ventures";
const AUTH = `mx.cloudflare.net; spf=pass smtp.mailfrom=${SEQUOIA}; dkim=pass header.d=westpeek.ventures; dmarc=pass`;
const SIGNED = "New build for the Top Barz site: a holiday party version of the booth flow.\n\nSequoia Taylor\nGeneral Partner\nWest Peek Ventures <https://westpeek.ventures>\nDisclosures <https://westpeek.ventures/disclosures>";
const sent: Array<{ to: string; subject: string; text: string }> = [];
seeHeld((n) => sent.push({ to: n.to, subject: n.subject, text: n.text }));

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string };
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_porter', 'aie_walker', 'aie_wren', 'aie_wyatt')").run();
  await env.WP_OS_DB.prepare(
    `INSERT INTO web_property_registry (id, host, repo, github_repo, site, words_json, aliases_json, pages_host, seeded, requested_by, firm_scope, position)
     VALUES ('wpr_topbarz', 'voting.topbarz.xyz', 'topbarz-voting', 'seq23/topbarz-voting', '.', '["top barz","topbarz","the voting site"]', '[]', NULL, 0, 'scooter@westpeek.ventures', 'west-peek', 100)`,
  ).run();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

/** Her reply, on the thread of a finished website card, asking for a new build. */
async function replyAskingForABuild(readWords: ReplyIntentReader) {
  const card = await createWorkCardInternal(env, systemIdentity(), { title: "October entry page", owner_type: "AI", owner_id: "aie_porter", firm_scope: "west-peek", priority: "NORMAL" } as never);
  await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = ?2, state = 'CANCELLED' WHERE id = ?1").bind(card.id, SEQUOIA).run();
  await env.WP_OS_DB.prepare("UPDATE work_card SET kind = 'WEB_PROPERTY_CHANGE' WHERE id = ?1").bind(card.id).run();
  const { token } = await startThread(env, { objectType: "work_card", objectId: card.id, cardKind: "WEB_PROPERTY_CHANGE", employee: "Porter", to: SEQUOIA, subject: "Porter: New preview ready", firmScope: "west-peek" });
  const raw = [`From: ${SEQUOIA}`, "To: os@joinwestpeek.com", "Subject: Re: Porter: New preview ready", "", SIGNED, "", "On Fri, 9 Oct 2026 at 09:02, Porter <porter@joinwestpeek.com> wrote:", "> Preview ready."].join("\n");
  const before = sent.length;
  await steerFromReply(env, { fromHeader: `<${SEQUOIA}>`, authenticationResults: AUTH, subject: "Re: Porter: New preview ready", raw, inReplyTo: threadReference(token), references: null, emlKey: null }, { readWords });
  const build = await env.WP_OS_DB.prepare("SELECT c.id, w.property_host, w.target_repo FROM work_card c JOIN web_property_change w ON w.work_card_id = c.id WHERE c.assigned_from_card_id = ?1").bind(card.id).first<{ id: string; property_host: string | null; target_repo: string | null }>();
  const gotIt = sent.slice(before).find((m) => /Got it/i.test(`${m.subject}\n${m.text}`));
  return { build, gotIt };
}

const buildRead = (sites: string[] | undefined, seen: PartnerWordsInput[] = []): ReplyIntentReader => {
  const base = readsSites(sites ?? []);
  return async (e, input) => {
    seen.push(input);
    const read = await base(e, input);
    if (sites === undefined) {
      const { sites: _drop, ...rest } = read;
      return rest;
    }
    return read;
  };
};

describe("a reply that asks for a build is filed under the site its meaning names", () => {
  it("Top Barz, signed with a westpeek.ventures link: filed under Top Barz, and the Got it names Top Barz", async () => {
    const seen: PartnerWordsInput[] = [];
    const { build, gotIt } = await replyAskingForABuild(buildRead(["voting.topbarz.xyz"], seen));
    expect(build?.property_host).toBe("voting.topbarz.xyz");
    expect(build?.target_repo).toBe("topbarz-voting");
    // The reader was shown the site list, and the signature's guess only as a hint.
    expect(seen[0]!.sites?.list).toContain("voting.topbarz.xyz");
    expect(seen[0]!.sites?.hints).toMatch(/signature included, would suggest/);
    expect(gotIt?.text).toMatch(/voting\.topbarz\.xyz/);
  });

  it("a read that names no site: the build opens, and its Got it states no site guessed from the words", async () => {
    const { build, gotIt } = await replyAskingForABuild(buildRead(undefined));
    expect(build).not.toBeNull();
    expect(gotIt, "the partner is still told the build started").toBeDefined();
    // Her own words are quoted back as written (signature and all); nothing else in it may state the guessed site.
    expect(gotIt!.text.replace(/: "[^"]*"/g, "").replace(/• Your words: .*/g, "")).not.toMatch(/westpeek\.ventures/);
    expect(gotIt!.text).toMatch(/Property: not settled yet/);
  });
});
