import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { agentMayLand, allGreen, createChiefLand, landPaths, LAND_REPOS, runLand } from "../scripts/chiefs/land.mjs";
import { HELPER_DENY, HELPER_RULES } from "../scripts/chiefs/helper.mjs";
import { chiefToolCall } from "../scripts/duties/partner-session.mjs";
import { OS_REPO, WEB_PROPERTIES } from "../src/shared/intake/webPropertyChange";
import { PARTNERS } from "../src/shared/registry/partners";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { parkRun } from "../src/worker/ai/subscriptionSeats";
import { setLandWordsReader } from "../src/worker/services/landWords";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

/** Her words 25 Dec 2026: "i wnat my full agnts to be albe to publish and send". Wren lands a green PR on a partner's words, Walker on Scooter's own; never the chief's. */

const owner = PARTNERS.find((p) => p.firstName === "Sequoia")!.email;
const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!.email;
const device = "mac-fixture";
const ALL_REPOS = [...new Set([OS_REPO, ...WEB_PROPERTIES.map((p: { repo: string }) => p.repo)])];

let t: TestDb;
let env: Env;
let tmp: string;

/** The fake model and the fake GitHub the Worker's tie reads. */
let reads: boolean | null | "throws" = true;
let githubDown = false;
const prompts: string[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
  reads = true;
  githubDown = false;
  prompts.length = 0;
});

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  tmp = mkdtempSync(path.join(tmpdir(), "chief-land-home-"));
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren', 'aie_walker')").run();
  setLandWordsReader(async (_env, prompt) => {
    prompts.push(prompt);
    if (reads === "throws") throw new Error("no lane");
    return reads;
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://api.github.com/")) return realFetch(input, init);
    if (githubDown) return new Response("down", { status: 503 });
    if (url.includes("/files?")) return Response.json([{ filename: "src/client/Speaker.tsx", changes: 2 }]);
    return Response.json({ title: "Fix the speaker page heading", body: "Review class: none" });
  });
});
afterAll(async () => {
  setLandWordsReader(null);
  vi.unstubAllGlobals();
  await disposeTestDb(t);
  rmSync(tmp, { recursive: true, force: true });
});

function request(route: string, user: string, data: unknown) {
  return handleRequest(
    new Request(`http://localhost${route}`, { method: "POST", headers: { "x-wpos-dev-user": user, "content-type": "application/json" }, body: JSON.stringify(data) }),
    env,
  );
}

/** A live turn for a chief, as the Mac would be running it, carrying the partner's own message. */
async function session(chief: "wren" | "walker", user: string, message: string, source = "PAGE", asker: string | null = null): Promise<string> {
  const said = await request(`/api/workforce/employees/aie_${chief}/messages`, user, { message });
  expect(said.status).toBeLessThan(300);
  const { id } = (await said.json()) as { id: string };
  const runId = await parkRun(env, {
    seat: "claude_code", runKind: "LOCAL_JOB", taskClass: "partner-session", purpose: "test turn", prompt: "test turn",
    modelAccess: "PUBLIC_MODEL_APPROVED", aiEmployeeId: `aie_${chief}`, workCardId: id, firmScope: "west-peek", maxSeconds: 600,
  });
  await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3, attempt_count = 1 WHERE id = ?1")
    .bind(runId, device, new Date().toISOString()).run();
  // A hand-off turn is a page turn whose card carries the chief.handoff mark: partner_session holds no HANDOFF source.
  if (source === "HANDOFF") {
    await env.WP_OS_DB.prepare("INSERT INTO event_record (id, event_type, actor_type, actor_id, object_type, object_id, firm_scope, payload_json) VALUES (?1,'chief.handoff','ai_employee','aie_wren','work_card',?2,'west-peek','{}')")
      .bind(`evt_${crypto.randomUUID()}`, id).run();
  }
  await env.WP_OS_DB.prepare("UPDATE partner_session SET current_run_id = ?2, source = ?3 WHERE work_card_id = ?1").bind(id, runId, source === "HANDOFF" ? "PAGE" : source).run();
  await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'IN_PROGRESS', requested_by_email = COALESCE(?2, requested_by_email) WHERE id = ?1").bind(id, asker).run();
  return runId;
}

