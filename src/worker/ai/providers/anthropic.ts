import { providerHttpError } from "./httpError";
import type { ProviderAdapter, ProviderRequest, ProviderResponse } from "./types";
import { PROVIDER_TIMEOUT_MS } from "./timeout";
import { PROVIDER_MAX_OUTPUT_TOKENS } from "./outputCeiling";
import { finishReasonFrom } from "./finishReason";
import { CLAUDE_SPEND_UNRECORDED, poolRefusal, type ClaudePool, type PoolKey, type SpendResult } from "./claudePool";

/**
 * Anthropic Messages API adapter — a DIRECT vendor lane, used only when OpenRouter cannot serve a
 * call (P16 failover).
 *
 * WHY THIS EXISTS RATHER THAN `httpExternal`. The generic adapter posts `{model, purpose, inputs}`
 * to `{baseUrl}/complete` and expects `{text, model, usage}` back. No vendor on earth speaks that
 * protocol — it is a shape invented for a fixture. Pointing it at api.anthropic.com produces a 404,
 * which meant the "fallback" for four of the owner's five vendors could not have completed a single
 * call. A fallback that cannot be reached is the defect this file closes.
 *
 * Wire contract implemented: POST /v1/messages, `x-api-key` + `anthropic-version` headers, a system
 * string and one user message, `content[0].text` out, `usage.input_tokens` / `usage.output_tokens`.
 * Anthropic does not return a price, so `costUsd` is 0 and runAi prices the run from the catalogue
 * rate — recorded as `cost_source: catalogue_rate`, never as a free run.
 *
 * Fail-closed: no key → `credential_missing:anthropic` before any network attempt.
 *
 * TWO KEYS, ONE ORDER (her words 9 Dec 2026: "the direct claude api lane can be one for seq.taylor's $200 monthly api
 * and info@westpeek's free monthly credits"). `apiKey` is info@westpeek's (WP_ANTHROPIC_API_KEY) and is always tried
 * first. `backupApiKey` (WP_ANTHROPIC_API_KEY_SEQ, seq.taylor) is tried only when that first answer is a credit or
 * usage-limit refusal (`isCreditError`): never on a rate limit, an outage or a bad request, and never when the first
 * key is missing (that stays `credential_missing`). The firm's $75 monthly cap (firm_spend_budget) is checked by runAi
 * before any call, whichever key answers.
 */
export interface AnthropicOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  /** Tried only after `apiKey` is refused for credit or a usage limit. */
  backupApiKey?: string;
  /** West Peek's key only (a chief's run, LP or deal text, or the LP API lane): a credit refusal is named WEST_PEEK_KEY_REFUSED, never moved. */
  westPeekKeyOnly?: boolean;
  /**
   * The Boss OS Claude API pool (claudePool.ts), asked before every call and told after every billed one. Required:
   * an adapter built without a pool could spend unseen, which is the hole this closes.
   */
  pool: ClaudePool;
  /** Injectable fetch — tests always pass a stub. */
  fetchImpl?: typeof fetch;
  /** Overridable so a test can prove the timeout path without waiting a minute. */
  timeoutMs?: number;
}

export const ANTHROPIC_PROVIDER_KEY = "anthropic";

/**
 * The named failover when West Peek's key is refused for credit on a run that may use no other account's key (a
 * chief's run, LP or deal text, the LP API lane). The provider_http_ text stays in front so the chain still reads it as an outage.
 */
export const WEST_PEEK_KEY_REFUSED = "WEST_PEEK_KEY_REFUSED";

/**
 * The named event when West Peek's key is refused for credit and the call moves to seq.taylor's key
 * (WP_ANTHROPIC_API_KEY_SEQ), whether that second key answers or not. runAi writes it to event_record on the ai_run,
 * so she sees each day her own key paid (10 Dec 2026; it was a console line only). Key names, never key text.
 */
export const ANTHROPIC_KEY_FAILOVER = "ANTHROPIC_KEY_FAILOVER";
export const PRIMARY_KEY_NAME = "WP_ANTHROPIC_API_KEY";
export const BACKUP_KEY_NAME = "WP_ANTHROPIC_API_KEY_SEQ";

/** The dated API version header Anthropic requires on every request. */
const ANTHROPIC_VERSION = "2023-06-01";

/**
 * Is this refusal about the ACCOUNT's money (credit spent, a usage or spend limit reached), the one case the backup key
 * may answer? Anthropic says so in words on a 400/402/403/429 ("Your credit balance is too low…", "You have reached your
 * specified API usage limits…"). A per-minute rate limit is not: it is the same on either key's org for a moment, and
 * moving it to her personal key would bill her for a wait. Pure.
 */
export function isCreditError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  const m = /^provider_http_(\d{3}):?(.*)$/s.exec(msg);
  if (!m || !["400", "402", "403", "429"].includes(m[1]!)) return false;
  const words = m[2]!.toLowerCase();
  if (/rate.?limit|per.?minute|requests per|tokens per/.test(words) && !/credit|billing/.test(words)) return false;
  return /credit balance|purchase credits|plans? (?:&|and) billing|billing|usage limits?|spend(?:ing)? limit|quota|insufficient.?(?:funds|credit)/.test(words);
}

