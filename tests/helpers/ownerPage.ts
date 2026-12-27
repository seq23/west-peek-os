/**
 * What was held off the owner's inbox and shown on the OS page instead (src/worker/services/ownerMailGate.ts).
 * The dedupe key carries the lane and the kind: `ownermail:<lane>:<kind>:<objectType>:<objectId>:<hash>`.
 */
import type { Env } from "../../src/worker/env";

export interface HeldNote { lane: string; kind: string; title: string; body: string }

export async function heldForOwner(env: Env): Promise<HeldNote[]> {
  const rows = (await env.WP_OS_DB.prepare("SELECT title, body, dedupe_key FROM notification WHERE dedupe_key LIKE 'ownermail:%' ORDER BY rowid").all<{ title: string; body: string; dedupe_key: string }>()).results ?? [];
  return rows.map((r) => {
    const [, lane = "", kind = ""] = r.dedupe_key.split(":");
    return { lane, kind, title: r.title, body: r.body };
  });
}
