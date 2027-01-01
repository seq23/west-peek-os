import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

async function run(now: string, answer: string, dead: string[], refused: string[] = []) {
  const opened = await openTrendStoryCard(env, new Date(now));
  const card = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(opened.cardId).first())!;
  const out = await runTlcCard(env, card as never, {
    now: new Date(now),
    search: async () => ({ ok: true, text: answer, detail: "ok" }),
    linkCheck: async (u) => {
      const name = u.split("/").pop()!;
      if (dead.includes(name)) return { dead: true, refused: false, status: 404 };
      return { dead: false, refused: refused.includes(name), status: refused.includes(name) ? 403 : 200 };
    },
  });
  const after = (await env.WP_OS_DB.prepare("SELECT state, block_needed FROM work_card WHERE id = ?1").bind(opened.cardId).first<{ state: string; block_needed: string | null }>())!;
  return { out, after };
}

describe("the trend story and its links", () => {
  it("keeps a story whose cited page only refused the automated check", async () => {
    const { out } = await run("2026-10-05T10:00:00Z", storyOn(["a", "b", "c"]), [], ["c"]);
    expect(out.finished).toBe(true);
  });

  it("stops on a cited dead page and names it with its status on the card", async () => {
    const { out, after } = await run("2027-01-05T10:00:00Z", storyOn(["a", "b", "c", "gone"]), ["gone"]);
    expect(out.blocked).toBe(true);
    expect(after.state).toBe("BLOCKED");
    expect(after.block_needed).toContain("https://news.example/gone (answered 404)");
  });
});
