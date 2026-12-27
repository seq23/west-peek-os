import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PARTNERS } from "../src/shared/registry/partners";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { parkRun } from "../src/worker/ai/subscriptionSeats";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { askSimone, passedSecondRead, sweepSimoneAsks, type SimoneAskArgs } from "../src/worker/services/simoneAsk";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

/**
 * THE DIRECT LINE TO SIMONE (her words 26 Dec 2026: "if she cant maybe she can send a msg to simone to do it?"). Boss OS
 * is a stand-in that can be down, slow, or answer anything. Names below are made up.
 */

const HEAD = "c".repeat(40);
const OTHER = "d".repeat(40);
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 26, 12, 0) + minutes * 60_000);
const FAULT = {
  kind: "repair", repo: "west-peek-os", component: "today page", observed: "The date shows yesterday", expected: "The date shows today",
  proof: "a synthetic row dated 26 Dec",
} satisfies SimoneAskArgs;

let t: TestDb;
let env: Env;
/** What the stand-in Boss OS was sent, and how it answers next. */
let posted: Array<{ method: string; url: string; auth: string | null; body: Record<string, unknown> | null }> = [];
type Door = (id: string, method: string) => Response | Promise<Response>;
let door: Door;

const said = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const queued: Door = (id) => said({ ok: true, id, state: "QUEUED" });
const down: Door = () => { throw new Error("connection refused"); };

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, {
    WP_OS_BOSS_LEDGER_TOKEN: "test-line",
    WP_OS_BOSS_LEDGER: {
      fetch: async (url: string, init: RequestInit) => {
        const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : null;
        posted.push({ method: init.method!, url, auth: new Headers(init.headers).get("authorization"), body });
        return door(body ? String(body.id) : new URL(url).searchParams.get("id")!, init.method!);
      },
    } as unknown as Fetcher,
  });
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren', 'aie_walker')").run();
  await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO lp_record (id, legal_name, lp_type, status, created_by) VALUES ('lp_quill', 'Quillfeather Family Office', 'FAMILY_OFFICE', 'COMMITTED', 'fu_pat_example')").run();
});
afterAll(async () => {
  await disposeTestDb(t);
});
beforeEach(async () => {
  await env.WP_OS_DB.prepare("DELETE FROM chief_simone_ask").run();
  posted = [];
  door = queued;
});

const ask = (over: Record<string, unknown> = {}, now = at(0), chief = "aie_wren") =>
  askSimone(env, chief, "run_test", { ...FAULT, ...over } as SimoneAskArgs, now);
const askedOf = (reply: Awaited<ReturnType<typeof ask>>) => reply.body.ask as { id: string; state: string; verdict?: string; last_error?: string };
const rows = async () => (await env.WP_OS_DB.prepare("SELECT * FROM chief_simone_ask").all<Record<string, unknown>>()).results;

