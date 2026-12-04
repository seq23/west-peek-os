import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { foldCarriedJobs, openCardNamed, otherOpenJobsOnRepo, repoNames } from "../src/worker/services/webPropertyChange";
import { readLocalJobReport } from "../src/shared/work/localJobs";

/*
 * 18 Nov 2026: Scooter asked for one preview covering the privacy pages (one card) and the GA tags (another card's
 * PR on the same repo). The BUILD brief must name the other open job and its branch — and only open jobs on that repo.
 */
let t: TestDb;
let env: Env;
beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  const card = (id: string, title: string, state: string) =>
    env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, requested_by_email, created_by) VALUES (?1, ?2, 'x', 'AI', 'aie_porter', ?3, 'NORMAL', 'INTERNAL', 'west-peek', 'scooter@westpeek.ventures', 'test')").bind(id, title, state).run();
  const wpc = (id: string, repo: string, pr: string | null, branch: string | null) =>
    env.WP_OS_DB.prepare("INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase, pr_url, branch) VALUES (?1, ?2, 'westpeek.ventures', 'x', 'BUILD', ?3, ?4)").bind(id, repo, pr, branch).run();
  await card("wc_privacy", "Privacy pages", "OPEN");
  await wpc("wc_privacy", "join-west-peek-main", "https://github.com/seq23/join-west-peek-main/pull/40", "work/wpc-privacy");
  await card("wc_ga", "GA4 on the three sites", "IN_PROGRESS");
  await wpc("wc_ga", "join-west-peek-main", "https://github.com/seq23/join-west-peek-main/pull/39", "work/wpc-ga");
  await card("wc_done", "Old finished job", "DONE");
  await wpc("wc_done", "join-west-peek-main", "https://github.com/seq23/join-west-peek-main/pull/12", "work/wpc-done");
  await card("wc_other_repo", "Top Barz voting", "OPEN");
  await wpc("wc_other_repo", "topbarz", null, null);
});
afterAll(async () => disposeTestDb(t));

describe("a BUILD hears the other open jobs on its repo", () => {
  it("names the GA job and its branch, never itself, a finished job or another repo", async () => {
    const jobs = await otherOpenJobsOnRepo(env, "wc_privacy", "join-west-peek-main");
    expect(jobs.map((j) => j.card_id)).toEqual(["wc_ga"]);
    expect(jobs[0]).toMatchObject({ pr_url: "https://github.com/seq23/join-west-peek-main/pull/39", branch: "work/wpc-ga" });
    expect(await otherOpenJobsOnRepo(env, "wc_privacy", null)).toEqual([]);
  });
});

/*
 * #510 (19 Nov 2026): the privacy build merged the GA branch in, and the GA card kept asking Scooter to approve its
 * own preview. A card the Mac proved carried is folded into the card that carries it; nothing else is touched.
 */
describe("a BUILD that carries another job's branch folds that card in", () => {
  it("keeps carried_jobs from the Mac's report, card ids only", () => {
    const { report } = readLocalJobReport(JSON.stringify({ phase: "BUILD", status: "ok", pr_url: "https://x/pull/40", carried_jobs: ["wc_ga", "rm -rf /", ""] }));
    expect(report?.carried_jobs).toEqual(["wc_ga"]);
  });
  it("merges the carried GA card into the privacy card; a finished card, another repo or another partner's card stays", async () => {
    await env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, requested_by_email, created_by) VALUES ('wc_hers', 'Her own job on the same repo', 'x', 'AI', 'aie_porter', 'OPEN', 'NORMAL', 'INTERNAL', 'west-peek', 'sequoia@example.com', 'test')").run();
    await env.WP_OS_DB.prepare("INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase, branch) VALUES ('wc_hers', 'join-west-peek-main', 'westpeek.ventures', 'x', 'BUILD', 'work/wpc-hers')").run();
    const folded = await foldCarriedJobs(env, { id: "wc_privacy", requested_by_email: "scooter@westpeek.ventures" }, { target_repo: "join-west-peek-main", pr_url: "https://github.com/seq23/join-west-peek-main/pull/40" }, ["wc_ga", "wc_done", "wc_other_repo", "wc_hers", "wc_missing"]);
    expect(folded).toEqual(["wc_ga"]);
    const rows = (await env.WP_OS_DB.prepare("SELECT id, state, merged_into_card_id FROM work_card WHERE id IN ('wc_ga','wc_done','wc_other_repo','wc_hers') ORDER BY id").all<{ id: string; state: string; merged_into_card_id: string | null }>()).results;
    expect(rows).toEqual([
      { id: "wc_done", state: "DONE", merged_into_card_id: null },
      { id: "wc_ga", state: "CANCELLED", merged_into_card_id: "wc_privacy" },
      { id: "wc_hers", state: "OPEN", merged_into_card_id: null },
      { id: "wc_other_repo", state: "OPEN", merged_into_card_id: null },
    ]);
    expect((await otherOpenJobsOnRepo(env, "wc_privacy", "join-west-peek-main")).map((j) => j.card_id)).toEqual(["wc_hers"]);
  });
});

/*
 * 4 Dec 2026 (#625 NOT WORKING): Scooter's Network OS card spans join-west-peek-main + west-peek-network-os. The
 * homepage build on join-west-peek-main never heard of it (exact target_repo match), so the review could not name it
 * and 8h/8i were filed as duplicate cards. A card that SHARES a repo is named, with that repo's PR and branch; it is
 * never folded into a one-repo card (its other repo's part would be lost).
 */