async function tool(run: string, name: string, args: unknown): Promise<{ status: number; body: { ok?: boolean; code?: string } }> {
  const res = await request("/api/subscription-seats/chief-tool", SUBSCRIPTION_CLAIMER_EMAIL, { run_id: run, attempt_count: 1, device_id: device, tool: name, args });
  return { status: res.status, body: (await res.json()) as { ok?: boolean; code?: string } };
}

const landed = async () => (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'chief.land_requested'").first<{ n: number }>())!.n;

describe("the Worker decides who may land, and on whose words", () => {
  const ASK = "Please ship the speaker page fix to the site today";

  it("lets Wren land on the words Scooter wrote to her this turn, and records it", async () => {
    // Her page takes only her own partner's messages, so Scooter reaches Wren by email: the card's asker is him.
    const run = await session("wren", owner, ASK, "EMAIL", scooter);
    const before = await landed();
    const res = await tool(run, "land_pr", { pr: 12, words: "ship the speaker page fix", repo: "westpeek-live" });
    expect(res).toMatchObject({ status: 200, body: { ok: true } });
    expect(await landed()).toBe(before + 1);
    // Whose yes it was is written down, so the website card waiting on that pull request can take it.
    expect(await env.WP_OS_DB.prepare("SELECT json_extract(payload_json, '$.partner') AS p FROM event_record WHERE event_type = 'chief.land_requested' AND object_id = ?1").bind(run).first("p")).toBe("fu_scooter_taylor");
  });

  it("refuses words the partner did not write, however close", async () => {
    const run = await session("wren", owner, ASK);
    const before = await landed();
    for (const words of ["merge the speaker page fix", "ship the speaker page fix and the deck", "hip the speaker page"]) {
      expect((await tool(run, "land_pr", { pr: 12, words })).body.code).toBe("LAND_WORDS_NOT_THEIRS");
    }
    expect(await landed()).toBe(before);
  });

  it("refuses words that only sit in a quoted earlier mail or in our own system text", async () => {
    const quoted = await session("wren", owner, "Looks right.\n\nOn Tue, Dec 22, 2026 at 9:00 AM Someone wrote:\n> ship the speaker page fix");
    expect((await tool(quoted, "land_pr", { pr: 12, words: "ship the speaker page fix" })).body.code).toBe("LAND_WORDS_NOT_THEIRS");
    const system = await session("wren", owner, "Before this is finished, ship the speaker page fix");
    expect((await tool(system, "land_pr", { pr: 12, words: "ship the speaker page fix" })).body.code).toBe("LAND_WORDS_NOT_THEIRS");
  });

  it("refuses fewer than three words", async () => {
    const run = await session("wren", owner, ASK);
    expect(await tool(run, "land_pr", { pr: 12, words: "ship the" })).toMatchObject({ status: 400, body: { code: "LAND_WORDS_TOO_SHORT" } });
  });

  it("lets Walker land on Scooter's own page turn and his own email turn, and read where it stands", async () => {
    for (const source of ["PAGE", "EMAIL"]) {
      const run = await session("walker", scooter, ASK, source);
      const before = await landed();
      expect(await tool(run, "land_pr", { pr: 12, words: "ship the speaker page fix" })).toMatchObject({ status: 200, body: { ok: true } });
      expect(await landed()).toBe(before + 1);
      expect((await tool(run, "local_action", { action: "land_status", phase: "check" })).body.ok).toBe(true);
    }
  });

  it("refuses Walker on Sequoia's turn: Walker lands on Scooter's words only", async () => {
    const run = await session("walker", scooter, ASK, "EMAIL", owner);
    const before = await landed();
    expect(await tool(run, "land_pr", { pr: 12, words: "ship the speaker page fix" })).toMatchObject({ status: 403, body: { code: "LAND_NEEDS_SCOOTERS_TURN" } });
    expect(await landed()).toBe(before);
  });

  it("refuses Walker on a scheduled or handed-off turn, though he may change things on a scheduled one", async () => {
    // A schedule is a change turn for Walker, so the land's own partner-turn stop is what refuses it.
    for (const [source, code] of [["SCHEDULE", "LAND_NEEDS_PARTNER_TURN"], ["HANDOFF", "PARTNER_YES_REQUIRED"]]) {
      const run = await session("walker", scooter, ASK, source);
      const before = await landed();
      expect(await tool(run, "land_pr", { pr: 12, words: "ship the speaker page fix" })).toMatchObject({ status: 403, body: { code } });
      expect(await landed()).toBe(before);
    }
  });

  it("refuses Walker without words Scooter wrote", async () => {
    const run = await session("walker", scooter, ASK);
    const before = await landed();
    expect((await tool(run, "land_pr", { pr: 12, words: "merge the speaker page fix" })).body.code).toBe("LAND_WORDS_NOT_THEIRS");
    expect(await landed()).toBe(before);
  });

  it("refuses a turn no partner asked for", async () => {
    const run = await session("wren", owner, ASK, "SCHEDULE");
    const before = await landed();
    const res = await tool(run, "land_pr", { pr: 12, words: "ship the speaker page fix" });
    expect(res.status).toBe(403);
    expect(["LAND_NEEDS_PARTNER_TURN", "PARTNER_YES_REQUIRED"]).toContain(res.body.code);
    expect(await landed()).toBe(before);
  });

  it("refuses an emailed turn whose sender is not a partner", async () => {
    const run = await session("wren", owner, ASK, "EMAIL", "someone@example.com");
    const before = await landed();
    const res = await tool(run, "land_pr", { pr: 12, words: "ship the speaker page fix" });
    expect(res.status).toBe(403);
    expect(await landed()).toBe(before);
  });

  it("lands nothing when the partner's words were about a different change", async () => {
    const run = await session("wren", owner, ASK);
    reads = false;
    const before = await landed();
    expect(await tool(run, "land_pr", { pr: 12, words: "ship the speaker page fix" })).toMatchObject({ status: 403, body: { code: "LAND_WORDS_NOT_FOR_THIS_CHANGE" } });
    expect(await landed()).toBe(before);
  });

  it("lands nothing when no model can read the words, or the pull request cannot be read", async () => {
    const run = await session("wren", owner, ASK);
    const before = await landed();
    for (const answer of [null, "throws"] as const) {
      reads = answer;
      expect(await tool(run, "land_pr", { pr: 12, words: "ship the speaker page fix" })).toMatchObject({ status: 409, body: { code: "LAND_WORDS_NOT_READ" } });
    }
    reads = true;
    githubDown = true;
    expect(await tool(run, "land_pr", { pr: 12, words: "ship the speaker page fix" })).toMatchObject({ status: 409, body: { code: "PR_UNREAD" } });
    expect(await landed()).toBe(before);
  });

  it("gives the model the message, the pull request and the cards that hold it, and Scooter's preview rule on his turns only", async () => {
    const run = await session("wren", owner, ASK);
    const holder = await session("wren", owner, "The sponsor page rebuild card");
    const card = await env.WP_OS_DB.prepare("SELECT work_card_id AS id FROM subscription_seat_run WHERE id = ?1").bind(holder).first<string>("id");
    await env.WP_OS_DB.prepare("UPDATE work_card SET title = 'The sponsor page rebuild' WHERE id = ?1").bind(card).run();
    await env.WP_OS_DB.prepare(
      "INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase, pr_url) VALUES (?1, 'westpeek-live', 'westpeek.live', 'the sponsor page', 'BUILD', 'https://github.com/seq23/westpeek-live/pull/12')",
    ).bind(card).run();
    await tool(run, "land_pr", { pr: 12, words: "ship the speaker page fix", repo: "westpeek-live" });
    expect(prompts).toHaveLength(1);
    for (const part of [ASK, '"ship the speaker page fix"', "Fix the speaker page heading", "src/client/Speaker.tsx", '"number":12', "The sponsor page rebuild"]) {
      expect(prompts[0]).toContain(part);
    }
    expect(prompts[0]).not.toContain("is shown a preview before anything he asked for goes live");
    const his = await session("walker", scooter, ASK);
    await tool(his, "land_pr", { pr: 12, words: "ship the speaker page fix" });
    expect(prompts[1]).toContain("Scooter is shown a preview before anything he asked for goes live");
  });

  it("refuses a repo off the list", async () => {
    const run = await session("wren", owner, ASK);
    const res = await tool(run, "land_pr", { pr: 12, words: "ship the speaker page fix", repo: "boss-os" });
    expect(res.status).toBe(400);
    expect(res.body.ok).not.toBe(true);
  });
});

type Call = { file: string; args: string[] };

/** A Mac home with the land command and one checkout per listed repo; git and gh are played, never run. */
const NOTHING_HELD = '{"money":false,"private_data":false,"deletes":false,"store":false,"launch":false}';
const DIFF = "diff --git a/src/client/Speaker.tsx b/src/client/Speaker.tsx\n-<h1>Speakers</h1>\n+<h1>Our speakers</h1>\n";
const HEAD = "a".repeat(40);

type MacOpts = {
  fail?: string; dirty?: string; pid?: number; alive?: () => boolean;
  labels?: string | null; diff?: string | null; heads?: string[];
  judge?: ((prompt: string) => Promise<string | null>) | null;
};

function mac(view: object | null, { fail = "", dirty = "", pid = 4242, alive = () => false, labels = "", diff = DIFF, heads = [], judge = async () => NOTHING_HELD }: MacOpts = {}) {
  const home = mkdtempSync(path.join(tmp, "h-"));
  mkdirSync(path.join(home, "bin"), { recursive: true });
  writeFileSync(path.join(home, "bin", "land"), "");
  for (const repo of LAND_REPOS) mkdirSync(path.join(home, "GitHub", repo, ".git"), { recursive: true });
  const calls: Call[] = [];
  const spawned: Array<{ args: string[]; options: { cwd: string; detached: boolean } }> = [];
  const prompts: string[] = [];
  const later = [...heads];
  const lander = createChiefLand({
    home,
    alive,
    judge: judge && (async (prompt: string) => (prompts.push(prompt), judge(prompt))),
    exec: async (file: string, args: string[]) => {
      calls.push({ file, args });
      if (file === "gh") {
        if (!view) return { code: 1, stdout: "", stderr: "no network" };
        const files = (view as { files?: string[] | null }).files;
        if (args.some((a) => a.endsWith("/events"))) return labels === null ? { code: 1, stdout: "", stderr: "no events" } : { code: 0, stdout: labels, stderr: "" };
        if (args[0] === "api") return files ? { code: 0, stdout: files.join("\n"), stderr: "" } : { code: 1, stdout: "", stderr: "no list" };
        if (args[1] === "diff") return diff === null ? { code: 1, stdout: "", stderr: "no diff" } : { code: 0, stdout: diff, stderr: "" };
        return { code: 0, stdout: JSON.stringify(later.length ? { ...view, headRefOid: later.shift() } : view), stderr: "" };
      }
      if (fail && args.includes(fail)) return { code: 1, stdout: "", stderr: "boom" };
      return { code: 0, stdout: args.includes("status") ? dirty : "", stderr: "" };
    },
    spawn: (_file: string, args: string[], options: Record<string, unknown>) => {
      spawned.push({ args, options: options as { cwd: string; detached: boolean } });
      return { pid, unref() {}, on() {} };
    },
  });
  return { home, lander, calls, spawned, prompts };
}

const green = { state: "OPEN", isDraft: false, headRefName: "speaker-fix", headRefOid: HEAD, title: "Fix the speaker page heading", files: ["src/client/Speaker.tsx"], body: "Review class: none — a copy fix", statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }] };
const ARGS = { pr: 12, words: "ship the speaker page fix", repo: "westpeek-live" };