export function createAnthropicAdapter(options: AnthropicOptions): ProviderAdapter {
  const doFetch = options.fetchImpl ?? fetch;
  return {
    async complete(req: ProviderRequest): Promise<ProviderResponse> {
      if (!options.apiKey) throw new Error("credential_missing:anthropic");
      // THE POOL FIRST: no answer, or any no, and nothing is sent to Anthropic (fail closed).
      const pool = await options.pool.ask();
      if (!pool.allow) throw poolRefusal(pool.stop, pool.line);
      if (!pool.keys.westpeek) {
        // West Peek's key is at its stop in the pool: the pool's order moves to hers only where this run may use it.
        const stop = pool.stops.westpeek ?? "not allowed";
        if (options.westPeekKeyOnly || !options.backupApiKey) throw poolRefusal(stop, `West Peek's key is stopped by the pool${options.westPeekKeyOnly ? "; this run may use no other key" : ""}`);
        if (!pool.keys.seq) throw poolRefusal(pool.stops.seq ?? stop, "both pool keys are stopped");
        const answer = await callWith(options.backupApiKey, req, "seq");
        return { ...answer, keyFailover: { from: PRIMARY_KEY_NAME, to: BACKUP_KEY_NAME, reason: `claude pool: ${PRIMARY_KEY_NAME} ${stop}` } };
      }
      try {
        return await callWith(options.apiKey, req, "westpeek");
      } catch (err) {
        if (options.westPeekKeyOnly && isCreditError(err)) {
          throw new Error(`${err instanceof Error ? err.message : String(err)} [${WEST_PEEK_KEY_REFUSED}: West Peek's key refused for credit; a chief's run or LP or deal text never moves to seq.taylor's key]`);
        }
        if (!options.backupApiKey || !isCreditError(err)) throw err;
        // Her key only where the pool said yes to it too; otherwise the credit refusal stands and the chain moves on.
        if (!pool.keys.seq) throw new Error(`${err instanceof Error ? err.message : String(err)} [claude pool: ${BACKUP_KEY_NAME} ${pool.stops.seq ?? "not allowed"}; not moved]`);
        // Names only: which account answered rides on the answer (or the error) as ANTHROPIC_KEY_FAILOVER, never a key.
        const reason = err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160);
        try {
          const answer = await callWith(options.backupApiKey, req, "seq");
          return { ...answer, keyFailover: { from: PRIMARY_KEY_NAME, to: BACKUP_KEY_NAME, reason } };
        } catch (second) {
          const why = second instanceof Error ? second.message : String(second);
          throw new Error(`${why} (after ${PRIMARY_KEY_NAME} was refused: ${reason.slice(0, 120)}) [${ANTHROPIC_KEY_FAILOVER}: ${PRIMARY_KEY_NAME} refused for credit; ${BACKUP_KEY_NAME} also failed]`);
        }
      }
    },
  };

  async function callWith(apiKey: string, req: ProviderRequest, key: PoolKey): Promise<ProviderResponse> {
    const model = req.model ?? options.model;
    const content: Array<Record<string, unknown>> = [{ type: "text", text: req.inputs.join("\n\n") }];
    for (const img of req.images ?? []) {
      content.push({ type: "image", source: { type: "base64", media_type: img.mediaType, data: img.dataBase64 } });
    }
    for (const doc of req.documents ?? []) {
      content.push({ type: "document", source: { type: "base64", media_type: doc.mediaType, data: doc.dataBase64 } });
    }

    const res = await doFetch(`${options.baseUrl.replace(/\/$/, "")}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      // A request that never answers must become a failure the router can act on, not a hang.
      // An explicit adapter override wins, so a test can still prove the timeout path in
      // milliseconds; production never sets one, so the per-call deadline governs there.
      signal: AbortSignal.timeout(options.timeoutMs ?? req.deadlineMs ?? PROVIDER_TIMEOUT_MS),
      body: JSON.stringify({
        model,
        // THE SHARED CEILING, not a number of this adapter's own. 4096 stood here and is below what
        // the daily brief asks for (8000); a reply cut off at a ceiling nobody linked to the
        // callers looks like a bad model rather than a truncation. See `outputCeiling.ts`.
        max_tokens: Math.min(req.maxOutputTokens ?? PROVIDER_MAX_OUTPUT_TOKENS, PROVIDER_MAX_OUTPUT_TOKENS),
        system: `West Peek OS governed task: ${req.purpose}`,
        messages: [{ role: "user", content }],
        // A shaped answer is decoded to its JSON schema (structured outputs), never only asked for in the prompt.
        ...(req.responseSchema ? { output_config: { format: { type: "json_schema", schema: req.responseSchema.schema } } } : {}),
      }),
    });
    if (!res.ok) throw await providerHttpError(res);

    const body = (await res.json()) as {
      model?: string;
      stop_reason?: string | null;
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    // A 200 is a billed call whatever its text: its one spend row goes to the pool before anything below can throw.
    const inputTokens = body.usage?.input_tokens ?? 0;
    const outputTokens = body.usage?.output_tokens ?? 0;
    const poolSpend: SpendResult = await options.pool.spend({ model, inTokens: inputTokens, outTokens: outputTokens, key });
    const unrecorded = poolSpend.recorded ? "" : ` [${CLAUDE_SPEND_UNRECORDED}: ${key} ${poolSpend.why ?? "not written"}]`;
    const text = (body.content ?? [])
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text as string)
      .join("");
    if (!text) throw new Error(`provider_malformed_response${unrecorded}`);

    return {
      text,
      // Anthropic's stop_reason: "max_tokens" is the cap; "end_turn" / "stop_sequence" are stops.
      finishReason: finishReasonFrom(body.stop_reason),
      model: body.model ?? model,
      poolSpend,
      usage: {
        inputTokens,
        outputTokens,
        // Anthropic bills out of band and reports no price on the response.
        costUsd: 0,
      },
    };
  }
}
