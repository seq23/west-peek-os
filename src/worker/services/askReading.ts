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
/** `carried`: the privacy sentence came only from a job merged into this one, whose Drive folder this job's build does not fetch. */
export type CardReading = ({ ok: true; carried?: true } & AskReading) | { ok: false; reason: string };

const OUTPUT = structuredOutput("ask_reading", z.object({
  privacy: z.string().nullable(),
  live: z.enum(LIVE_READINGS),
}));

/** The reading stored with an email's first read; null when it cannot be opened or holds none. */
const stored = (brief: string): AskReading | null => {
  try { return readingOf((JSON.parse(brief) as { reading?: unknown }).reading as { privacy?: unknown; live?: unknown } | undefined); } catch { return null; }
};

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
  /** Read `texts` even when every email on the card has a reading: words typed on the board since carry none. */
  { typedToo = false }: { typedToo?: boolean } = {},
): Promise<CardReading> {
  try {
    const rows = (await env.WP_OS_DB.prepare("SELECT brief_json, partner_email FROM partner_understood WHERE work_card_id = ?1 AND brief_json IS NOT NULL ORDER BY rowid").bind(card.id)
      .all<{ brief_json: string; partner_email: string | null }>()).results;
    const readings: AskReading[] = [];
    let missing = rows.length === 0;
    for (const r of rows) {
      const reading = stored(r.brief_json);
      if (reading) readings.push(reading);
      else missing = true;
    }
    /** The chief reads words that have no stored reading, once, kept under the card they are on. A string = why the job waits. */
    const chiefReads = async (cardId: string, texts: ReadonlyArray<string | null | undefined>): Promise<AskReading | string | null> => {
      const words = texts.map((t) => (t ?? "").trim()).filter(Boolean).join("\n\n");
      if (!words) return null;
      const hash = await hashOf(words);
      const kept = await env.WP_OS_DB.prepare("SELECT privacy, live FROM ask_reading WHERE work_card_id = ?1 AND text_hash = ?2").bind(cardId, hash).first<{ privacy: string | null; live: AskReading["live"] }>();
      if (kept) return { privacy: kept.privacy, live: kept.live };
      const out = await read(env, { prompt: askReadingPrompt(words), firmScope: card.firm_scope, employeeId: card.owner_id ?? null, purpose: "the chief's reading of a partner's request: privacy and live", output: OUTPUT });
      const parsed = out.ok ? readStructured(OUTPUT, out.text) : null;
      const reading = parsed ? readingOf(parsed) : null;
      if (!reading) return `waiting for the chief to read the request (${(out.ok ? "the answer had no reading" : out.detail).slice(0, 160)})`;
      await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO ask_reading (work_card_id, text_hash, privacy, live, reader) VALUES (?1, ?2, ?3, ?4, ?5)")
        .bind(cardId, hash, reading.privacy, reading.live, out.reader ?? null).run();
      return reading;
    };
    if (missing || typedToo) {
      const own = await chiefReads(card.id, texts);
      if (typeof own === "string") return { ok: false, reason: own };
      if (own) readings.push(own);
    }
    const merged = mergeReadings(readings);

    // A JOB MERGED INTO THIS ONE brings its privacy sentence with it, never its live word (#984 review). Its reading is on
    // its email (partner_understood) or, for typed words, in ask_reading; with neither, the chief reads that job now.
    const folded = (await env.WP_OS_DB.prepare(
      // One literal starting with SELECT, so the SQL schema scan checks all of it.
      `SELECT w.id, w.title, COALESCE(p.request_text, p.ask, w.description) AS words, p.answers_json,
         (p.drive_folder_id IS NOT NULL AND p.drive_folder_id IS (SELECT drive_folder_id FROM web_property_change WHERE work_card_id = ?1)) AS same_folder
       FROM work_card w LEFT JOIN web_property_change p ON p.work_card_id = w.id
       WHERE w.id IN (
         WITH RECURSIVE m(id) AS (SELECT id FROM work_card WHERE merged_into_card_id = ?1 UNION SELECT w2.id FROM work_card w2 JOIN m ON w2.merged_into_card_id = m.id)
         SELECT id FROM m) ORDER BY w.rowid`,
    ).bind(card.id).all<{ id: string; title: string; words: string | null; answers_json: string | null; same_folder: number }>()).results;
    const theirSentences: string[] = [];
    let sameFolder = false;
    for (const f of folded) {
      const mail = (await env.WP_OS_DB.prepare("SELECT brief_json FROM partner_understood WHERE work_card_id = ?1 AND brief_json IS NOT NULL ORDER BY rowid").bind(f.id).all<{ brief_json: string }>()).results.map((r) => stored(r.brief_json));
      const typed = (await env.WP_OS_DB.prepare("SELECT privacy, live FROM ask_reading WHERE work_card_id = ?1 ORDER BY rowid").bind(f.id).all<{ privacy: string | null; live: AskReading["live"] }>()).results;
      const theirs: Array<AskReading | null> = [...mail, ...typed];
      // No reading at all, or an email reading nobody can open with nothing kept beside it: that is not "no privacy".
      if (!theirs.length || (mail.includes(null) && !typed.length)) {
        const got = await chiefReads(f.id, [f.title, f.words, f.answers_json]);
        if (typeof got === "string") return { ok: false, reason: got };
        theirs.push(got);
      }
      const said = theirs.find((r) => r?.privacy)?.privacy;
      if (!said) continue;
      if (said !== merged.privacy && !theirSentences.includes(said)) theirSentences.push(said);
      sameFolder ||= Boolean(f.same_folder);
    }
    if (!theirSentences.length) return { ok: true, ...merged };
    // Every sentence stays, the job's own first. `carried` only when it has none of its own.
    const privacy = [...(merged.privacy ? [merged.privacy] : []), ...theirSentences].join(" ");
    return { ok: true, privacy, live: merged.live, ...(merged.privacy || sameFolder ? {} : { carried: true as const }) };
  } catch (err) {
    return { ok: false, reason: `waiting for the chief to read the request (${(err instanceof Error ? err.message : String(err)).slice(0, 160)})` };
  }
}