describe("the Mac lands only a green, open PR from its own checkout", () => {
  it("covers every repo the chiefs change", () => {
    expect([...LAND_REPOS].sort()).toEqual([...ALL_REPOS].sort());
  });

  it("starts a detached land from a checkout that is not the main one", async () => {
    const m = mac(green);
    expect(await m.lander.start(ARGS)).toMatchObject({ ok: true, state: "running" });
    expect(m.spawned).toHaveLength(1);
    const run = m.spawned[0]!;
    expect(run.args.slice(1)).toEqual(["--run", "12", ARGS.words, "westpeek-live"]);
    expect(run.options.cwd).toBe(path.join(m.home, "GitHub", ".wt-chief-land-westpeek-live"));
    expect(run.options.cwd).not.toBe(path.join(m.home, "GitHub", "westpeek-live"));
    expect(run.options.detached).toBe(true);
    for (const c of m.calls.filter((c) => c.file === "git" && c.args.includes("checkout"))) expect(c.args[1]).toBe(run.options.cwd);
  });

  it.each([
    ["no checks at all", { ...green, statusCheckRollup: [] }, "PR_NOT_GREEN"],
    ["a red check", { ...green, statusCheckRollup: [{ status: "COMPLETED", conclusion: "FAILURE" }] }, "PR_NOT_GREEN"],
    ["a check still running", { ...green, statusCheckRollup: [{ status: "IN_PROGRESS", conclusion: "" }] }, "PR_NOT_GREEN"],
    ["a pending status", { ...green, statusCheckRollup: [{ state: "PENDING" }] }, "PR_NOT_GREEN"],
    ["a draft", { ...green, isDraft: true }, "PR_DRAFT"],
    ["a closed PR", { ...green, state: "MERGED" }, "PR_NOT_OPEN"],
    ["a money change", { ...green, body: "Review class: money — new price" }, "WAITS_FOR_OWNER"],
    ["no review class", { ...green, body: "" }, "WAITS_FOR_OWNER"],
    ["a workflow change", { ...green, files: ["src/a.ts", ".github/workflows/ci.yml"] }, "WAITS_FOR_OWNER"],
    ["a noelle/ branch", { ...green, headRefName: "noelle/x" }, "WAITS_FOR_OWNER"],
    ["a file list nobody could read", { ...green, files: null }, "PR_UNREAD"],
    ["an empty file list", { ...green, files: [] }, "PR_UNREAD"],
    ["GitHub unread", null, "PR_UNREAD"],
  ])("refuses %s and starts nothing", async (_name, view, code) => {
    const m = mac(view);
    expect((await m.lander.start(ARGS)).code).toBe(code);
    expect(m.spawned).toHaveLength(0);
  });

  it.each([
    ["a bad number", { ...ARGS, pr: 0 }, "LAND_BAD_PR"],
    ["a repo off the list", { ...ARGS, repo: "boss-os" }, "LAND_REPO_NOT_LISTED"],
    ["too few words", { ...ARGS, words: "ship it" }, "LAND_WORDS_TOO_SHORT"],
  ])("refuses %s", async (_name, args, code) => {
    const m = mac(green);
    expect((await m.lander.start(args)).code).toBe(code);
    expect(m.spawned).toHaveLength(0);
  });

  it.each([
    ["the fetch fails", { fail: "fetch" }, "LAND_FETCH_FAILED"],
    ["the checkout holds someone's work", { dirty: " M src/a.ts\n" }, "LAND_CHECKOUT_DIRTY"],
    ["git status cannot be read", { fail: "status" }, "LAND_CHECKOUT_UNREAD"],
    ["the runner does not start", { pid: 0 }, "LAND_NOT_STARTED"],
  ])("refuses when %s, and leaves no lock behind", async (_name, opts, code) => {
    const m = mac(green, opts);
    mkdirSync(path.join(m.home, "GitHub", ".wt-chief-land-westpeek-live", ".git"), { recursive: true });
    expect((await m.lander.start(ARGS)).code).toBe(code);
    expect(existsSync(landPaths(m.home, "westpeek-live").lock)).toBe(false);
  });

  it("runs one land at a time", async () => {
    const m = mac(green, { alive: () => true });
    expect((await m.lander.start(ARGS)).ok).toBe(true);
    expect((await m.lander.start({ ...ARGS, pr: 13 })).code).toBe("LAND_BUSY");
    expect(m.spawned).toHaveLength(1);
  });

  it("says landed only on a clean exit line", async () => {
    const m = mac(green);
    const paths = landPaths(m.home, "westpeek-live");
    mkdirSync(paths.logs, { recursive: true });
    const state = async () => (await m.lander.status({ pr: 12, repo: "westpeek-live" })).state;
    expect(await state()).toBe("none");
    writeFileSync(paths.log(12), "checking\n");
    expect(await state()).toBe("unknown");
    writeFileSync(paths.log(12), "NAMED STOP\nCHIEF_LAND_EXIT 1\n");
    expect(await state()).toBe("failed");
    writeFileSync(paths.log(12), "merged\nCHIEF_LAND_EXIT 0\n");
    expect(await state()).toBe("landed");
  });
});

