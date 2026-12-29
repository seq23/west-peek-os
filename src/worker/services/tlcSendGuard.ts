/**
 * THE LAST LOOK WHERE BRAND MAIL LEAVES (24 Dec 2026).
 *
 * Every send goes through `executeExternalEffect`, whichever route asked: the drip, the pitch follow-up, an answer on a
 * thread, the v2 queue, or a person on Approvals. So the rules that must hold on all of them are asked here, and anything
 * that cannot be read refuses the send.
 *
 *   · the address asked us to stop (the assistants' one stop list): it never goes.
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
import { isPlanDeal, planLoaded, planRefusal, WHY_OLD_PLAN } from "./tlcWords";
import { planSendRefusal } from "./tlcPlanReply";
import { offersOldSeries } from "../../shared/tlc/pitch";
import { replyClubBlock } from "./tlcSendChecks";
import { isExemptContactSource, isRoleInbox } from "./tlcOutreach";
import { brandOnStopList, hasAskedToStop } from "./outsideStop";
import { brandNameKey } from "./tlcVolume";

/** Said to a partner as it is, so it is in their words: the six-brand test has not passed on the running code. */
export const WHY_SIX_BRANDS = "it is waiting on a check on our side";

/**
 * The restart date alone never opens sponsor sending (owner, 24 Dec 2026). `scripts/deploy/production.mjs` writes this
 * stamp only after `tests/tlcSixBrands.test.ts` passes on the code it deploys; no stamp, or another code's, holds.
 */
export const sixBrandHold = (env: Env): string | null =>
  env.WP_OS_WORKER_CODE && env.WP_OS_SIX_BRANDS_PASSED === env.WP_OS_WORKER_CODE ? null : WHY_SIX_BRANDS;

/** Why no brand email may leave at this moment, or null. The one reading of the switch, the restart date and the six-brand stamp for every send. */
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
  return brandRestartHold(settings, now) ?? sixBrandHold(env);
}

export interface BrandMailRefusal {
  /** `tlc_sending_held` waits and is tried again; `tlc_yes_too_old` goes back for a new yes; the others stand until somebody changes the email or the deal. */
  code: "tlc_unsubscribed" | "tlc_sending_held" | "tlc_yes_too_old" | "tlc_club_cancelled" | "tlc_shared_inbox" | "tlc_internal_note" | "tlc_not_approved_text";
  reason: string;
}

export const WHY_YES_TOO_OLD = "the yes for this email was given while sponsor sending was off or before it restarted, so it needs a new one";

/**
 * A YES COUNTS ONLY FOR THE SENDING STATE IT WAS GIVEN IN (24 Dec 2026). The earliest moment a yes can date from and
 * still send: the last time sending was switched on, or the restart date, whichever is later. Null while sending is
 * held, or when either date cannot be read, and then no yes counts.
 */
export async function brandYesFloor(env: Env, now: Date = new Date()): Promise<number | null> {
  if (await brandSendingHold(env, now)) return null;
  try {
    const rows = (await env.WP_OS_DB.prepare("SELECT key, value, set_at FROM tlc_setting WHERE key IN (?1, ?2)")
      .bind(BRAND_SEND_SETTING, BRAND_RESUME_SETTING).all<{ key: string; value: string | null; set_at: string | null }>()).results ?? [];
    const on = Date.parse(rows.find((r) => r.key === BRAND_SEND_SETTING)?.set_at ?? "");
    const restart = rows.find((r) => r.key === BRAND_RESUME_SETTING)?.value;
    const floor = Math.max(on, restart ? Date.parse(restart) : 0);
    return Number.isFinite(floor) ? floor : null;
  } catch {
    return null;
  }
}