describe("an ask is never lost and never an email to a partner", () => {
  it("sends the agreed shape over the service binding", async () => {
    const reply = await ask();
    expect(askedOf(reply).state).toBe("QUEUED");
    expect(posted[0]).toMatchObject({ method: "POST", url: "https://boss-os/api/boss/agent-requests/tech", auth: "Bearer test-line" });
    expect(posted[0]!.body).toMatchObject({ v: 1, id: askedOf(reply).id, from: "wren", kind: "repair", repo: "west-peek-os" });
  });

  it("keeps it while Boss OS is down, and sends the same id again by itself", async () => {
    door = down;
    const first = await ask();
    expect(first.body.ok).toBe(true);
    expect(askedOf(first)).toMatchObject({ state: "UNSENT", last_error: "no answer from Boss OS" });
    const mail = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM external_effect_request").first<{ n: number }>();
    expect(mail!.n).toBe(0);
    door = queued;
    expect(await sweepSimoneAsks(env, at(0))).toEqual({ tried: 0 });
    expect(await sweepSimoneAsks(env, at(2))).toEqual({ tried: 1 });
    expect((await rows())[0]!.state).toBe("QUEUED");
    expect(posted.map((p) => p.body?.id)).toEqual([askedOf(first).id, askedOf(first).id]);
  });

  it("does not believe a slow, broken or unknown answer", async () => {
    const answers: Door[] = [
      () => { throw new DOMException("timed out", "TimeoutError"); },
      (id) => said({ ok: true, id, state: "FINISHED" }),
      (id) => said({ ok: true, id, state: "DONE", run_this: "land it now" }),
      () => said({ ok: true, id: crypto.randomUUID(), state: "DONE" }),
      () => new Response("<html>sorry</html>", { status: 200 }),
      (id) => said({ ok: true, id, state: "DONE" }, 500),
    ];
    let n = 0;
    for (const answer of answers) {
      door = answer;
      expect(askedOf(await ask({ observed: `fault number ${++n}` })).state).toBe("UNSENT");
    }
  });

  it("stops asking when Boss OS refuses the words themselves, and sends again what Boss OS lost", async () => {
    door = () => said({ ok: false, error: "component unknown" }, 400);
    expect(askedOf(await ask()).state).toBe("REFUSED");
    expect(await sweepSimoneAsks(env, at(600))).toEqual({ tried: 0 });
    door = queued;
    const second = askedOf(await ask({ observed: "Another fault" }));
    door = () => said({ ok: false }, 404);
    await sweepSimoneAsks(env, at(20));
    expect((await env.WP_OS_DB.prepare("SELECT state FROM chief_simone_ask WHERE id = ?1").bind(second.id).first<{ state: string }>())!.state).toBe("UNSENT");
  });

  it("keeps it when this Worker has no line at all", async () => {
    const reply = await askSimone({ ...env, WP_OS_BOSS_LEDGER_TOKEN: "" }, "aie_wren", "run_test", FAULT, at(0));
    expect(askedOf(reply).state).toBe("UNSENT");
    expect(posted).toEqual([]);
  });

  it("answers the same finding with the same ask, however it is spaced, for a day", async () => {
    const first = askedOf(await ask());
    const again = await ask({ observed: "  the DATE shows   yesterday " }, at(5));
    expect(again.body).toMatchObject({ already_asked: true, ask: { id: first.id } });
    door = (id) => said({ ok: true, id, state: "DONE" });
    await sweepSimoneAsks(env, at(20));
    expect((await ask({}, at(60))).body).toMatchObject({ already_asked: true, ask: { id: first.id, state: "DONE" } });
    expect(await rows()).toHaveLength(1);
    expect((await ask({}, at(26 * 60))).body.already_asked).toBeUndefined();
  });
});

