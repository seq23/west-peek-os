import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { checkLink } from "../src/worker/effects/urlLiveness";
import { openTrendStoryCard, runTlcCard } from "../src/worker/services/learningClub";

/**
 * THE TREND STORY'S LINK CHECK (1 Jan 2027). A site that turns an automated visitor away is not a dead page;
 * a dead page still is; and the card says which links failed, with what they answered.
 */

const answering = (status: number, headers: Record<string, string> = {}) =>
  (async () => ({ status, headers: new Headers(headers), body: null })) as unknown as typeof fetch;

describe("checkLink", () => {
  it("does not call a refused visit dead", async () => {
    for (const status of [401, 403, 405, 429]) {
      expect(await checkLink("https://news.example/a", answering(status))).toEqual({ dead: false, refused: true, status });
    }
    expect(await checkLink("https://news.example/a", answering(503, { "cf-mitigated": "challenge" }))).toMatchObject({ dead: false, refused: true });
  });

  it("still calls a missing page, a server fault, no answer and a guarded address dead", async () => {
    for (const status of [404, 410, 500, 503]) {
      expect(await checkLink("https://news.example/a", answering(status))).toEqual({ dead: true, refused: false, status });
    }
    const down = (async () => { throw new Error("getaddrinfo ENOTFOUND"); }) as unknown as typeof fetch;
    expect(await checkLink("https://news.example/a", down)).toEqual({ dead: true, refused: false, status: null });
    expect(await checkLink("http://127.0.0.1/a", answering(200))).toMatchObject({ dead: true });
  });
});

let t: TestDb;
let env: Env;
beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db) as Env;
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_parker','aie_wynn')").run();
});
afterAll(async () => { await disposeTestDb(t); });

const storyOn = (paths: string[]) => JSON.stringify({
  story: `People are gathering to learn ${paths.map((_, i) => `[${i + 1}]`).join("")}.`,
  sources: paths.map((p, i) => ({ title: `Source ${i}`, url: `https://news.example/${p}`, claim: `Fact ${p}` })),
});

async function run(now: string, answer: string, dead: string[]) {
  const opened = await openTrendStoryCard(env, new Date(now));
  const card = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(opened.cardId).first())!;
  const out = await runTlcCard(env, card as never, {
    now: new Date(now),
    search: async () => ({ ok: true, text: answer, detail: "ok" }),
    linkCheck: async (u) => {
      const name = u.split("/").pop()!;
      if (dead.includes(name)) return { dead: true, refused: false, status: 404 };
      return { dead: false, refused: false, status: 200 };
    },
  });
  const after = (await env.WP_OS_DB.prepare("SELECT state, block_needed FROM work_card WHERE id = ?1").bind(opened.cardId).first<{ state: string; block_needed: string | null }>())!;
  return { out, after };
}

/** A stand-in web: each page answers with the status its name ends in, 200 when it names none. */
const realFetch = globalThis.fetch;
const standInWeb = () => vi.stubGlobal("fetch", (async (input: string, init?: RequestInit) => {
  const url = String(input);
  if (!url.startsWith("https://news.example/")) return realFetch(input, init);
  return { status: Number(/-(\d{3})$/.exec(url)?.[1] ?? 200), headers: new Headers(), body: null } as unknown as Response;
}) as typeof fetch);

/** No check is passed in: this is the one runTlcCard uses by itself. */
async function runByDefault(now: string, answer: string) {
  standInWeb();
  const opened = await openTrendStoryCard(env, new Date(now));
  const card = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(opened.cardId).first())!;
  const out = await runTlcCard(env, card as never, { now: new Date(now), search: async () => ({ ok: true, text: answer, detail: "ok" }) });
  const after = (await env.WP_OS_DB.prepare("SELECT description, block_needed FROM work_card WHERE id = ?1").bind(opened.cardId).first<{ description: string; block_needed: string | null }>())!;
  const library = (await env.WP_OS_DB.prepare("SELECT title, body, source_url FROM tlc_research WHERE card_id = ?1").bind(opened.cardId).all<{ title: string; body: string | null; source_url: string | null }>()).results ?? [];
  const checked = (await env.WP_OS_DB.prepare("SELECT s.url FROM tlc_source s JOIN tlc_story t ON t.id = s.story_id WHERE t.card_id = ?1 ORDER BY s.url").bind(opened.cardId).all<{ url: string }>()).results ?? [];
  return { out, after, library, checked: checked.map((r) => r.url) };
}

