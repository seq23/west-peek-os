import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { openAssignmentCard } from "../src/worker/services/dealIntake";
import { EMAILED_TASK_LIMITS } from "../src/shared/intake/partnerAuthority";
import { replyToRequester } from "../src/worker/services/requestReply";
import { sessionEmail } from "../src/worker/services/partnerSession";

/**
 * Wren's weekly learn reaches the email that is actually sent (review on #774): the lines ride
 * `sessionEmail()` → `replyToRequester()`'s composed input → the rendered message, not only the renderer.
 */
let t: TestDb;
let env: Env;
const SEQUOIA = "sequoia@westpeek.ventures";
const bodies: string[] = [];

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
  } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      bodies.push(String(init?.body));
      return new Response(JSON.stringify({ id: `re_${bodies.length}` }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

describe("the weekly learn crosses the reply boundary", () => {
  it("a finished session email carries its weekly-learn lines into the sent message", async () => {
    const id = await openAssignmentCard(env, { subject: "daily session", partnerAddress: SEQUOIA, chiefOfStaff: "Wren", raw: "Wren, the daily session please.", limits: EMAILED_TASK_LIMITS, emlKey: null });
    const c = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Record<string, unknown>>())!;
    const base = { id, title: String(c.title), kind: null, requested_by_email: SEQUOIA, firm_scope: "west-peek", preview_first: 0 };
    const line = "What worked: Preston's pipeline sweep ran 7 of 7 times.";
    bodies.length = 0;
    await replyToRequester(env, base, "DONE", "Wren", "Here is today.", { kind: "DONE", cause: "session-email:test" }, sessionEmail("daily session", "Here is today.", null, [line]));
    expect(bodies.length).toBe(1);
    const sent = JSON.parse(bodies[0]!) as { text?: string; html?: string };
    expect(`${sent.text ?? ""}\n${sent.html ?? ""}`).toContain("Weekly learn");
    expect(`${sent.text ?? ""}\n${sent.html ?? ""}`).toContain("Preston");
  });

  it("with no lines, the email has no weekly-learn section", async () => {
    const id = await openAssignmentCard(env, { subject: "daily session two", partnerAddress: SEQUOIA, chiefOfStaff: "Wren", raw: "Wren, the daily session please.", limits: EMAILED_TASK_LIMITS, emlKey: null });
    const c = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Record<string, unknown>>())!;
    const base = { id, title: String(c.title), kind: null, requested_by_email: SEQUOIA, firm_scope: "west-peek", preview_first: 0 };
    bodies.length = 0;
    await replyToRequester(env, base, "DONE", "Wren", "Here is today.", { kind: "DONE", cause: "session-email:test2" }, sessionEmail("daily session two", "Here is today."));
    const sent = JSON.parse(bodies[0]!) as { text?: string; html?: string };
    expect(`${sent.text ?? ""}\n${sent.html ?? ""}`).not.toContain("Weekly learn");
  });
});