describe("a several-repo card that shares this repo is one of its open jobs", () => {
  const SITE = "join-west-peek-main";
  const OS = "west-peek-network-os";
  beforeAll(async () => {
    const card = (id: string, title: string, state: string) =>
      env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, requested_by_email, created_by) VALUES (?1, ?2, 'x', 'AI', 'aie_porter', ?3, 'NORMAL', 'INTERNAL', 'west-peek', 'scooter@westpeek.ventures', 'test')").bind(id, title, state).run();
    await card("wc_e1d13d5c-4e5f-4678-97a2-6f4fdf63a1a2", "Network OS forms", "IN_PROGRESS");
    await env.WP_OS_DB.prepare("INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase) VALUES (?1, ?2, 'joinwestpeek.com', 'x', 'BUILD')").bind("wc_e1d13d5c-4e5f-4678-97a2-6f4fdf63a1a2", `${SITE} + ${OS}`).run();
    const part = (repo: string, pos: number, pr: string, branch: string) =>
      env.WP_OS_DB.prepare("INSERT INTO web_property_change_part (work_card_id, repo, position, property_host, pr_url, branch) VALUES (?1, ?2, ?3, 'x', ?4, ?5)").bind("wc_e1d13d5c-4e5f-4678-97a2-6f4fdf63a1a2", repo, pos, pr, branch).run();
    await part(SITE, 0, "https://github.com/seq23/join-west-peek-main/pull/46", "work/wpc-e1d13d5c");
    await part(OS, 1, "https://github.com/seq23/west-peek-network-os/pull/80", "work/wpc-e1d13d5c-os");
    await card("wc_net_only", "Network OS only", "OPEN");
    await env.WP_OS_DB.prepare("INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase, branch) VALUES ('wc_net_only', ?1, 'x', 'x', 'BUILD', 'work/wpc-net')").bind(OS).run();
  });

  it("reads a card's repos from 'a + b'", () => {
    expect(repoNames(`${SITE} + ${OS}`)).toEqual([SITE, OS]);
    expect(repoNames(SITE)).toEqual([SITE]);
    expect(repoNames(null)).toEqual([]);
  });

  it("the homepage build on the site repo hears the several-repo card, with the site part's PR and branch", async () => {
    const jobs = await otherOpenJobsOnRepo(env, "wc_privacy", SITE);
    const net = jobs.find((j) => j.card_id === "wc_e1d13d5c-4e5f-4678-97a2-6f4fdf63a1a2");
    expect(net).toMatchObject({ pr_url: "https://github.com/seq23/join-west-peek-main/pull/46", branch: "work/wpc-e1d13d5c" });
    expect(jobs.map((j) => j.card_id)).not.toContain("wc_net_only");
    expect(new Set(jobs.map((j) => j.card_id)).size).toBe(jobs.length);
  });

  it("the several-repo card hears the jobs on each of its repos once, never itself", async () => {
    const ids = (await otherOpenJobsOnRepo(env, "wc_e1d13d5c-4e5f-4678-97a2-6f4fdf63a1a2", `${SITE} + ${OS}`)).map((j) => j.card_id);
    expect(ids).toContain("wc_net_only");
    expect(ids).toContain("wc_hers");
    expect(ids).not.toContain("wc_e1d13d5c-4e5f-4678-97a2-6f4fdf63a1a2");
  });

  it("a one-repo build that carries the several-repo card's branch never folds that card", async () => {
    const folded = await foldCarriedJobs(env, { id: "wc_privacy", requested_by_email: "scooter@westpeek.ventures" }, { target_repo: SITE, pr_url: "https://github.com/seq23/join-west-peek-main/pull/40" }, ["wc_e1d13d5c-4e5f-4678-97a2-6f4fdf63a1a2"]);
    expect(folded).toEqual([]);
    expect((await env.WP_OS_DB.prepare("SELECT state FROM work_card WHERE id = 'wc_e1d13d5c-4e5f-4678-97a2-6f4fdf63a1a2'").first<{ state: string }>())?.state).toBe("IN_PROGRESS");
  });

  it("the card the review names is found by its full id or its short id; never itself, a closed card or an ambiguous prefix", async () => {
    const FULL = "wc_e1d13d5c-4e5f-4678-97a2-6f4fdf63a1a2";
    expect(await openCardNamed(env, FULL, "wc_privacy")).toEqual({ id: FULL });
    expect(await openCardNamed(env, "wc_e1d13d5c", "wc_privacy")).toEqual({ id: FULL });
    expect(await openCardNamed(env, "wc_e1d13d5", "wc_privacy"), "a prefix that is not a whole segment is no card").toBeNull();
    expect(await openCardNamed(env, "wc_e1d13d5c", FULL), "never the card itself").toBeNull();
    expect(await openCardNamed(env, "wc_done", "wc_privacy"), "a finished card carries nothing").toBeNull();
    expect(await openCardNamed(env, "wc_%", "wc_privacy")).toBeNull();
    const card = (id: string) =>
      env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, requested_by_email, created_by) VALUES (?1, 't', 'x', 'AI', 'aie_porter', 'OPEN', 'NORMAL', 'INTERNAL', 'west-peek', 'scooter@westpeek.ventures', 'test')").bind(id).run();
    await card("wc_abcd1234-0000-4000-8000-000000000001");
    await card("wc_abcd1234-0000-4000-8000-000000000002");
    expect(await openCardNamed(env, "wc_abcd1234", "wc_privacy"), "two cards share the short id: none is guessed").toBeNull();
  });
});
