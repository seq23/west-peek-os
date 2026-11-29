// THE SITES PAGE (28 Nov 2026, her yes): who may change a chief's list, what an address may be, and the Mac's
// "Sign in" window. Fixture addresses only.
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { PARTNERS } from "../src/shared/registry/partners";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { siteOrigin } from "../src/worker/services/chiefSites";
import { openSignInWindow, profileDir, profileHolder } from "../scripts/chiefs/browser.mjs";
import { readJudgement } from "../scripts/chiefs/effect-judge.mjs";
import { judgeClaudeArgs } from "../scripts/duties/partner-session.mjs";
// @ts-expect-error — a plain .mjs script with no type declarations.
import { pullChiefSignIns } from "../scripts/claimer/local-job-claimer.mjs";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

const owner = PARTNERS.find((partner) => partner.firstName === "Sequoia")!;
const scooter = PARTNERS.find((partner) => partner.firstName === "Scooter")!;
let db: TestDb;
let env: Env;

function post(path: string, user: string, data: unknown) {
  return handleRequest(new Request("https://fixture.example" + path, {
    method: "POST", headers: { "x-wpos-dev-user": user, "content-type": "application/json" }, body: JSON.stringify(data),
  }), env);
}
const get = (path: string, user: string) => handleRequest(new Request("https://fixture.example" + path, { headers: { "x-wpos-dev-user": user } }), env);
const sites = (chief: string, user: string, data: unknown) => post(`/api/workforce/employees/${chief}/sites`, user, data);

beforeAll(async () => { db = await createTestDb(); });
beforeEach(async () => {
  await db.db.batch([db.db.prepare("DELETE FROM chief_site"), db.db.prepare("DELETE FROM chief_site_sign_in"),
    db.db.prepare("UPDATE owner_operating_control SET stopped = 0 WHERE id = 1")]);
  env = makeTestEnv(db.db);
});
afterAll(async () => { if (db) await disposeTestDb(db); });

it("an address is an exact https origin; a path, http, credentials or the OS itself is refused", () => {
  expect(siteOrigin("app.example.com")).toBe("https://app.example.com");
  expect(siteOrigin("https://app.example.com/")).toBe("https://app.example.com");
  expect(siteOrigin("https://app.example.com:8443")).toBe("https://app.example.com:8443");
  for (const bad of ["http://app.example.com", "https://app.example.com/inbox", "https://u:p@app.example.com", "https://app.example.com/?a=1",
    "https://os.joinwestpeek.com", "localhost", "javascript:alert(1)", ""]) expect(siteOrigin(bad)).toBeNull();
});

it("empty by default; the owner adds, changes and removes sites for BOTH chiefs, each change one event", async () => {
  const empty = await (await get("/api/workforce/employees/aie_wren/sites", owner.email)).json() as { sites: unknown[] };
  expect(empty.sites).toEqual([]);
  for (const chief of ["aie_wren", "aie_walker"]) {
    expect((await sites(chief, owner.email, { operation: "add", origin: "https://crm.example.com", private: true })).status).toBe(200);
    expect((await sites(chief, owner.email, { operation: "mode", origin: "https://crm.example.com", mode: "ASK" })).status).toBe(200);
  }
  const walker = await (await get("/api/workforce/employees/aie_walker/sites", owner.email)).json() as { sites: { origin: string; mode: string; private: boolean }[] };
  expect(walker.sites).toEqual([{ origin: "https://crm.example.com", mode: "ASK", private: true, last_used_at: null }]);
  expect((await sites("aie_walker", owner.email, { operation: "remove", origin: "https://crm.example.com" })).status).toBe(200);
  const { results } = await db.db.prepare("SELECT event_type FROM event_record WHERE event_type LIKE 'chief.site_%' AND object_id = 'aie_walker' ORDER BY rowid").all<{ event_type: string }>();
  expect(results.map((r) => r.event_type).slice(-3)).toEqual(["chief.site_added", "chief.site_mode_changed", "chief.site_removed"]);
});

it("a site is added Read only unless a mode is chosen", async () => {
  await sites("aie_wren", owner.email, { operation: "add", origin: "docs.example.com" });
  const row = await db.db.prepare("SELECT mode, private FROM chief_site WHERE origin = 'https://docs.example.com'").first<{ mode: string; private: number }>();
  expect(row).toEqual({ mode: "READ", private: 0 });
});

it("Scooter edits Walker's list with his typed yes, never Wren's; nobody else edits at all", async () => {
  expect((await sites("aie_walker", scooter.email, { operation: "add", origin: "https://bank.example.com" })).status).toBe(403);
  expect((await sites("aie_walker", scooter.email, { operation: "add", origin: "https://bank.example.com", consent: "yes" })).status).toBe(200);
  expect((await sites("aie_wren", scooter.email, { operation: "add", origin: "https://bank.example.com", consent: "yes" })).status).toBe(404);
  expect((await sites("aie_porter", owner.email, { operation: "add", origin: "https://bank.example.com" })).status).toBe(404);
  expect([401, 404]).toContain((await sites("aie_wren", "stranger@example.com", { operation: "add", origin: "https://bank.example.com" })).status);
});

