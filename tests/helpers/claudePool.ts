/**
 * A stand-in for Boss OS's Claude API pool (the WP_OS_BOSS_LEDGER service binding), recording what it is asked and
 * sent. `answer` is the pool's reply to the GET; the default is the ordinary day: allow, both keys open.
 */
export interface FakeLedger {
  binding: { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> };
  reads: Array<{ url: string; auth: string | null }>;
  posts: Array<{ url: string; auth: string | null; body: { scope?: string; rows?: Array<Record<string, unknown>> } }>;
}

export const POOL_YES = { scope: "west-peek", key: "westpeek", allow: true, stop: null, line: "ok", keys: { westpeek: { allow: true, stop: null }, seq: { allow: true, stop: null } } };

export function fakeLedger(opts: { answer?: () => Response; spend?: () => Response } = {}): FakeLedger {
  const reads: FakeLedger["reads"] = [];
  const posts: FakeLedger["posts"] = [];
  const binding = {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const auth = new Headers(init?.headers).get("authorization");
      if ((init?.method ?? "GET") === "POST") {
        posts.push({ url, auth, body: JSON.parse(String(init?.body ?? "{}")) });
        return opts.spend ? opts.spend() : new Response(JSON.stringify({ ok: true, data: { written: 1 } }), { status: 201 });
      }
      reads.push({ url, auth });
      return opts.answer ? opts.answer() : new Response(JSON.stringify({ ok: true, data: POOL_YES }), { status: 200 });
    },
  };
  return { binding, reads, posts };
}

/** The env pair the pool client reads. */
export function ledgerEnv(ledger: FakeLedger = fakeLedger()) {
  return { WP_OS_BOSS_LEDGER: ledger.binding as unknown as Fetcher, WP_OS_BOSS_LEDGER_TOKEN: "test-ledger-token-0123456789abcdef0123456789" };
}
