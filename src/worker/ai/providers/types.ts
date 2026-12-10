/**
 * Provider adapter contract (D9: providers are configuration, not architecture).
 *
 * This directory is the ONLY place in the repo where provider SDKs, model API
 * hostnames, or bearer-token model calls may exist — enforced by
 * scripts/validate/no-direct-provider-calls.mjs (`npm run validate:ai-boundary`).
 *
 * An adapter's existence is NOT a verified vendor: live provider use is
 * UNPROVEN — CREDENTIAL GATE. Tests point adapters at fixtures/stubs, never
 * a real vendor.
 */

/**
 * An image sent to a model.
 *
 * Base64 rather than a URL on purpose: a URL would mean the provider fetching from us, which is an
 * inbound path this system does not have and does not want. The bytes go with the request, through
 * the same adapter, subject to the same egress decision.
 */
export interface ProviderImage {
  /** image/jpeg or image/png. */
  mediaType: string;
  dataBase64: string;
  /** What this is a picture of, so the model is not guessing. */
  label: string;
}

/** A document handed to a provider. Kept apart from an image: the wire formats differ. */
export interface ProviderDocument {
  mediaType: string;
  dataBase64: string;
  label: string;
}

export interface ProviderRequest {
  purpose: string;
  inputs: string[];
  /** Present only for vision work. An adapter that cannot see must refuse rather than ignore them. */
  images?: ProviderImage[];
  /**
   * Present only for document work — a deck, a term sheet. An adapter that cannot read one must
   * refuse rather than ignore it: silently dropping the attachment produces a confident answer
   * about a file the model never saw, which is worse than an error.
   */
  documents?: ProviderDocument[];
  model: string | null;
  capabilityRequirement?: string;
  /**
   * THE CALLER'S OWN VERIFIER, for an adapter that walks several models inside one attempt (14 Nov 2026). The router
   * still verifies whatever the adapter returns; this lets a multi-model lane (the free search lane) refuse one model's
   * answer and ask its next model, instead of returning the first answer and losing the whole lane to one bad writer.
   */
  verify?: (text: string) => string | null;
  /**
   * THE ANSWER'S JSON SCHEMA, when the caller asked for a shape (`runAi`'s `output`). The schema is already in the
   * prompt and every answer is checked at the boundary; an adapter whose API constrains decoding to a schema sends it
   * too (Anthropic `output_config.format`, Gemini `responseJsonSchema`). An adapter without one ignores it safely.
   */
  responseSchema?: { name: string; schema: Record<string, unknown> };
  /**
   * THIS CALLER'S OWN ASK, finally reaching the wire.
   *
   * `expectedOutputTokens` has always existed — it is what prices the run — and it stopped at the
   * cost estimate. Every adapter therefore sent the shared ceiling, so a 300-token classification
   * and an 8000-token brief were indistinguishable to the provider and to the clock. Absent, an
   * adapter falls back to `PROVIDER_MAX_OUTPUT_TOKENS` exactly as before, so nothing truncates: the
   * shared ceiling sits above every caller's ask in this repo.
   */
  maxOutputTokens?: number;
  /**
   * How long THIS attempt may take, from `chainBudget.ts`. Sized to the work asked for and shortened
   * to whatever is left of the run's total budget for finding a lane that answers. Absent, an
   * adapter falls back to `PROVIDER_TIMEOUT_MS`, which stays the absolute ceiling either way.
   */
  deadlineMs?: number;
}

export interface ProviderUsage {
  inputTokens: number;
  outputTokens: number;
  /** Actual billed cost in USD, when known (0 for the local adapter). */
  costUsd: number;
}

export interface ProviderResponse {
  text: string;
  model: string;
  usage: ProviderUsage;
  /**
   * WHY THE MODEL STOPPED, in three words the router can act on (19 Sep 2026).
   *
   * "length" means the reply hit its output cap. That reply is not a completion — it is the front
   * of an answer with the rest cut off — and treating it as one is how twelve 256-token briefs on
   * 18 Sep were recorded COMPLETED, failed the verifier, and never walked the chain to a lane that
   * could have written them. Every adapter maps its vendor's field (finish_reason, stop_reason,
   * finishReason) here; an adapter whose vendor says nothing leaves it undefined and the router
   * falls back to comparing the tokens used against the cap it sent.
   */
  finishReason?: "stop" | "length" | "other";
  /**
   * Set only when this answer came on a backup key because the first key was refused for credit or a usage limit
   * (the Anthropic lane, seq.taylor's key). runAi writes it as the named event ANTHROPIC_KEY_FAILOVER. Key NAMES only.
   */
  keyFailover?: { from: string; to: string; reason: string };
  /**
   * Set only on the direct Claude lane: the one spend row this billed call posted to the Boss OS pool (claudePool.ts).
   * `recorded: false` is written by runAi as the named event CLAUDE_SPEND_UNRECORDED. Key NAMES only.
   */
  poolSpend?: { recorded: boolean; id: string; key: "westpeek" | "seq"; why?: string };
}

export interface ProviderAdapter {
  complete(req: ProviderRequest): Promise<ProviderResponse>;
}
