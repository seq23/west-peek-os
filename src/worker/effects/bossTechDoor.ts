/**
 * The one call to Simone's tech door on Boss OS. It is a Worker to Worker call over the service binding
 * WP_OS_BOSS_LEDGER with the key that Worker already holds for Boss OS, not a model call, so the AI boundary scan
 * (scripts/validate/no-direct-provider-calls.mjs) names this file. The excuse is only for the binding: a bare
 * `fetch(` here, or a model vendor's address, still fails that scan.
 * https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/
 */

/** A service binding ignores the host; only the path is read by Boss OS. */
const DOOR = "https://boss-os/api/boss/agent-requests/tech";
const TIMEOUT_MS = 8_000;

/** Send an ask (a body), or read one back (an id). */
export function callTechDoor(
  binding: Pick<Fetcher, "fetch">,
  token: string,
  call: { send: Record<string, unknown> } | { read: string },
): Promise<Response> {
  const sending = "send" in call;
  return binding.fetch(sending ? DOOR : `${DOOR}?id=${encodeURIComponent(call.read)}`, {
    method: sending ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    ...(sending ? { body: JSON.stringify(call.send) } : {}),
  });
}