describe("the detached runner", () => {
  const run = (statuses: Array<number | null>) => {
    const home = mkdtempSync(path.join(tmp, "r-"));
    const seen: string[][] = [];
    const code = runLand({ pr: 12, words: ARGS.words, repo: OS_REPO, home, cwd: home, sync: (_c: string, args: string[]) => ({ status: statuses[seen.push(args) - 1] ?? null }) });
    return { code, seen, log: readFileSync(landPaths(home, OS_REPO).log(12), "utf8") };
  };

  it("passes the partner's words to land only after land --check passes", () => {
    const ok = run([0, 0]);
    expect(ok.seen).toEqual([["--check", "12"], ["12", `--owner=${ARGS.words}`]]);
    expect(ok.log).toContain("CHIEF_LAND_EXIT 0");
  });

  it("never owner-lands when the check fails or dies", () => {
    for (const status of [1, null]) {
      const no = run([status, 0]);
      expect(no.seen).toEqual([["--check", "12"]]);
      expect(no.code).not.toBe(0);
    }
  });

  it("reads green and review class strictly", () => {
    expect(allGreen(undefined)).toBe(false);
    expect(allGreen([{ state: "SUCCESS" }, { status: "COMPLETED", conclusion: "SKIPPED" }])).toBe(true);
    expect(agentMayLand("Review class: outreach — gates")).toBe(true);
    expect(agentMayLand("Review class: delete — rows")).toBe(false);
  });
});

