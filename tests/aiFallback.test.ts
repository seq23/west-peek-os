import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { fakeLedger, ledgerEnv, POOL_YES } from "./helpers/claudePool";
import type { Actor } from "../src/worker/services/authorize";
import { runAi } from "../src/worker/ai/runAi";
import { isModelRetired, isProviderOutage, outageKind } from "../src/shared/ai/providerFailure";
import { directVendorRouteFor } from "../src/shared/ai/directVendorRoute";
import { credentialConfigured, credentialNameFor } from "../src/shared/ai/providerCredentials";

/**
 * A FALLBACK NOBODY HAS SEEN WORK IS NOT A FALLBACK.
 *
 * Every ACTIVE model in this firm sits behind OpenRouter, so until this suite existed, one expired
 * key or one bad hour at one company stopped the whole firm thinking. "Exists but nothing invokes
 * it" and "a guard that cannot reach what it governs" are the two named recurring defects in this
 * portfolio, and a failover lane is an easy place for both.
 *
 * So each of the five ways a provider can fail is produced here — a dead key, a 403 from a VALID
 * key, a 429, a 5xx, and a request that never answers — and in every one the assertion is not that
 * the fallback was CONFIGURED but that THE WORK COMPLETED, on the second vendor, with the handover
 * on the record.
 *
 * And the refusals are asserted too, because a fallback that engages on everything is its own
 * defect: a capability refusal must not be passed to a second vendor, and a vendor with no key
 * must not be tried at all.
 */

let t: TestDb;
let baseEnv: Env;

const MP_ACTOR: Actor = {
  type: "HUMAN",
  firmUserId: "fu_scooter_taylor",
  roles: ["MANAGING_PARTNER"],
  firmScopes: ["west-peek"],
};

/** The model the firm's pinned work actually runs on, and the one with a direct Anthropic lane. */
const PRIMARY_MODEL = "anthropic/claude-sonnet-5";

/**
 * A fetch stub that answers per HOST, so "OpenRouter is down and Anthropic is up" is expressible.
 * Records every host it was asked for, which is how the negative cases prove a vendor was NEVER
 * contacted rather than merely that the run failed.
 */
function hostRouter(routes: Record<string, () => Response | Promise<Response>>): {
  fetchImpl: typeof fetch;
  seen: string[];
} {
  const seen: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
    const host = new URL(url).host;
    seen.push(host);
    const handler = routes[host];
    if (!handler) throw new Error(`no stub for ${host} — the test did not expect this vendor to be called`);
    return handler();
  }) as unknown as typeof fetch;
  return { fetchImpl, seen };
}