describe("the trend story through its own link check", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps a story with one cited 403 beside three opened pages, and says that page was not opened", async () => {
    const answer = JSON.parse(storyOn(["a", "b", "c", "d-403"]));
    answer.topic_ideas = [{ topic: "Perfume blending", origin: "TREND", reason: "People want to make their own", source_url: "https://news.example/idea-429" }];
    const { out, after, library, checked } = await runByDefault("2027-04-05T10:00:00Z", JSON.stringify(answer));
    expect(out.finished).toBe(true);
    expect(after.description).toContain("3 live sources, 1 that would not open to our check: https://news.example/d-403 (answered 403).");
    expect(checked).toEqual(["https://news.example/a", "https://news.example/b", "https://news.example/c"]);
    const at = (url: string) => library.find((r) => r.source_url === url);
    expect(at("https://news.example/d-403")?.body).toContain("Not opened");
    expect(at("https://news.example/d-403")?.body).toContain("answered 403");
    expect(at("https://news.example/idea-429")?.body).toContain("answered 429");
    expect(at("https://news.example/a")?.body).toBeNull();
  });

  it("names in the stored story, by Wynn's own numbers, each cited page that was not opened", async () => {
    const answer = JSON.parse(storyOn(["a", "d-403", "b", "c"]));
    answer.sources.unshift({ title: "No page", url: "", claim: "Fact with no page" });
    answer.story = "People are gathering to learn [1] [2\u20134] and [4-5].";
    const { out, library } = await runByDefault("2028-04-05T10:00:00Z", JSON.stringify(answer));
    expect(out.blocked).toBe(false);
    const body = library.find((r) => r.title.startsWith("Trend story"))!.body!;
    expect(body.split("\n")[0]).toBe("Not opened by our check, so not confirmed: [1] (no page we could check); [3] https://news.example/d-403 (answered 403).");
    expect(body).toContain(answer.story);
    const kept = (await env.WP_OS_DB.prepare("SELECT story FROM tlc_story").all<{ story: string }>()).results ?? [];
    expect(kept.map((k) => k.story)).toContain(body);
  });

  it("stops on a dead page cited by its own number when an earlier entry had no page", async () => {
    const answer = JSON.parse(storyOn(["a", "b", "c", "d-404"]));
    answer.sources.unshift({ title: "No page", url: "", claim: "Fact with no page" });
    answer.story = "People are gathering to learn [2][3][4][5].";
    const { out, after } = await runByDefault("2028-07-05T10:00:00Z", JSON.stringify(answer));
    expect(out.blocked).toBe(true);
    expect(after.block_needed).toContain("https://news.example/d-404");
  });

  it("stops the same story when the cited page answers 404", async () => {
    const { out, after } = await runByDefault("2027-07-05T10:00:00Z", storyOn(["a", "b", "c", "d-404"]));
    expect(out.blocked).toBe(true);
    expect(after.block_needed).toContain("https://news.example/d-404 (answered 404)");
  });

  it("stores nothing when three pages are refused and none opened", async () => {
    const { out, after, library, checked } = await runByDefault("2027-10-05T10:00:00Z", storyOn(["x-403", "y-403", "z-429"]));
    expect(out.blocked).toBe(true);
    expect(after.block_needed).toContain("0 live, 0 dead, 3 that would not open to our check");
    expect(library).toEqual([]);
    expect(checked).toEqual([]);
  });

  it("does not count a refused page as live on the blocked card", async () => {
    const { after } = await runByDefault("2028-01-05T10:00:00Z", storyOn(["a", "b", "c-403", "d-404"]));
    expect(after.block_needed).toContain("2 live, 1 dead, 1 that would not open to our check: https://news.example/c-403 (answered 403)");
  });
});

describe("the trend story and its links", () => {
  it("stops on a cited dead page and names it with its status on the card", async () => {
    const { out, after } = await run("2027-01-05T10:00:00Z", storyOn(["a", "b", "c", "gone"]), ["gone"]);
    expect(out.blocked).toBe(true);
    expect(after.state).toBe("BLOCKED");
    expect(after.block_needed).toContain("https://news.example/gone (answered 404)");
  });
});
