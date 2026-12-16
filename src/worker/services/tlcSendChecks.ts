/**
 * THE DEC 14 RULES, WHERE MAIL ACTUALLY GOES (TLC fix 3 of 5, 15 Dec 2026).
 *
 * The clean state machine (services/tlcState.ts), the role-inbox ban, the ten-prospect cap and the pilot rule were
 * written on 14 Dec 2026, but they ran only on the v2 queue (services/tlcOutreach.ts). Wynn's real brand email goes
 * through the drip (services/learningClub.ts `runDrip`) and the reply path (services/tlcBrandReply.ts `sendOnThread`),
 * and neither asked them. This file is the one place both ask, so a rule is checked the same way wherever a brand
 * email is drafted or sent.
 *
 *   · `dripHoldReason`: the stage rule (a club opens for sponsors once its topic is ready, and a pitch while it looks for
 *     sponsors names a month, never a day), the pilot rule (a free pilot is never pitched) and the role-inbox ban (a
 *     shared inbox like info@ is never written to unless she gave it). A non-null answer holds that email, with why.
 *   · `prospectCapWait`: a club has at most ten named brands in play at once. An eleventh first email waits, it is not
 *     dropped: it goes when a slot frees up.
 *   · `replyClubBlock`: an answer on a live conversation is not a pitch, so it may name a day or time; it stops only
 *     when its club was cancelled, dropped or is over.
 */
import { pilotHeldBack } from "../../shared/tlc/pilot";
import type { Env } from "../env";
import { assertStageAllowsOutbound, resolveEventStage, type TlcEventStateRow } from "./tlcState";
import { isExemptContactSource, isRoleInbox, MAX_ACTIVE_PROSPECTS } from "./tlcOutreach";
import { withoutBrandFooter } from "../../shared/tlc/brandFooter";

/** A club row as either service reads it (`SELECT * FROM tlc_event`); the stage columns may be missing on an older row. */
export interface ClubForCheck {
  id: string;
  status: string;
  stage?: string | null;
  pilot?: number | null;
  venue_name?: string | null;
  venue_address?: string | null;
  confirmed_date?: string | null;
  rsvp_url?: string | null;
  locked_at?: string | null;
}

function stateOf(club: ClubForCheck): Pick<TlcEventStateRow, "id" | "stage" | "status" | "pilot" | "venue_name" | "venue_address" | "confirmed_date" | "rsvp_url" | "locked_at"> {
  // A CLUB OPENS FOR SPONSORS ONCE ITS TOPIC IS READY. Migration 0335 and `runTopics` store that stage; a row still at IDEA
  // (or with no stage) whose topic is ready reads as SPONSOR_SEARCH here, so one missed write never strands a club.
  const ready = ["TOPIC_READY", "GO", "ESCALATED"].includes(club.status) && !pilotHeldBack(club);
  const stage = (club.stage == null || club.stage === "IDEA") && ready ? "SPONSOR_SEARCH" : club.stage ?? null;
  return {
    id: club.id, status: club.status, stage, pilot: club.pilot ?? null,
    venue_name: club.venue_name ?? null, venue_address: club.venue_address ?? null,
    confirmed_date: club.confirmed_date ?? null, rsvp_url: club.rsvp_url ?? null, locked_at: club.locked_at ?? null,
  };
}

interface DealForCheck {
  contact_email: string;
  contact_source_url: string | null;
}

/** Why this brand email must not be drafted or sent for this club, or null when the Dec 14 rules allow it. */
export function dripHoldReason(club: ClubForCheck, deal: DealForCheck, text: string): string | null {
  if (pilotHeldBack(club)) return "the club is a free pilot, so Wynn does not pitch brands for it";
  if (isRoleInbox(deal.contact_email) && !isExemptContactSource(deal.contact_source_url)) {
    return `"${deal.contact_email.trim().toLowerCase()}" is a shared inbox, not a named person; Wynn writes only to a person's own address`;
  }
  try {
    // The mailing-address footer is ours, not a date: only the words above it are read for a day or weekday.
    assertStageAllowsOutbound(stateOf(club), "sponsor_pitch", withoutBrandFooter(text));
  } catch (err) {
    return err instanceof Error ? err.message.slice(0, 300) : String(err);
  }
  return null;
}

/**
 * Null when this deal's first email may go; otherwise why it waits. Counts the club's OTHER brands already written to
 * and still in play (a brand that replied is in a conversation, so it counts), so a new one never pushes them out.
 */
export async function prospectCapWait(env: Env, deal: { id: string; event_id: string }): Promise<string | null> {
  const row = await env.WP_OS_DB.prepare(
    `SELECT COUNT(*) AS n FROM tlc_deal
      WHERE event_id = ?1 AND id != ?2 AND first_sent_at IS NOT NULL
        AND stage NOT IN ('DECLINED','STOPPED') AND (stop_reason IS NULL OR stop_reason = 'REPLIED') AND hold_reason IS NULL`,
  ).bind(deal.event_id, deal.id).first<{ n: number }>();
  const live = Number(row?.n ?? 0);
  return live >= MAX_ACTIVE_PROSPECTS
    ? `the club already has ${live} brands in play (at most ${MAX_ACTIVE_PROSPECTS}); this first email waits for a slot`
    : null;
}

/** How many more brands this club can take into the drip now, under the ten-brand cap. */
export async function prospectRoom(env: Env, eventId: string): Promise<number> {
  const row = await env.WP_OS_DB.prepare(
    `SELECT COUNT(*) AS n FROM tlc_deal
      WHERE event_id = ?1 AND stage NOT IN ('DECLINED','STOPPED') AND (stop_reason IS NULL OR stop_reason = 'REPLIED') AND hold_reason IS NULL`,
  ).bind(eventId).first<{ n: number }>();
  return Math.max(0, MAX_ACTIVE_PROSPECTS - Number(row?.n ?? 0));
}

/** Why an answer on a brand's conversation must not go, or null. Only a club that is over or was cancelled stops it. */
export async function replyClubBlock(env: Env, dealId: string): Promise<string | null> {
  const club = await env.WP_OS_DB.prepare(
    "SELECT e.id, e.stage, e.status, e.dropped_at FROM tlc_deal d JOIN tlc_event e ON e.id = d.event_id WHERE d.id = ?1",
  ).bind(dealId).first<{ id: string; stage: string | null; status: string; dropped_at: string | null }>();
  if (!club) return null;
  const stage = resolveEventStage(club);
  if (stage === "CANCELLED" || stage === "DONE" || club.dropped_at) {
    return `the club is ${club.dropped_at ? "dropped" : stage.toLowerCase()}, so nothing more goes for it`;
  }
  return null;
}
