import { z } from "zod/v4";
import type { Env } from "../env";
import { readStructured, structuredOutput } from "../ai/structuredOutput";
import { LIVE_READINGS, mergeReadings, readingOf, type AskReading } from "../../shared/intake/askReading";
import { chiefFirstRead, type SeatRead } from "./partnerUnderstood";

/**
 * WHAT THE CHIEF READ IN A PARTNER'S WORDS, FOR A CARD'S JOB (her ruling 15 Dec 2026, wc_540eb071).
 *
 * The first read of each partner email already says what he meant about privacy and going live
 * (`partner_understood.brief_json.reading`). A job asks this for the card: it merges those readings. Words with no email
 * read (an older email read before the fields existed, a request typed on the board) are read here, by the same chief,
 * and kept in `ask_reading`. A reading that cannot be had is `ok: false`: the job WAITS for the chief. It is never
 * "no privacy", and no word list ever answers in its place.
 */
export type CardReading = ({ ok: true } & AskReading) | { ok: false; reason: string };

const OUTPUT = structuredOutput("ask_reading", z.object({
  privacy: z.string().nullable(),
  live: z.enum(LIVE_READINGS),
}));

const hashOf = async (text: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");

export function askReadingPrompt(words: string): string {
  return [
    "A Managing Partner of the firm wrote the words below as a request for work on a website. Read what he MEANT. Answer two things.",
    "privacy: the sentence of his, in his exact words, in which he asks for some material (a document, a number, a plan) to be kept private: for certain people only, not to be copied, forwarded, shared or quoted, or confidential. null when he asks for none. \"Don't publish anything yet\" is NOT privacy: it means the work stays a preview.",
    "live: go_live when he asks for the work to go live or be published now; preview_only when he says it must not go live or be published yet, or asks to see it first; unstated when he says neither.",
    "",
    "His words:",
    words.slice(0, 8000),
  ].join("\n");
}

/** The reading of one card's partner words, or why there is none yet. Never throws. */
export async function cardReading(
  env: Env,
  card: { id: string; firm_scope: string; owner_id?: string | null },
  texts: ReadonlyArray<string | null | undefined>,
  read: SeatRead = chiefFirstRead,
): Promise<CardReading> {
  try {
    const rows = (await env.WP_OS_DB.prepare("SELECT brief_json, partner_email FROM partner_understood WHERE work_card_id = ?1 AND brief_json IS NOT NULL ORDER BY rowid").bind(card.id)
      .all<{ brief_json: string; partner_email: string | null }>()).results;
    const readings: AskReading[] = [];
    let missing = rows.length === 0;
    for (const r of rows) {
      let reading: AskReading | null = null;
      try { reading = readingOf((JSON.parse(r.brief_json) as { reading?: unknown }).reading as { privacy?: unknown; live?: unknown } | undefined); } catch { reading = null; }
      if (reading) readings.push(reading);
      else missing = true;
    }
    // A job merged into this one brings its privacy sentence with it, never its live word (#984 review).
    const merged = (await env.WP_OS_DB.prepare(
      // One literal starting with SELECT, so the SQL schema scan checks all of it.
      `SELECT brief_json FROM partner_understood WHERE brief_json IS NOT NULL AND work_card_id IN (
         WITH RECURSIVE m(id) AS (SELECT id FROM work_card WHERE merged_into_card_id = ?1 UNION SELECT w.id FROM work_card w JOIN m ON w.merged_into_card_id = m.id)
         SELECT id FROM m) ORDER BY rowid`,
    ).bind(card.id).all<{ brief_json: string }>()).results;
    for (const r of merged) {
      let privacy: string | null = null;
      try { privacy = readingOf((JSON.parse(r.brief_json) as { reading?: unknown }).reading as { privacy?: unknown; live?: unknown } | undefined)?.privacy ?? null; } catch { privacy = null; }
      if (privacy) readings.push({ privacy, live: "unstated" });
    }
    const words = texts.map((t) => (t ?? "").trim()).filter(Boolean).join("\n\n");
    if (missing && words) {
      const hash = await hashOf(words);
      const kept = await env.WP_OS_DB.prepare("SELECT privacy, live FROM ask_reading WHERE work_card_id = ?1 AND text_hash = ?2").bind(card.id, hash).first<{ privacy: string | null; live: AskReading["live"] }>();
      if (kept) readings.push({ privacy: kept.privacy, live: kept.live });
      else {
        const out = await read(env, { prompt: askReadingPrompt(words), firmScope: card.firm_scope, employeeId: card.owner_id ?? null, purpose: "the chief's reading of a partner's request: privacy and live", output: OUTPUT, from: rows[0]?.partner_email ?? null });
        const parsed = out.ok ? readStructured(OUTPUT, out.text) : null;
        const reading = parsed ? readingOf(parsed) : null;
        if (!reading) return { ok: false, reason: `waiting for the chief to read the request (${(out.ok ? "the answer had no reading" : out.detail).slice(0, 160)})` };
        await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO ask_reading (work_card_id, text_hash, privacy, live, reader) VALUES (?1, ?2, ?3, ?4, ?5)")
          .bind(card.id, hash, reading.privacy, reading.live, out.reader ?? null).run();
        readings.push(reading);
      }
    }
    return { ok: true, ...mergeReadings(readings) };
  } catch (err) {
    return { ok: false, reason: `waiting for the chief to read the request (${(err instanceof Error ? err.message : String(err)).slice(0, 160)})` };
  }
}