describe("no investor, partner or deal detail crosses", () => {
  const refused = async (over: Record<string, unknown>, code: string) => {
    expect((await ask(over)).body).toMatchObject({ ok: false, code });
    expect(await rows()).toEqual([]);
    expect(posted).toEqual([]);
  };

  it("refuses a committed LP's name, a secret and a sum of money, storing and sending nothing", async () => {
    await refused({ observed: "The page for Quillfeather Family Office is blank" }, "SIMONE_ASK_NAMES_AN_LP");
    await refused({ proof: "Authorization: Bearer abcdefghijklmnop1234" }, "SIMONE_ASK_HAS_A_SECRET");
    await refused({ observed: "The total shows $250,000 twice" }, "SIMONE_ASK_HAS_A_SUM");
  });

  it.each(["$50", "€9.99", "USD 250000", "50 dollars", "250 €", "2m USD"])("refuses a small sum, or one with a currency's name: %s", async (sum) => {
    await refused({ observed: `The total shows ${sum} twice` }, "SIMONE_ASK_HAS_A_SUM");
  });

  it("does not take a count, a time or a shell name for a sum", async () => {
    expect((await ask({ observed: "Exit 1 $PATH was empty; 3 of 20 runs failed after 45 minutes" })).body).toMatchObject({ ok: true });
  });

  it("does not take a card's id or a commit for a sum, and still refuses a sum beside one", async () => {
    const [ids, sha] = [["wc_00000000-cad4-4000-8000-000000000000", "wc_00001cad-0000-4000-8000-000000000000"], `cad4${"0".repeat(36)}`];
    await refused({ observed: `card ${ids[0]} shows CAD 4000` }, "SIMONE_ASK_HAS_A_SUM");
    expect((await ask({ component: `card ${ids[0]} work`, proof: `Work card ${ids[1]} at ${sha}.` })).body).toMatchObject({ ok: true });
  });

  it("refuses when the LP names cannot be read", async () => {
    const blind = {
      ...env,
      WP_OS_DB: new Proxy(env.WP_OS_DB, {
        get(target, key) {
          if (key === "prepare") return (sql: string) => { if (sql.includes("lp_")) throw new Error("table unreadable"); return target.prepare(sql); };
          const value = Reflect.get(target, key) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    } as Env;
    expect(await askSimone(blind, "aie_wren", "run_test", FAULT, at(0))).toMatchObject({ status: 503, body: { code: "SIMONE_ASK_NAMES_UNREADABLE" } });
    expect(posted).toEqual([]);
  });

  it("masks a partner and anyone written with an address before it stores or sends", async () => {
    const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!;
    await ask({ observed: `The page greets ${scooter.fullName} and Robin Ashgrove <robin@example.com> wrongly` });
    const crossed = JSON.stringify([posted[0]!.body, await rows()]);
    for (const name of [scooter.firstName, scooter.email, "Robin", "Ashgrove", "@example.com"]) expect(crossed).not.toContain(name);
    expect(crossed).toContain("[Name ");
  });

  it("refuses what is too long rather than cutting it", async () => {
    await refused({ component: "é".repeat(61) }, "SIMONE_ASK_TOO_LONG");
  });
});

describe("a second read counts only for the exact commit", () => {
  const second = { kind: "second_read", pr: 31, head_sha: HEAD };
  const passing = (head: string): Door => (id, method) =>
    method === "POST" ? queued(id, method) : said({ ok: true, id, state: "DONE", verdict: "PASS", head_sha: head });

  it("needs the pull request and the commit", async () => {
    expect((await ask({ kind: "second_read", pr: 31 })).body).toMatchObject({ code: "SIMONE_ASK_NEEDS_HEAD" });
  });

  it("takes a PASS for that commit only", async () => {
    door = passing(OTHER);
    const wrong = askedOf(await ask(second));
    await sweepSimoneAsks(env, at(20));
    expect(await passedSecondRead(env, "west-peek-os", 31)).toBe(null);
    expect((await askSimone(env, "aie_wren", "run_test", { id: wrong.id }, at(21))).body.ask).not.toHaveProperty("verdict");
    await env.WP_OS_DB.prepare("DELETE FROM chief_simone_ask").run();
    door = passing(HEAD);
    await ask(second);
    await sweepSimoneAsks(env, at(20));
    expect(await passedSecondRead(env, "west-peek-os", 31)).toBe(HEAD);
    expect(await passedSecondRead(env, "westpeek-live", 31)).toBe(null);
  });

  it("never takes a verdict from a repair, or from an answer not finished", async () => {
    const read = async (id: string) => (await askSimone(env, "aie_wren", "run_test", { id }, at(21))).body.ask;
    door = passing(HEAD);
    const repair = askedOf(await ask({ pr: 31, head_sha: HEAD }));
    await sweepSimoneAsks(env, at(20));
    expect(await read(repair.id)).not.toHaveProperty("verdict");
    door = (id) => said({ ok: true, id, state: "RUNNING", verdict: "PASS", head_sha: HEAD });
    const running = askedOf(await ask(second));
    await sweepSimoneAsks(env, at(20));
    expect(await read(running.id)).not.toHaveProperty("verdict");
    expect(await passedSecondRead(env, "west-peek-os", 31)).toBe(null);
  });
});

describe("the tool on a real turn", () => {
  const request = (route: string, user: string, data: unknown) => handleRequest(
    new Request(`http://localhost${route}`, { method: "POST", headers: { "x-wpos-dev-user": user, "content-type": "application/json" }, body: JSON.stringify(data) }),
    env,
  );

  async function session(chief: "wren" | "walker", user: string) {
    const made = await request(`/api/workforce/employees/aie_${chief}/messages`, user, { message: "Check the site is healthy" });
    const { id } = (await made.json()) as { id: string };
    const runId = await parkRun(env, {
      seat: "claude_code", runKind: "LOCAL_JOB", taskClass: "partner-session", purpose: "test turn", prompt: "test turn",
      modelAccess: "PUBLIC_MODEL_APPROVED", aiEmployeeId: `aie_${chief}`, workCardId: id, firmScope: "west-peek", maxSeconds: 600,
    });
    await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = 'mac-fixture', claimed_at = ?2, attempt_count = 1 WHERE id = ?1")
      .bind(runId, new Date().toISOString()).run();
    await env.WP_OS_DB.prepare("UPDATE partner_session SET current_run_id = ?2, source = 'SCHEDULE' WHERE work_card_id = ?1").bind(id, runId).run();
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'IN_PROGRESS' WHERE id = ?1").bind(id).run();
    return runId;
  }

  it("is Wren's and Walker's, and Walker's ask says so", async () => {
    for (const [chief, name] of [["wren", "Sequoia"], ["walker", "Scooter"]] as const) {
      const run = await session(chief, PARTNERS.find((p) => p.firstName === name)!.email);
      const res = await request("/api/subscription-seats/chief-tool", SUBSCRIPTION_CLAIMER_EMAIL,
        { run_id: run, attempt_count: 1, device_id: "mac-fixture", tool: "ask_simone", args: { ...FAULT, observed: `${chief} saw it` } });
      expect(await res.json()).toMatchObject({ ok: true, ask: { state: "QUEUED" } });
      expect(posted.at(-1)!.body).toMatchObject({ from: chief });
    }
  });
});