it("Sign in is the chief's own partner's: Scooter signs Walker in, the owner signs Wren in", async () => {
  await sites("aie_walker", owner.email, { operation: "add", origin: "https://mail.example.com" });
  expect((await sites("aie_walker", owner.email, { operation: "sign_in", origin: "https://mail.example.com" })).status).toBe(403);
  expect((await sites("aie_walker", scooter.email, { operation: "sign_in", origin: "https://mail.example.com", consent: "yes" })).status).toBe(200);
  expect((await sites("aie_wren", owner.email, { operation: "sign_in", origin: "https://mail.example.com" })).status).toBe(404);
});

it("adding a site while the owner has stopped the OS is refused", async () => {
  await db.db.prepare("UPDATE owner_operating_control SET stopped = 1 WHERE id = 1").run();
  expect((await sites("aie_wren", owner.email, { operation: "add", origin: "https://crm.example.com" })).status).toBe(409);
});

it("the Mac opens the window for a pending sign-in and says how it went; a removed site's request is never opened", async () => {
  await sites("aie_wren", owner.email, { operation: "add", origin: "https://crm.example.com" });
  await sites("aie_wren", owner.email, { operation: "add", origin: "https://gone.example.com" });
  await sites("aie_wren", owner.email, { operation: "sign_in", origin: "https://crm.example.com" });
  await sites("aie_wren", owner.email, { operation: "sign_in", origin: "https://gone.example.com" });
  await sites("aie_wren", owner.email, { operation: "remove", origin: "https://gone.example.com" });
  expect((await post("/api/subscription-seats/chief-sign-ins/pending", owner.email, {})).status).toBe(403);
  const opened: unknown[] = [];
  const call = async (path: string, body: unknown) => {
    const response = await post(path, SUBSCRIPTION_CLAIMER_EMAIL, body);
    return { status: response.status, body: await response.json() };
  };
  const done = await pullChiefSignIns({ call, open: (row: unknown) => { opened.push(row); return { ok: false, detail: "Google Chrome is not installed on the Mac." }; } });
  expect(opened).toEqual([{ chief: "wren", origin: "https://crm.example.com" }]);
  expect(done).toHaveLength(1);
  const row = await db.db.prepare("SELECT status, detail FROM chief_site_sign_in WHERE origin = 'https://crm.example.com'").first();
  expect(row).toEqual({ status: "FAILED", detail: "Google Chrome is not installed on the Mac." });
});

it("the sign-in window is the chief's own profile at the exact origin, and a missing Chrome is a failure", () => {
  const spawned: { cmd: string; args: string[] }[] = [];
  const deps = { home: "/h", mkdir: () => {}, exists: () => true, spawn: (cmd: string, args: string[]) => { spawned.push({ cmd, args }); return { unref() {}, on() {} }; } };
  expect(openSignInWindow({ chief: "walker", origin: "https://mail.example.com" }, deps).ok).toBe(true);
  expect(spawned[0]!.args).toEqual([`--user-data-dir=${profileDir("walker", "/h")}`, "--no-first-run", "--no-default-browser-check", "--new-window", "https://mail.example.com"]);
  expect(profileDir("walker", "/h")).toBe("/h/.west-peek-os/chiefs/walker/chrome");
  expect(openSignInWindow({ chief: "walker", origin: "https://mail.example.com/x" }, deps).ok).toBe(false);
  expect(openSignInWindow({ chief: "walker", origin: "https://mail.example.com" }, { ...deps, exists: () => false })).toEqual({ ok: false, detail: "Google Chrome is not installed on the Mac." });
});

it("Sign in is refused in plain words while a live Chrome holds the profile; a dead holder's stale lock is not in the way", () => {
  const spawned: string[][] = [];
  const base = { home: "/h", mkdir: () => {}, exists: () => true, readlink: () => "mac.local-4242", spawn: (_: string, args: string[]) => { spawned.push(args); return { unref() {}, on() {} }; } };
  const live = openSignInWindow({ chief: "wren", origin: "https://mail.example.com" }, { ...base, kill: () => true });
  expect(live.ok).toBe(false);
  expect(live.detail).toMatch(/^Wren's browser is already open/);
  expect(spawned).toHaveLength(0);
  const otherUser = { ...base, kill: () => { throw Object.assign(new Error("perm"), { code: "EPERM" }); } };
  expect(profileHolder("/h/x", otherUser)).toBe(4242);
  const dead = { ...base, kill: () => { throw Object.assign(new Error("gone"), { code: "ESRCH" }); } };
  expect(profileHolder("/h/x", dead)).toBeNull();
  expect(openSignInWindow({ chief: "wren", origin: "https://mail.example.com" }, dead).ok).toBe(true);
  expect(spawned).toHaveLength(1);
});

it("the second judge's answer is one allowed word or nothing, and its Claude call has no tools at all", () => {
  expect(readJudgement('{"effect":"send"}')).toBe("send");
  expect(readJudgement('Thinking... {"effect":"ordinary"} then {"effect":"delete"}')).toBe("delete");
  expect(readJudgement('{"effect":"allow"}')).toBeNull();
  expect(readJudgement("Sure, it is fine.")).toBeNull();
  expect(readJudgement("")).toBeNull();
  const args = judgeClaudeArgs("sonnet");
  expect(args[args.indexOf("--tools") + 1]).toBe("");
  expect(args).toEqual(expect.arrayContaining(["--strict-mcp-config", "--safe-mode", "--no-session-persistence"]));
});
