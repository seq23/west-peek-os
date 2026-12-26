import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { isPushRefused, sweepOnce } from "../src/worker/services/workSweep";
import { PUSH_REFUSED_STOP } from "../scripts/duties/web-property-change.mjs";

/**
 * A REFUSED PUSH IS THE LANE OWNER'S, NEVER THE PARTNER'S (#752, 15 Dec 2026, wc_540eb071).
 *
 * Three BUILDs of Scooter's voting-site card were thrown away at `git push`: no runner key could write (fixed in #748).
 * The card blocked as "tried and could not finish" and emailed HIM "Blocked", a stop no answer of his could clear. A push
 * the repo refused now names its stop, the block is addressed to her, and the email goes to her. The requester is never sent
 * the "Blocked" stop: since 26 Dec 2026 (D5) he gets the one status line ("we're on it", nothing for him to do).
 */
let t: TestDb;
let env: Env;
const NOW = new Date("2026-12-15T09:00:00.000Z");
const SCOOTER = "scooter@westpeek.ventures";
const SEQUOIA = "sequoia@westpeek.ventures";
const sent: Array<{ to: string; subject: string }> = [];

/** The partner's mail is the status line and nothing else. */
function expectOnlyStatusLine(mails: Array<{ to: string; subject: string }>): void {
  const his = mails.filter((m) => m.to === SCOOTER).map((m) => m.subject);
  expect(his).toHaveLength(1);
  expect(his[0]).toContain("we're on it");
  expect(his[0]).not.toContain("Blocked");
}

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string };
      sent.push({ to: body.to[0]!, subject: body.subject });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

/** Sweep one card, failing every try with `detail`, until it blocks; returns its block and the emails it sent. */
async function failUntilBlocked(id: string, detail: string): Promise<{ who: string | null; to: string[]; mails: Array<{ to: string; subject: string }> }> {
  await env.WP_OS_DB.prepare(
    "INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, requested_by_email, created_by) VALUES (?1, 'Change voting.topbarz.xyz', 'x', 'AI', 'aie_porter', 'OPEN', 'NORMAL', 'INTERNAL', 'west-peek', ?2, 'test')",
  )
    .bind(id, SCOOTER)
    .run();
  const before = sent.length;
  for (let i = 1; i <= 6; i += 1) {
    await sweepOnce(env, new Date(NOW.getTime() + i * 3_600_000), {
      general: async () => ({ finished: false, blocked: false, detail, steps: [{ action: "failed", detail }] }),
    });
    const row = await env.WP_OS_DB.prepare("SELECT state, block_who FROM work_card WHERE id = ?1").bind(id).first<{ state: string; block_who: string | null }>();
    if (row?.state === "BLOCKED") {
      const mails = sent.slice(before);
      const to = mails.map((m) => m.to);
      await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
      return { who: row.block_who, to, mails };
    }
  }
  throw new Error(`${id} never blocked`);
}

describe("a push the repo refused", () => {
  it("is read from the runner's named stop and from git's own refusal words, and nothing else", () => {
    expect(isPushRefused(`${PUSH_REFUSED_STOP} git could not push porter/wc_540eb071: exit 128`)).toBe(true);
    expect(isPushRefused("remote: Permission to seq23/topbarz-voting.git denied to west-peek-bot.\nfatal: unable to access")).toBe(true);
    expect(isPushRefused("fatal: unable to access 'https://github.com/seq23/x.git/': The requested URL returned error: 403")).toBe(true);
    expect(isPushRefused("the employee did not choose a usable action")).toBe(false);
    expect(isPushRefused(null)).toBe(false);
  });

  it("blocks on her and emails her, never the partner who asked", async () => {
    const got = await failUntilBlocked("wc_t_push", `could not open the staged PR: ${PUSH_REFUSED_STOP} git could not push porter/wc_t_push: remote: Permission to seq23/topbarz-voting.git denied`);
    expect(got.who).toBe("SEQUOIA");
    expectOnlyStatusLine(got.mails);
    expect(got.to).toContain(SEQUOIA);
  });

  it("while an ordinary dead end is ours to fix, and he gets only the status line (the control)", async () => {
    const got = await failUntilBlocked("wc_t_plain", "the employee did not choose a usable action");
    expect(got.who).toBe("ENGINEER");
    expectOnlyStatusLine(got.mails);
  });
});
