/**
 * What was held off the owner's inbox and shown on the OS page instead (src/worker/services/ownerMailGate.ts).
 * The dedupe key carries the lane and the kind: `ownermail:<lane>:<kind>:<objectType>:<objectId>:<hash>`.
 */
import type { Env } from "../../src/worker/env";
import { isOwnerAddress } from "../../src/shared/email/ownerMail";

export interface HeldNote { lane: string; kind: string; title: string; body: string }

export async function heldForOwner(env: Env): Promise<HeldNote[]> {
  const rows = (await env.WP_OS_DB.prepare("SELECT title, body, dedupe_key FROM notification WHERE dedupe_key LIKE 'ownermail:%' ORDER BY rowid").all<{ title: string; body: string; dedupe_key: string }>()).results ?? [];
  return rows.map((r) => {
    const [, lane = "", kind = ""] = r.dedupe_key.split(":");
    return { lane, kind, title: r.title, body: r.body };
  });
}

type Told = (note: { to: string; subject: string; text: string; held: true }) => void;
let listener: Told | null = null;

/**
 * For a suite about WHAT the owner is told rather than HOW: each note held off her inbox is handed to the suite's
 * own mail list too, marked `held`. A case that says she is EMAILED asserts `held` is not set.
 */
export function seeHeld(push: Told): void { listener = push; }

export function toldHeld(input: { to: readonly string[]; cc?: readonly string[] | undefined; subject: string; text: string }, out: { to: readonly string[]; cc: readonly string[] }): void {
  const hers = (list: readonly string[]) => list.some(isOwnerAddress);
  const to = [...input.to, ...(input.cc ?? [])].find(isOwnerAddress);
  if (to && !hers([...out.to, ...out.cc])) listener?.({ to, subject: input.subject, text: input.text, held: true });
}
