/**
 * THE LAST LOOK WHERE BRAND MAIL LEAVES (24 Dec 2026).
 *
 * Every send goes through `executeExternalEffect`, whichever route asked: the drip, the pitch follow-up, an answer on a
 * thread, the v2 queue, or a person on Approvals. So the rules that must hold on all of them are asked here, and anything
 * that cannot be read refuses the send.
 *
 *   · sending is off, paused by a spam complaint, or not restarted yet: it waits, and goes later.
 *   · the club was cancelled, dropped or is over: it never goes, however often it is approved again.
 *   · a drip email to a shared inbox: a first approach needs a named person.
 *   · the words repeat our own research note about the brand: held until they are written again.
 *   · the recipient or anything in the email differs from what was approved, or nothing records an approval.
 *   · a day 3, 7 or 14 follow-up written from retired words.
 */
import {
  BRAND_RESUME_SETTING, BRAND_SEND_SETTING, SPAM_PAUSE_SETTING, brandRestartHold, carriesInternalNote, dripEmail, seatsOf,
} from "../../shared/tlc/learningClub";
import type { Env } from "../env";
import { oldFollowUpRefusal } from "./tlcFollowUpWords";
import { isPlanDeal, planRefusal } from "./tlcWords";
import { replyClubBlock } from "./tlcSendChecks";
import { isExemptContactSource, isRoleInbox } from "./tlcOutreach";

/** Why no brand email may leave at this moment, or null. The one reading of the switch and the restart date for every send. */
export async function brandSendingHold(env: Env, now: Date = new Date()): Promise<string | null> {
  let settings: Record<string, string | null>;
  try {
    const rows = (await env.WP_OS_DB.prepare("SELECT key, value FROM tlc_setting WHERE key IN (?1, ?2, ?3)")
      .bind(BRAND_SEND_SETTING, SPAM_PAUSE_SETTING, BRAND_RESUME_SETTING).all<{ key: string; value: string | null }>()).results ?? [];
    settings = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  } catch {
    return "the brand-send settings cannot be read, so nothing goes";
  }
  if (settings[BRAND_SEND_SETTING] !== "on") return settings[SPAM_PAUSE_SETTING] ? "a spam complaint paused all brand sending" : "brand sending is off";
  return brandRestartHold(settings, now);
}

export interface BrandMailRefusal {
  /** `tlc_sending_held` waits and is tried again; the others stand until somebody changes the email or the deal. */
  code: "tlc_sending_held" | "tlc_club_cancelled" | "tlc_shared_inbox" | "tlc_internal_note" | "tlc_not_approved_text";
  reason: string;
}

interface DealRow {
  id: string; firm_scope: string; brand: string; contact_name: string | null; contact_email: string; contact_source_url: string | null; why_fit: string | null;
  topic: string | null; month: string; event_date: string; seats_min: number | null; seats_max: number | null;
}

const DEAL_SQL = `SELECT d.id, d.firm_scope, d.brand, d.contact_name, d.contact_email, d.contact_source_url, d.why_fit,
    e.topic, e.month, e.event_date, e.seats_min, e.seats_max
  FROM tlc_deal d JOIN tlc_event e ON e.id = d.event_id`;

/** Null when this brand email may leave now. */
export async function brandMailRefusal(
  env: Env, request: { id: string; destination: string; payload_json: string }, now: Date = new Date(),
): Promise<BrandMailRefusal | null> {
  try {
    const link = await env.WP_OS_DB.prepare(
      `SELECT 'DRIP' AS kind, deal_id FROM tlc_drip_message WHERE effect_request_id = ?1
       UNION ALL SELECT 'PITCH', deal_id FROM tlc_pitch_followup WHERE effect_request_id = ?1
       UNION ALL SELECT 'REPLY', deal_id FROM tlc_brand_reply WHERE effect_request_id = ?1 LIMIT 1`,
    ).bind(request.id).first<{ kind: "DRIP" | "PITCH" | "REPLY"; deal_id: string }>();
    const deals = link
      ? (await env.WP_OS_DB.prepare(`${DEAL_SQL} WHERE d.id = ?1`).bind(link.deal_id).all<DealRow>()).results ?? []
      : (await env.WP_OS_DB.prepare(`${DEAL_SQL} WHERE lower(d.contact_email) = lower(?1)`).bind(request.destination.trim()).all<DealRow>()).results ?? [];
    // With no row naming its deal, the address decides: it is refused only when every club it was pitched for is closed.
    const closed: string[] = [];
    for (const d of deals) {
      const why = await replyClubBlock(env, d.id);
      if (why) closed.push(why);
    }
    if (deals.length > 0 && closed.length === deals.length) return { code: "tlc_club_cancelled", reason: closed[0]! };
    if (link?.kind === "DRIP" && deals[0] && isRoleInbox(deals[0].contact_email) && !isExemptContactSource(deals[0].contact_source_url)) {
      return { code: "tlc_shared_inbox", reason: `"${request.destination.trim().toLowerCase()}" is a shared inbox, not a named person; a first approach goes only to a person's own address` };
    }
    const payload = JSON.parse(request.payload_json) as { subject?: string; text?: string; body?: string };
    const words = `${payload.subject ?? ""}\n${payload.text ?? payload.body ?? ""}`;
    for (const d of deals) {
      // The template's own words are not a leak, even where the research note happens to use them too.
      const own = dripEmail({ step: 0, brand: d.brand, contactName: d.contact_name, topic: d.topic ?? "", month: d.month, eventDate: d.event_date, seats: seatsOf(d) }).text;
      if (carriesInternalNote(words, d.why_fit, own)) {
        const next = link?.kind === "DRIP" ? "the drip writes it again from the standard words" : "ask for it to be written again";
        return { code: "tlc_internal_note", reason: `it repeats our own research note about this brand, which is never for them to read; ${next}` };
      }
    }
    const drip = await env.WP_OS_DB.prepare("SELECT deal_id, step FROM tlc_drip_message WHERE effect_request_id = ?1")
      .bind(request.id).first<{ deal_id: string; step: number }>();
    // The 2027 plan has its own rule for every step; every other follow-up stays retired.
    const plan = drip !== null && ("followups" in payload || (await isPlanDeal(env, drip.deal_id)));
    const refused = plan ? await planRefusal(env, request, drip.deal_id, drip.step) : await oldFollowUpRefusal(env, request.id);
    if (refused) return { code: "tlc_not_approved_text", reason: refused };
    const approved = await env.WP_OS_DB.prepare("SELECT destination, payload_json FROM tlc_approved_email WHERE request_id = ?1")
      .bind(request.id).first<{ destination: string; payload_json: string }>();
    if (!approved || approved.destination !== request.destination || approved.payload_json !== request.payload_json) {
      return { code: "tlc_not_approved_text", reason: "this email or its recipient is not exactly what was approved, so it does not go; it needs a new approval" };
    }
    const held = await brandSendingHold(env, now);
    return held ? { code: "tlc_sending_held", reason: held } : null;
  } catch {
    return { code: "tlc_sending_held", reason: "what this email is allowed to do cannot be read right now, so it waits" };
  }
}