/** True unless the yes has a readable date no earlier than the floor. */
export function yesTooOld(yesAt: string | null | undefined, floor: number | null): boolean {
  const at = Date.parse(yesAt ?? "");
  return floor === null || !Number.isFinite(at) || at < floor;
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
    // An address that pressed Unsubscribe on an assistant's email, or replied stop, gets no brand mail either.
    const cc: unknown = (JSON.parse(request.payload_json || "{}") as { cc?: unknown }).cc;
    for (const address of [request.destination, ...(Array.isArray(cc) ? cc.filter((a): a is string => typeof a === "string") : [])]) {
      if (await hasAskedToStop(env, address)) return { code: "tlc_unsubscribed", reason: "they asked us to stop emailing, so nothing goes to them" };
    }
    const link = await env.WP_OS_DB.prepare(
      `SELECT 'DRIP' AS kind, deal_id, state FROM tlc_drip_message WHERE effect_request_id = ?1
       UNION ALL SELECT 'PITCH', deal_id, state FROM tlc_pitch_followup WHERE effect_request_id = ?1
       UNION ALL SELECT 'REPLY', deal_id, state FROM tlc_brand_reply WHERE effect_request_id = ?1 LIMIT 1`,
    ).bind(request.id).first<{ kind: "DRIP" | "PITCH" | "REPLY"; deal_id: string; state: string }>();
    const deals = link
      ? (await env.WP_OS_DB.prepare(`${DEAL_SQL} WHERE d.id = ?1`).bind(link.deal_id).all<DealRow>()).results ?? []
      : (await env.WP_OS_DB.prepare(`${DEAL_SQL} WHERE lower(d.contact_email) = lower(?1)`).bind(request.destination.trim()).all<DealRow>()).results ?? [];
    for (const d of deals) {
      if (await brandOnStopList(env, brandNameKey(d.brand))) return { code: "tlc_unsubscribed", reason: `${d.brand} is on the do-not-contact list, so nothing goes to them` };
    }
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
    const payload = JSON.parse(request.payload_json) as { subject?: string; text?: string; body?: string; attachments?: Array<{ filename?: string }> };
    const words = `${payload.subject ?? ""}\n${payload.text ?? payload.body ?? ""}`;
    // NOTHING OF THE OLD PLAN GOES, by any route: a redraft, a repair, or an approval given before the plan.
    if (offersOldSeries(words)) return { code: "tlc_not_approved_text", reason: "it offers the old six-evening series, which is not in the 2027 plan, so it does not go" };
    // The old sample sheet prints a series of six on page 2, so it does not leave as an attachment either.
    const files = (Array.isArray(payload.attachments) ? payload.attachments : []).map((a) => String(a?.filename ?? ""));
    for (const d of files.length ? deals : []) {
      const sheet = await env.WP_OS_DB.prepare("SELECT pdf_name FROM tlc_samples WHERE deal_id = ?1 AND pdf_name IS NOT NULL").bind(d.id).all<{ pdf_name: string }>();
      if ((sheet.results ?? []).some((r) => files.includes(r.pdf_name))) return { code: "tlc_not_approved_text", reason: "it attaches the old sample sheet, which shows a series of six, so it does not go" };
    }
    let loaded = false;
    for (const d of deals) loaded ||= await isPlanDeal(env, d.id);
    if (deals.length > 0 && await planLoaded(env)) {
      // No words of its own, or the old "you said yes" pitch: the old plan either way.
      if (!loaded || link?.kind === "PITCH") return { code: "tlc_not_approved_text", reason: WHY_OLD_PLAN };
      // A reply drafted before this brand's words were stored was written under the old plan.
      if (link?.kind === "REPLY" && await env.WP_OS_DB.prepare(
        "SELECT 1 AS x FROM external_effect_request WHERE id = ?1 AND created_at < (SELECT MIN(loaded_at) FROM tlc_words WHERE deal_id = ?2)",
      ).bind(request.id, link.deal_id).first()) {
        return { code: "tlc_not_approved_text", reason: "this reply was drafted before the 2027 words were loaded, so it does not go; it needs writing again" };
      }
      // A new-plan answer meets the same lock at the door as on its approval screen.
      if (link?.kind === "REPLY") {
        const row = await env.WP_OS_DB.prepare("SELECT id, deal_id, kind, draft_body, attachments_json FROM tlc_brand_reply WHERE effect_request_id = ?1")
          .bind(request.id).first<{ id: string; deal_id: string; kind: string | null; draft_body: string | null; attachments_json: string | null }>();
        const held = row ? await planSendRefusal(env, row) : null;
        if (held) return { code: "tlc_not_approved_text", reason: held };
      }
    }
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
    const plan = drip !== null && (await isPlanDeal(env, drip.deal_id));
    const refused = plan ? await planRefusal(env, request, drip.deal_id, drip.step) : await oldFollowUpRefusal(env, request.id);
    if (refused) return { code: "tlc_not_approved_text", reason: refused };
    const approved = await env.WP_OS_DB.prepare(
      "SELECT p.destination, p.payload_json, a.decided_at FROM tlc_approved_email p LEFT JOIN approval_card a ON a.id = p.card_id WHERE p.request_id = ?1",
    ).bind(request.id).first<{ destination: string; payload_json: string; decided_at: string | null }>();
    if (!approved || approved.destination !== request.destination || approved.payload_json !== request.payload_json) {
      return { code: "tlc_not_approved_text", reason: "this email or its recipient is not exactly what was approved, so it does not go; it needs a new approval" };
    }
    // A held email waits for its new approval; an older yes on it sends nothing, by any route.
    if (link && link.kind !== "REPLY" && link.state !== "AWAITING_APPROVAL") {
      return { code: "tlc_not_approved_text", reason: "this email is not waiting to go, so it does not go; it needs a new approval" };
    }
    const held = await brandSendingHold(env, now);
    if (held) return { code: "tlc_sending_held", reason: held };
    // Thread replies are dated by their own first yes, not by a re-filed card: their rule lives with the reply pass.
    if (link?.kind === "REPLY") return null;
    return yesTooOld(approved.decided_at, await brandYesFloor(env, now)) ? { code: "tlc_yes_too_old", reason: WHY_YES_TOO_OLD } : null;
  } catch {
    return { code: "tlc_sending_held", reason: "what this email is allowed to do cannot be read right now, so it waits" };
  }
}
