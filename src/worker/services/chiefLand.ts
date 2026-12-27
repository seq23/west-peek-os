/**
 * WHOSE WORDS LAND A PULL REQUEST (F7). A chief (Wren, or Walker on Scooter's turn) lands a green PR with a partner's own
 * words, never the chief's: the words handed to `~/bin/land --owner` must be words that partner wrote on this card (their
 * email or page message, or their answer or correction). This only proves the partner typed them; whether they are a yes
 * for the pull request asked for is read by a model (landWords.ts). Anything quoted from an earlier message, and every line the system wrote itself, is not theirs.
 */
import { HOME_FIRM_SCOPE } from "./authorize";
import { splitQuoted } from "../../shared/intake/replyBody";
import type { Env } from "../env";

/** The inbound fallback brief and the finish check are the system's words, filed in the same columns. */
const SYSTEM_WORDS = ["Read the stored email ", "Before this is finished"];

const flat = (text: string) => text.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();

/** `quote` appears in `text` as whole words, so "ship" inside "do not reship" is not a quote of "ship". */
export function quotedWhole(text: string, quote: string): boolean {
  const hay = flat(text), needle = flat(quote);
  if (!needle) return false;
  const inWord = (ch: string | undefined) => !!ch && /[\p{L}\p{N}]/u.test(ch);
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + 1)) {
    if (!inWord(hay[at - 1]) && !inWord(hay[at + needle.length])) return true;
  }
  return false;
}

function strings(json: string | null | undefined): string[] {
  try {
    const value: unknown = JSON.parse(json ?? "[]");
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** What the partner themselves wrote on this turn's card, quoted earlier mail and our own lines left out. */
export async function partnerSaid(env: Env, runId: string): Promise<string[]> {
  const row = await env.WP_OS_DB.prepare("SELECT request_text, answers_json, corrections_json FROM partner_session WHERE current_run_id = ?1 AND firm_scope = ?2")
    .bind(runId, HOME_FIRM_SCOPE).first<{ request_text: string | null; answers_json: string | null; corrections_json: string | null }>();
  if (!row) return [];
  return [row.request_text ?? "", ...strings(row.answers_json), ...strings(row.corrections_json)]
    .filter((text) => text && !SYSTEM_WORDS.some((start) => text.startsWith(start)))
    .map((text) => splitQuoted(text).written);
}

export async function partnerWrote(env: Env, runId: string, words: string): Promise<boolean> {
  return (await partnerSaid(env, runId)).some((text) => quotedWhole(text, words));
}

/**
 * A pull request a partner asked for (a website change, or a preview) is never the chief's own repair: it lands only
 * on that partner's words.
 */
export async function partnerAskedPr(env: Env, repo: string, pr: number): Promise<boolean> {
  const link = `%/${repo}/pull/${pr}`;
  const row = await env.WP_OS_DB.prepare(`SELECT 1 FROM web_property_change WHERE (target_repo = ?1 AND pr_number = ?2) OR pr_url LIKE ?3
      UNION ALL SELECT 1 FROM web_property_change_part WHERE (repo = ?1 AND pr_number = ?2) OR pr_url LIKE ?3 LIMIT 1`)
    .bind(repo, pr, link).first();
  return !!row;
}
