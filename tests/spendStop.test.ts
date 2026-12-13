import { afterEach, describe, expect, it, vi } from "vitest";
import { pagesConfiguredNames, readResult, SPEND_STOP, spendIn } from "../scripts/duties/web-property-change.mjs";
import { SPEND_STOP as WORKER_SPEND_STOP } from "../src/worker/services/webPropertyChange";

/**
 * NOTHING THAT COSTS MONEY HAPPENS FROM AN EMAIL (owner, 13 Nov 2026). A run that reads as a purchase is a named stop
 * at the one place every model result is read — before any run happens.
 *
 * A PAID ITEM ONLY LISTED NEVER THROWS AWAY THE FREE WORK (13 Dec 2026, wc_66dc2168): Porter's plan for Scooter's
 * vote-code fix and staff CSV listed "Resend Pro", the whole plan was discarded and the card sat a week emailing
 * nobody. Nothing was bought then either; now the item rides on as a named "Not bought" line the partner reads.
 */
describe("money: a purchase run stops by name; a listed paid item is named and the free work goes on", () => {
  it("a purchase run stops the phase by name and nothing runs", () => {
    for (const script of ["buy-domain", "checkout", "plan-upgrade", "subscribe"]) {
      const run = readResult(JSON.stringify({ phase: "BUILD", status: "needs_runs", runs: [{ script, env: "production" }] }), "BUILD");
      expect(run.result?.status, script).toBe("failed");
      expect(String(run.result?.reason), "no run is made: the result is a stop, not a needs_runs").toContain(SPEND_STOP);
      expect(run.result?.runs, "the purchase run is not carried on").toBeUndefined();
    }
    // A purchase run beside a listed item is still the stop: listing never launders a buy.
    const both = readResult(JSON.stringify({ phase: "BUILD", status: "needs_runs", runs: [{ script: "buy-domain", env: "production" }], spend: [{ what: "a domain" }] }), "BUILD");
    expect(String(both.result?.reason)).toContain(SPEND_STOP);
  });

  it("a PLAN that lists a paid item keeps its plan, and the item is named as not bought in what was decided", () => {
    const plan = { phase: "PLAN", status: "ok", document: "Fix the code emails on the free route and build the staff CSV export.", publish_ready: true, decided: ["CSV: one row per confirmed vote"], spend: [{ what: "Resend Pro (about $20/month)", why: "more sends a day" }] };
    const read = readResult(JSON.stringify(plan), "PLAN");
    expect(read.result?.status, "the free work is not thrown away").toBe("ok");
    expect(read.result?.document).toBe(plan.document);
    const decided = read.result?.decided as string[];
    expect(decided).toHaveLength(2);
    expect(decided[0]).toMatch(/not bought/i);
    expect(decided[0]).toContain("Resend Pro");
    expect(decided[1]).toBe("CSV: one row per confirmed vote");
    expect(read.result?.spend, "nothing downstream can act on a spend list").toBeUndefined();
    expect(String(read.result?.reason ?? "")).not.toContain(SPEND_STOP);
  });

  it("a BUILD that lists a paid item keeps its PR, and the item is named in the proof", () => {
    const read = readResult(JSON.stringify({ phase: "BUILD", status: "ok", pr_url: "https://github.com/seq23/x/pull/1", proof: "npm run check green", spend: [{ what: "register westpeekstudio.com" }] }), "BUILD");
    expect(read.result).toMatchObject({ phase: "BUILD", status: "ok", pr_url: "https://github.com/seq23/x/pull/1" });
    expect(String(read.result?.proof)).toMatch(/not bought.*westpeekstudio\.com/i);
    expect(String(read.result?.proof)).toContain("npm run check green");
  });

  it("free work is untouched", () => {
    const free = readResult(JSON.stringify({ phase: "BUILD", status: "needs_runs", runs: [{ script: "load-beats", env: "preview", args: ["--env", "preview"] }] }), "BUILD");
    expect(free.result?.status).toBe("needs_runs");
    expect(spendIn({ runs: [{ script: "export-voters" }], spend: [] })).toEqual([]);
    expect(WORKER_SPEND_STOP, "the Worker holds the card on the Mac's own tag").toBe(SPEND_STOP);
  });
});

/** 13 Dec 2026: the key check threw "names is not defined" on every run that had a key the vault lacks. */
describe("the Pages key check reads the project's names", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("returns every var and binding name across environments, never a value", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ success: true, result: { deployment_configs: { production: { env_vars: { RESEND_API_KEY: { type: "secret_text" } }, d1_databases: { DB: {} } }, preview: { env_vars: { VOTER_TOKEN_SECRET: { type: "secret_text", value: "x" } } } } } }), { status: 200 }));
    const got = await pagesConfiguredNames("topbarz-voting", "token");
    expect(got.why).toBeNull();
    expect([...(got.names ?? [])].sort()).toEqual(["DB", "RESEND_API_KEY", "VOTER_TOKEN_SECRET"]);
  });
});