const openRouterDown = (status: number) => () => new Response(JSON.stringify({ error: "down" }), { status });
const openRouterTimesOut = () => () => {
  // What an AbortSignal.timeout rejection looks like by the time executeAttempt catches it.
  throw new Error("The operation was aborted due to timeout");
};
const anthropicAnswers = (text: string) => () =>
  new Response(
    JSON.stringify({
      model: "claude-sonnet-5",
      content: [{ type: "text", text }],
      usage: { input_tokens: 120, output_tokens: 80 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

async function setFrontier(): Promise<void> {
  await t.db
    .prepare(
      `INSERT INTO budget_policy (id, firm_scope, cost_mode, privacy_mode, daily_cap_usd, per_run_cap_usd, set_by)
       VALUES (?1, 'west-peek', 'NORMAL', 'FRONTIER', 500, 500, 'fu_scooter_taylor')`,
    )
    .bind(`bp_${crypto.randomUUID()}`)
    .run();
}

async function routingFor(runId: string): Promise<{
  attempts: Array<{ provider_key: string; model: string; outcome: string; detail?: string }>;
  fallback_used: number;
  selected_provider_key: string | null;
  explanation: string;
}> {
  const row = await t.db
    .prepare("SELECT attempts_json, fallback_used, selected_provider_key, explanation FROM ai_run_routing WHERE ai_run_id = ?1")
    .bind(runId)
    .first<{ attempts_json: string; fallback_used: number; selected_provider_key: string | null; explanation: string }>();
  return { ...row!, attempts: JSON.parse(row!.attempts_json) };
}

/** Run the pinned frontier call: OpenRouter, claude-sonnet-5, which has a direct Anthropic lane. */
async function runPinned(env: Env, fetchImpl: typeof fetch) {
  return runAi(
    env,
    {
      purpose: "drafting for a partner",
      actor: MP_ACTOR,
      inputs: ["draft the summary"],
      sensitivity: "INTERNAL",
      budgetContext: { providerKey: "openrouter", preferredModel: PRIMARY_MODEL },
    },
    { fetchImpl },
  );
}

beforeAll(async () => {
  t = await createTestDb();
  baseEnv = makeTestEnv(t.db);
  await setFrontier();
});

afterAll(async () => {
  await disposeTestDb(t);
});

describe("the same model by a different road", () => {
  it("derives the vendor's own id from the OpenRouter id, and leaves open weights alone", () => {
    expect(directVendorRouteFor("anthropic/claude-sonnet-5")).toEqual({ providerKey: "anthropic", model: "claude-sonnet-5" });
    expect(directVendorRouteFor("openai/gpt-4o")).toEqual({ providerKey: "openai", model: "gpt-4o" });
    // An OpenRouter routing variant describes how OPENROUTER picks a host. It means nothing to the
    // vendor and must not be sent to it.
    expect(directVendorRouteFor("anthropic/claude-sonnet-5:nitro")).toEqual({ providerKey: "anthropic", model: "claude-sonnet-5" });
    // Perplexity's ids are namespaced at Perplexity too — bare `sonar` is HTTP 400 there.
    expect(directVendorRouteFor("perplexity/sonar")).toEqual({ providerKey: "perplexity", model: "perplexity/sonar" });
    // Open weights served by OpenRouter have no single vendor to fall back to. No guess is made.
    expect(directVendorRouteFor("qwen/qwen3-30b")).toBeNull();
    expect(directVendorRouteFor("@cf/ibm-granite/granite-4.0-h-micro")).toBeNull();
    expect(directVendorRouteFor("auto")).toBeNull();
  });

  it("names one credential per vendor, so one vendor being configured says nothing about another", () => {
    expect(credentialNameFor("openrouter")).toBe("OPENROUTER_API_KEY");
    expect(credentialNameFor("openai")).toBe("OPENAI_API_KEY");
    // WP_-prefixed deliberately: the bare name is reserved by the owner's vault.
    expect(credentialNameFor("anthropic")).toBe("WP_ANTHROPIC_API_KEY");
    expect(credentialNameFor("google")).toBe("WP_GEMINI_API_KEY");
    expect(credentialNameFor("perplexity")).toBe("PERPLEXITY_API_KEY");

    const onlyAnthropic = { WP_ANTHROPIC_API_KEY: "k" };
    expect(credentialConfigured(onlyAnthropic, "anthropic")).toBe(true);
    // THE DEFECT THIS REPLACES: one shared name reported all five vendors as configured together.
    expect(credentialConfigured(onlyAnthropic, "openai")).toBe(false);
    expect(credentialConfigured(onlyAnthropic, "google")).toBe(false);
    // The shared legacy name still configures anybody, so nothing set before this change broke.
    expect(credentialConfigured({ AI_PROVIDER_API_KEY: "k" }, "openai")).toBe(true);
  });
});

describe("failing over is the provider's failure, never the request's", () => {
  it("classifies each mode, and refuses to fail over on anything it does not recognise", () => {
    expect(isProviderOutage("provider_http_401")).toBe(true);
    expect(outageKind("provider_http_401")).toBe("AUTH_REJECTED");
    // A VALID key can be refused. Perplexity answers 403 to a chat-completions call — reporting
    // that as a bad credential would send somebody to rotate a key that is fine.
    expect(isProviderOutage("provider_http_403")).toBe(true);
    expect(outageKind("provider_http_403")).toBe("REFUSED_BY_VENDOR");
    expect(outageKind("provider_http_429")).toBe("RATE_LIMITED");
    expect(outageKind("provider_http_503")).toBe("VENDOR_ERROR");
    expect(outageKind("provider_http_404")).toBe("MODEL_NOT_SERVED");
    expect(outageKind("The operation was aborted due to timeout")).toBe("TIMEOUT_OR_NETWORK");
    expect(isProviderOutage("credential_missing:anthropic")).toBe(true);

    // A fact about the REQUEST. Asking a second vendor finds one willing to answer about a file it
    // never saw.
    expect(isProviderOutage("provider_cannot_read_documents:perplexity")).toBe(false);
    expect(isProviderOutage("provider_http_400")).toBe(false);
    expect(isProviderOutage("something nobody has classified")).toBe(false);
    expect(isProviderOutage("")).toBe(false);
  });
});

describe("the work completes on the fallback — each failure mode, end to end", () => {
  const cases: Array<[string, () => Response | Promise<Response>, string]> = [
    ["a dead key (401)", openRouterDown(401), "AUTH_REJECTED"],
    ["a valid key the vendor still refuses (403)", openRouterDown(403), "REFUSED_BY_VENDOR"],
    ["being rate limited (429)", openRouterDown(429), "RATE_LIMITED"],
    ["the vendor erroring (503)", openRouterDown(503), "VENDOR_ERROR"],
    ["nobody answering at all", openRouterTimesOut(), "TIMEOUT_OR_NETWORK"],
  ];

  for (const [name, openRouter, expectedKind] of cases) {
    it(`survives ${name} and finishes on Anthropic directly`, async () => {
      const { fetchImpl, seen } = hostRouter({
        "openrouter.ai": openRouter,
        "api.anthropic.com": anthropicAnswers("the summary, written by the fallback"),
      });
      const env = makeTestEnv(t.db, { OPENROUTER_API_KEY: "or-key", WP_ANTHROPIC_API_KEY: "ant-key" });
      const { run } = await runPinned(env, fetchImpl);

      // THE ASSERTION THAT MATTERS: the work got done, not that a lane was configured.
      expect(run.status).toBe("COMPLETED");
      expect(run.output_text).toBe("the summary, written by the fallback");
      // On the vendor's own id for the same model — not a cheaper stand-in.
      expect(run.model).toBe("claude-sonnet-5");
      expect(seen).toContain("api.anthropic.com");

      const routing = await routingFor(run.id);
      expect(routing.fallback_used).toBe(1);
      const handover = routing.attempts.find((a) => a.outcome === "FAILED_OVER")!;
      expect(handover.provider_key).toBe("openrouter");
      expect(handover.detail).toContain(expectedKind);
      // The failure is preserved, never tidied away by the recovery.
      expect(routing.attempts.some((a) => a.outcome === "COMPLETED")).toBe(true);
      expect(routing.selected_provider_key).toBe("anthropic");
    });
  }

  it("says on the run, before anything fails, that a direct lane is standing by", async () => {
    const { fetchImpl } = hostRouter({
      "openrouter.ai": () =>
        new Response(
          JSON.stringify({ model: PRIMARY_MODEL, choices: [{ message: { content: "fine" } }], usage: { prompt_tokens: 5, completion_tokens: 5 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    const env = makeTestEnv(t.db, { OPENROUTER_API_KEY: "or-key", WP_ANTHROPIC_API_KEY: "ant-key" });
    const { run } = await runPinned(env, fetchImpl);
    expect(run.status).toBe("COMPLETED");
    const routing = await routingFor(run.id);
    expect(routing.explanation).toContain("anthropic/claude-sonnet-5");
    expect(routing.explanation).toContain("engages only if the provider itself fails");
    expect(routing.fallback_used).toBe(0);
  });
});

describe("what must NOT fail over", () => {
  it("does not try a second vendor when the vendor has no key — it fails loudly instead", async () => {
    const { fetchImpl, seen } = hostRouter({ "openrouter.ai": openRouterDown(503) });
    // No WP_ANTHROPIC_API_KEY. A provider with no key is invisible, not enabled-but-broken.
    const env = makeTestEnv(t.db, { OPENROUTER_API_KEY: "or-key" });
    const { run } = await runPinned(env, fetchImpl);

    expect(run.status).toBe("BLOCKED_DEFERRED");
    expect(run.failure_reason).toContain("provider_http_503");
    /*
     * THE ASSERTION THAT MATTERS, AND IT IS UNCHANGED: the vendor with no key was NEVER CONTACTED.
     * A provider with no credential is invisible, not enabled-and-broken.
     *
     * What has changed is what happens afterwards. Since 0184 the chain keeps going to any other
     * adequate lane that IS credentialled — "fall back to one that is working" — so other OpenRouter
     * models were tried here and the routing record says a handover happened. They were all behind
     * the same 503, so the run still ends BLOCKED_DEFERRED with the honest reason, which is the
     * behaviour this test was written to protect. Asserting fallback_used = 0 would now be asserting
     * that the firm gives up early.
     */
    expect(seen).not.toContain("api.anthropic.com");
    const routing = await routingFor(run.id);
    expect(routing.explanation).not.toContain("Direct-vendor fallback is available");
    expect(routing.attempts.every((a) => a.provider_key !== "anthropic")).toBe(true);
  });

  it("does not hand a request-shaped failure to another vendor", async () => {
    // 400 is a malformed REQUEST. It is malformed everywhere; spraying it across vendors finds
    // four ways to be wrong and burns four bills doing it.
    const { fetchImpl, seen } = hostRouter({
      "openrouter.ai": openRouterDown(400),
      "api.anthropic.com": anthropicAnswers("should never be reached"),
    });
    const env = makeTestEnv(t.db, { OPENROUTER_API_KEY: "or-key", WP_ANTHROPIC_API_KEY: "ant-key" });
    const { run } = await runPinned(env, fetchImpl);

    expect(run.status).toBe("BLOCKED_DEFERRED");
    expect(seen).not.toContain("api.anthropic.com");
    expect(run.output_text ?? "").toBe("");
  });

  it("fails loudly rather than quietly, when even the fallback is down", async () => {
    const { fetchImpl } = hostRouter({
      "openrouter.ai": openRouterDown(500),
      "api.anthropic.com": openRouterDown(500),
    });
    const env = makeTestEnv(t.db, { OPENROUTER_API_KEY: "or-key", WP_ANTHROPIC_API_KEY: "ant-key" });
    const { run } = await runPinned(env, fetchImpl);

    expect(run.status).toBe("BLOCKED_DEFERRED");
    const routing = await routingFor(run.id);
    // Both attempts are on the record. A failover never hides a provider failure.
    expect(routing.attempts.filter((a) => a.outcome === "FAILED_OVER" || a.outcome === "FAILED").length).toBe(2);
    expect(routing.attempts.map((a) => a.provider_key)).toEqual(["openrouter", "anthropic"]);
  });
});

describe("a fallback may never be a quality downgrade", () => {
  it("lands an instruction on a reasoning model even when the primary is down", async () => {
    // A first read is READING (kind 3) since draft 3: it starts on the free lanes, so lane rests left by the cases
    // above must not decide this one. Every free lane and the paid primary fail here; a reasoning model catches it.
    await t.db.prepare("DELETE FROM provider_lane_health").run();
    const { fetchImpl } = hostRouter({
      "openrouter.ai": openRouterDown(429),
      "api.anthropic.com": anthropicAnswers("read the instruction"),
    });
    const env = makeTestEnv(t.db, { OPENROUTER_API_KEY: "or-key", WP_ANTHROPIC_API_KEY: "ant-key" });
    const { run } = await runAi(
      env,
      {
        purpose: "read what the partner asked for",
        actor: MP_ACTOR,
        inputs: ["do the thing I described"],
        sensitivity: "INTERNAL",
        budgetContext: { interpretation: true },
      },
      { fetchImpl },
    );

    expect(run.status).toBe("COMPLETED");
    // The model that ran must itself be one the catalogue records as able to reason. The cheap
    // tier is 40x cheaper and sitting right there; it must not be what catches this.
    const reasoning = await t.db
      .prepare("SELECT supports_reasoning FROM provider_model WHERE model IN (?1, ?2)")
      .bind(run.model, `anthropic/${run.model}`)
      .first<{ supports_reasoning: number }>();
    expect(reasoning?.supports_reasoning).toBe(1);
    expect(run.model).not.toContain("@cf/");
  });

  it("keeps the promoted Workers AI models away from an instruction entirely", async () => {
    // Migration 0177 promotes all three to ACTIVE, deliberately. All three record
    // supports_reasoning = 0, and this asserts that bar still holds AFTER the promotion rather
    // than assuming the filter added earlier still covers them.
    const active = await t.db
      .prepare("SELECT model, status, supports_reasoning FROM provider_model WHERE provider_id = 'prov_workers_ai'")
      .all<{ model: string; status: string; supports_reasoning: number }>();
    expect(active.results.length).toBe(3);
    for (const m of active.results) {
      // Migration 0321: Cloudflare retired qwen3-30b on 20 Nov 2026; the other two stay ACTIVE.
      expect(m.status).toBe(m.model === "@cf/qwen/qwen3-30b-a3b-fp8" ? "DEPRECATED" : "ACTIVE");
      expect(m.supports_reasoning).toBe(0);
    }

    const { fetchImpl } = hostRouter({
      "openrouter.ai": () =>
        new Response(
          JSON.stringify({ model: PRIMARY_MODEL, choices: [{ message: { content: "interpreted" } }], usage: { prompt_tokens: 5, completion_tokens: 5 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    const env = makeTestEnv(t.db, {
      OPENROUTER_API_KEY: "or-key",
      // The binding present, so the cheap tier is genuinely available and genuinely cheapest.
      AI: { run: async () => ({ response: "cheap" }) } as unknown as Env["AI"],
    });
    const { run } = await runAi(
      env,
      {
        purpose: "read what the partner asked for",
        actor: MP_ACTOR,
        inputs: ["do the thing I described"],
        sensitivity: "INTERNAL",
        budgetContext: { interpretation: true },
      },
      { fetchImpl },
    );
    expect(run.status).toBe("COMPLETED");
    expect(run.model).not.toContain("@cf/");
  });
});

describe("a price nobody read may not decide anything", () => {
  beforeEach(async () => {
    await t.db.prepare("DELETE FROM provider_pricing_snapshot WHERE id LIKE 'pps_test_%'").run();
    await t.db.prepare("DELETE FROM provider_model WHERE id LIKE 'pm_test_%'").run();
  });

  /** A model that is ACTIVE, egress-allowed, and cheaper than anything real. */
  async function plantCheapModel(pricingState: string): Promise<void> {
    /*
     * ONE VARIABLE AT A TIME. These four cases are about PRICE PROVENANCE and nothing else, so the
     * lane-health tiering added in 0184 is cleared first — otherwise the planted lane loses for a
     * second, correct reason (it has never completed a run) and the negative proof below would pass
     * or fail for something other than the thing it names. Lane health has its own tests.
     */
    await t.db.prepare("DELETE FROM provider_lane_health").run();
    await t.db
      .prepare(
        `INSERT INTO provider_model (id, provider_id, model, display_name, capabilities_json, context_window,
            max_output_tokens, supports_tools, supports_reasoning, max_data_class, pricing_state,
            pricing_source_note, status, registered_by, firm_scope)
         VALUES ('pm_test_bait', 'prov_openrouter', 'test/bait', 'Bait', '["text-completion"]', 8000, 1024,
                 0, 0, 'INTERNAL', ?1, 'planted by the test', 'ACTIVE', 'system', 'west-peek')`,
      )
      .bind(pricingState)
      .run();
    await t.db
      .prepare(
        `INSERT INTO provider_pricing_snapshot (id, provider_id, model, input_per_mtok_usd, output_per_mtok_usd, request_usd, captured_at)
         VALUES ('pps_test_bait', 'prov_openrouter', 'test/bait', 0.000001, 0.000001, 0, '2026-09-17T00:00:00.000Z')`,
      )
      .run();
  }

  async function cheapestChosen(): Promise<string> {
    const { fetchImpl } = hostRouter({
      "openrouter.ai": () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "x" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    const env = makeTestEnv(t.db, { OPENROUTER_API_KEY: "or-key" });
    const { run } = await runAi(
      env,
      { purpose: "routine drafting", actor: MP_ACTOR, inputs: ["draft"], sensitivity: "INTERNAL", budgetContext: { providerKey: "openrouter" } },
      { fetchImpl },
    );
    return run.model ?? "";
  }

  it("refuses to let a placeholder price win, however cheap the number is", async () => {
    await plantCheapModel("ILLUSTRATIVE");
    // This is migration 0158 exactly: one pricing row, no evaluation, no vendor figure, and by
    // that row alone the model became "cheapest adequate" for every unpinned call in the firm.
    expect(await cheapestChosen()).not.toBe("test/bait");
  });

  it("and the NEGATIVE PROOF: the same row wins the moment somebody actually reads the price", async () => {
    await plantCheapModel("SOURCED");
    // Nothing changed but the provenance. If this does not flip, the guard above is passing for
    // some other reason and proves nothing.
    expect(await cheapestChosen()).toBe("test/bait");
  });

  it("refuses a model the catalogue has not made ACTIVE, whatever its price says", async () => {
    await plantCheapModel("SOURCED");
    await t.db.prepare("UPDATE provider_model SET status = 'BENCH' WHERE id = 'pm_test_bait'").run();
    // A pricing row alone used to be enough: selection read provider_pricing_snapshot and never
    // looked at status. That is how three BENCH Workers AI models took every unpinned call.
    expect(await cheapestChosen()).not.toBe("test/bait");
  });

  it("still honours a model somebody NAMED, because a pin is a decision and not a price", async () => {
    await plantCheapModel("ILLUSTRATIVE");
    const { fetchImpl } = hostRouter({
      "openrouter.ai": () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "x" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    const env = makeTestEnv(t.db, { OPENROUTER_API_KEY: "or-key" });
    const { run } = await runAi(
      env,
      {
        purpose: "routine drafting",
        actor: MP_ACTOR,
        inputs: ["draft"],
        sensitivity: "INTERNAL",
        budgetContext: { providerKey: "openrouter", preferredModel: "test/bait" },
      },
      { fetchImpl },
    );
    expect(run.model).toBe("test/bait");
  });
});

describe("the per-search fee is part of the price", () => {
  it("records the $0.005 a search request costs, which was modelled as zero", async () => {
    const row = await t.db
      .prepare(
        `SELECT request_usd FROM provider_pricing_snapshot
          WHERE provider_id = 'prov_openrouter' AND model = 'perplexity/sonar'
          ORDER BY captured_at DESC LIMIT 1`,
      )
      .first<{ request_usd: number }>();
    expect(row?.request_usd).toBe(0.005);

    // And it reaches the estimate: a short search call's fee dominates its tokens.
    const { fetchImpl } = hostRouter({
      "openrouter.ai": () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "found it" } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    const env = makeTestEnv(t.db, { OPENROUTER_API_KEY: "or-key" });
    const { run } = await runAi(
      env,
      {
        purpose: "look something up",
        actor: MP_ACTOR,
        inputs: ["what happened"],
        sensitivity: "PUBLIC",
        budgetContext: { providerKey: "openrouter", preferredModel: "perplexity/sonar" },
      },
      { fetchImpl },
    );
    const estimate = JSON.parse(run.cost_estimate_json) as { estimated_cost_usd: number };
    expect(estimate.estimated_cost_usd).toBeGreaterThanOrEqual(0.005);
  });
});

describe("a model the vendor retired", () => {
  const CF = "provider_failure:5028: @cf/qwen/qwen3-30b-a3b-fp8 was deprecated on 2026-11-20. See the model catalog for alternatives: https://developers.cloudflare.com/workers-ai/models/";
  it("is an outage of that lane, named MODEL_RETIRED, on the vendor's code or its dated sentence", () => {
    for (const r of [CF, CF.replace("provider_failure:", ""), "model x was retired on 2026-01-02"]) {
      expect(isModelRetired(r), r).toBe(true);
      expect(isProviderOutage(r), r).toBe(true);
      expect(outageKind(r), r).toBe("MODEL_RETIRED");
    }
  });
  it("is not read into a reply that merely mentions deprecation, nor a malformed answer", () => {
    for (const r of ["provider_malformed_response", "verifier_rejected:the brief says the API was deprecated", "provider_http_400:deprecated parameter"]) {
      expect(isModelRetired(r), r).toBe(false);
    }
  });
});


describe("a chief's run stays on West Peek's own key (coordinator ruling 9 Dec 2026)", () => {
  it("Wren's run: West Peek's key out of credit is WEST_PEEK_KEY_REFUSED on record and seq.taylor's key is never sent", async () => {
    const keys: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
      if (new URL(url).host === "openrouter.ai") return openRouterDown(503)();
      const key = new Headers(init?.headers).get("x-api-key") ?? "";
      keys.push(key);
      if (key === "seq-key") return anthropicAnswers("answered on seq.taylor's key")();
      return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits." } }), { status: 400 });
    }) as unknown as typeof fetch;
    const env = makeTestEnv(t.db, { OPENROUTER_API_KEY: "or-key", WP_ANTHROPIC_API_KEY: "ant-key", WP_ANTHROPIC_API_KEY_SEQ: "seq-key" } as Partial<Env>);
    const { run } = await runAi(
      env,
      { purpose: "drafting for a partner", actor: { ...MP_ACTOR }, aiEmployeeId: "aie_wren", inputs: ["draft the summary"], sensitivity: "INTERNAL", budgetContext: { providerKey: "openrouter", preferredModel: PRIMARY_MODEL } },
      { fetchImpl },
    );
    expect(keys, "West Peek's own key was asked").toContain("ant-key");
    expect(keys, "seq.taylor's key never sent on a chief's run").not.toContain("seq-key");
    expect(run.output_text ?? "").not.toContain("seq.taylor");
    expect(run.status).not.toBe("COMPLETED");
    const named = await t.db.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'WEST_PEEK_KEY_REFUSED' AND object_id = ?1").bind(run.id).first<{ n: number }>();
    expect(named!.n, "the named event for the refused key").toBe(1);
  });

  it("the same run for nobody's chief still has seq.taylor's key as the credit backup (#685 unchanged)", async () => {
    const keys: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
      if (new URL(url).host === "openrouter.ai") return openRouterDown(503)();
      const key = new Headers(init?.headers).get("x-api-key") ?? "";
      keys.push(key);
      if (key === "seq-key") return anthropicAnswers("answered on the backup key")();
      return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits." } }), { status: 400 });
    }) as unknown as typeof fetch;
    const env = makeTestEnv(t.db, { OPENROUTER_API_KEY: "or-key", WP_ANTHROPIC_API_KEY: "ant-key", WP_ANTHROPIC_API_KEY_SEQ: "seq-key" } as Partial<Env>);
    const { run } = await runPinned(env, fetchImpl);
    expect(keys).toEqual(["ant-key", "seq-key"]);
    expect(run.status).toBe("COMPLETED");
    // The move onto seq.taylor's key is a named event on this run, never only a console line (10 Dec 2026).
    const ev = await t.db.prepare("SELECT payload_json FROM event_record WHERE event_type = 'ANTHROPIC_KEY_FAILOVER' AND object_id = ?1").bind(run.id).all<{ payload_json: string }>();
    expect(ev.results.length, "one ANTHROPIC_KEY_FAILOVER event").toBe(1);
    const payload = JSON.parse(ev.results[0]!.payload_json) as Record<string, unknown>;
    expect(payload).toMatchObject({ from: "WP_ANTHROPIC_API_KEY", to: "WP_ANTHROPIC_API_KEY_SEQ", outcome: "answered" });
    expect(ev.results[0]!.payload_json, "key names only, never key text").not.toMatch(/ant-key|seq-key/);
  });

  it("both keys refused: the failover is still a named event, the run is not COMPLETED", async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
      if (new URL(url).host === "openrouter.ai") return openRouterDown(503)();
      return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits." } }), { status: 400 });
    }) as unknown as typeof fetch;
    const env = makeTestEnv(t.db, { OPENROUTER_API_KEY: "or-key", WP_ANTHROPIC_API_KEY: "ant-key", WP_ANTHROPIC_API_KEY_SEQ: "seq-key" } as Partial<Env>);
    const { run } = await runPinned(env, fetchImpl);
    expect(run.status).not.toBe("COMPLETED");
    const ev = await t.db.prepare("SELECT payload_json FROM event_record WHERE event_type = 'ANTHROPIC_KEY_FAILOVER' AND object_id = ?1").bind(run.id).all<{ payload_json: string }>();
    expect(ev.results.length).toBe(1);
    expect(JSON.parse(ev.results[0]!.payload_json)).toMatchObject({ outcome: "failed" });
    expect(ev.results[0]!.payload_json).not.toMatch(/ant-key|seq-key/);
  });

  it("no backup key: a credit refusal writes no failover event", async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
      if (new URL(url).host === "openrouter.ai") return openRouterDown(503)();
      return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }), { status: 400 });
    }) as unknown as typeof fetch;
    const env = makeTestEnv(t.db, { OPENROUTER_API_KEY: "or-key", WP_ANTHROPIC_API_KEY: "ant-key" } as Partial<Env>);
    const { run } = await runPinned(env, fetchImpl);
    const ev = await t.db.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'ANTHROPIC_KEY_FAILOVER' AND object_id = ?1").bind(run.id).first<{ n: number }>();
    expect(ev!.n).toBe(0);
  });
});

describe("the Boss OS Claude pool on the real run path (Open Loops row x8dfeg, 10 Dec 2026)", () => {
  const anthropicOnly = (keys: string[]) => (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
    if (new URL(url).host === "openrouter.ai") return openRouterDown(503)();
    keys.push(new Headers(init?.headers).get("x-api-key") ?? "");
    return anthropicAnswers("answered on the direct lane")();
  }) as unknown as typeof fetch;

  it("the pool says no: Anthropic is never called and the run does not complete on it", async () => {
    const keys: string[] = [];
    const ledger = fakeLedger({ answer: () => new Response(JSON.stringify({ ok: true, data: { ...POOL_YES, allow: false, stop: "MACHINE_DAY_CEILING", line: "west-peek used its $30" } }), { status: 200 }) });
    const env = makeTestEnv(t.db, { ...ledgerEnv(ledger), OPENROUTER_API_KEY: "or-key", WP_ANTHROPIC_API_KEY: "ant-key" } as Partial<Env>);
    const { run } = await runPinned(env, anthropicOnly(keys));
    expect(keys).toEqual([]);
    expect(run.status).not.toBe("COMPLETED");
    expect(ledger.posts).toEqual([]);
  });

  it("a billed call whose spend row the pool refuses is a named CLAUDE_SPEND_UNRECORDED event on the run", async () => {
    const keys: string[] = [];
    const ledger = fakeLedger({ spend: () => new Response("{}", { status: 400 }) });
    const env = makeTestEnv(t.db, { ...ledgerEnv(ledger), OPENROUTER_API_KEY: "or-key", WP_ANTHROPIC_API_KEY: "ant-key" } as Partial<Env>);
    const { run } = await runPinned(env, anthropicOnly(keys));
    expect(keys).toEqual(["ant-key"]);
    expect(run.status).toBe("COMPLETED");
    const ev = await t.db.prepare("SELECT payload_json FROM event_record WHERE event_type = 'CLAUDE_SPEND_UNRECORDED' AND object_id = ?1").bind(run.id).all<{ payload_json: string }>();
    expect(ev.results.length, "one CLAUDE_SPEND_UNRECORDED event").toBe(1);
    expect(ev.results[0]!.payload_json).toMatch(/westpeek/);
    expect(ev.results[0]!.payload_json, "key names only").not.toMatch(/ant-key|test-ledger-token/);
  });

  it("a billed call the pool takes writes no CLAUDE_SPEND_UNRECORDED event and posts one row", async () => {
    const keys: string[] = [];
    const ledger = fakeLedger();
    const env = makeTestEnv(t.db, { ...ledgerEnv(ledger), OPENROUTER_API_KEY: "or-key", WP_ANTHROPIC_API_KEY: "ant-key" } as Partial<Env>);
    const { run } = await runPinned(env, anthropicOnly(keys));
    expect(run.status).toBe("COMPLETED");
    expect(ledger.posts).toHaveLength(1);
    const n = await t.db.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'CLAUDE_SPEND_UNRECORDED' AND object_id = ?1").bind(run.id).first<{ n: number }>();
    expect(n!.n).toBe(0);
  });
});