describe("the two roads into the command", () => {
  it("keeps the helper's shell off ~/bin/land", () => {
    for (const d of ["Bash(*bin/land*)", "Bash(*land --owner*)", "Bash(land:*)", "Bash(*chiefs/land.mjs*)"]) expect(HELPER_DENY).toContain(d);
    expect(HELPER_RULES.join(" ")).toMatch(/you never land or merge/i);
  });

  it("judges the class from what the change does, not from what its body says", async () => {
    const m = mac(green, { judge: async () => '{"money":true,"private_data":false,"deletes":false,"store":false,"launch":false}' });
    expect(await m.lander.start(ARGS)).toMatchObject({ ok: false, code: "WAITS_FOR_OWNER" });
    expect(m.prompts[0]).toContain("Our speakers");
    expect(m.spawned).toHaveLength(0);
  });

  it.each([
    ["no judge on this Mac", { judge: null }, "LAND_CLASS_UNJUDGED"],
    ["a model that answered nothing", { judge: async () => null }, "LAND_CLASS_UNJUDGED"],
    ["an answer that leaves a class out", { judge: async () => '{"money":false}' }, "LAND_CLASS_UNJUDGED"],
    ["a model that failed", { judge: async () => { throw new Error("no lane"); } }, "LAND_CLASS_UNJUDGED"],
    ["a diff nobody could read", { diff: null }, "PR_UNREAD"],
    ["an empty diff", { diff: "" }, "PR_UNREAD"],
    ["a diff too large to judge whole", { diff: `diff --git a/src/a.ts b/src/a.ts\n${"+x\n".repeat(80_000)}` }, "WAITS_FOR_OWNER"],
    ["labels nobody could read", { labels: null }, "PR_UNREAD"],
    ["a PR labelled review-required, even if it was taken off", { labels: "ci\nreview-required\n" }, "WAITS_FOR_OWNER"],
    ["new commits while it was read", { heads: [HEAD, "b".repeat(40)] }, "PR_MOVED"],
  ] as Array<[string, MacOpts, string]>)("lands nothing on %s", async (_name, opts, code) => {
    const m = mac(green, opts);
    expect((await m.lander.start(ARGS)).code).toBe(code);
    expect(m.spawned).toHaveLength(0);
  });

  it("leaves a lockfile out of the diff it judges, so a real change still fits", async () => {
    const lock = `diff --git a/package-lock.json b/package-lock.json\n${"+x\n".repeat(80_000)}`;
    const m = mac(green, { diff: lock + DIFF });
    expect(await m.lander.start(ARGS)).toMatchObject({ ok: true });
    expect(m.prompts[0]).toContain("Our speakers");
    expect(m.prompts[0]).not.toContain("package-lock.json");
  });

  it("asks the Worker before the Mac lands anything", async () => {
    const asked: Array<[string, unknown]> = [];
    const m = mac(green);
    const call = (answer: object) => chiefToolCall(async (name: string, args: unknown) => { asked.push([name, args]); return answer; }, { card: { id: "wc_1" }, employee: { name: "Wren" } },
      {}, new AbortController().signal, undefined, undefined, undefined, undefined, { land: { home: m.home, exec: async () => ({ code: 1, stdout: "", stderr: "" }) } });
    expect(await call({ ok: false, code: "LAND_WORDS_NOT_THEIRS" })("land_pr", ARGS)).toMatchObject({ code: "LAND_WORDS_NOT_THEIRS" });
    expect(await call({ ok: true })("land_pr", ARGS)).toMatchObject({ code: "PR_UNREAD" });
    expect(asked.map(([name]) => name)).toEqual(["land_pr", "land_pr"]);
  });
});
