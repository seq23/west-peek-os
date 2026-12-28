import { WEB_PROPERTY_CHANGE_KIND } from "../../shared/work/localJobs";
import { RECURRING_CARD_KINDS } from "../../shared/work/recurring";
import type { PartnerBack } from "../../shared/work/partnerBackBy";
import type { Env } from "../env";
import type { RouteContext } from "../router";
import { appendEvent } from "../events";
import { appendFinding } from "./employeeWork";
import { PARTNER_WORDS_ON_CARD, statedCut } from "./partnerWords";
import { notifyPartners, notifyQuietly } from "./notifications";
import { privacyVisibilityClause } from "./authorize";
import type { FirmUserIdentity } from "../auth";
import { SEAT_REGISTRY, allSeatAvailability, deviceCanSearch, describeAge, isExhausted, isSeat, type DeviceRow } from "../ai/subscriptionSeats";
import { json } from "../router";
import { partnerByEmail, partnerByFirmUserId, partnerByName } from "../../shared/registry/partners";
import { filePreview } from "./previewApproval";
import { previewOwnerFor } from "../../shared/work/previewLane";
import { renderExecEmail, bulletsFrom, type ExecEmailInput } from "../../shared/email/execEmail";
import {
  BLOCK_ACTIONS,
  BLOCK_PROVIDERS,
  blockProblems,
  isTechnicalBlock,
  blockSentence,
  describeBlock,
  RETRYABLE_BLOCK_REASONS,
  withRetryDoor,
  type Block,
  type BlockActionKey,
  type BlockFacts,
  type BlockProvider,
  type BlockReason,
} from "../../shared/work/blocks";
import { blockWaitDetail, isFaultOnOurSide, isOurSideReason, OUR_SIDE_REASONS, PARTNER_ANSWER_MAX, reAskEmail, faultStatusEmail, isStatusFault } from "../../shared/work/blocks";
import { deterministicFault } from "../../shared/work/stuckAlarm";
import { ASKS_HIM_NOTHING, type PorterWaitKind } from "../../shared/work/porterWaits";
export { PARTNER_ANSWER_MAX };


/**
 * The one way a card becomes blocked, and the four ways it stops being one (16 Sep 2026).
 *
 * WHY A SINGLE FUNNEL. Thirteen places in this repo wrote `UPDATE work_card SET state = 'BLOCKED',
 * next_action = <whatever the failing function happened to be holding>`, and every one of them
 * produced a different quality of sentence. A rewrite of thirteen strings would have been true for
 * a week. `blockCard` is the only path that writes the state, so the fourteenth place has to come
 * through the catalogue too, and `scripts/validate/a-block-can-be-cleared.mjs` fails the build for
 * any service that goes round it.
 *
 * THE ANSWER HAS TO REACH THE NEXT RUN, or the button is theatre. `answerBlock` does three things
 * and needs all three: it writes the answer onto the card where every runner reads it, it leaves a
 * steering note so the general employee loop puts it ABOVE the original brief (employeeLoop.ts),
 * and it puts the card back to OPEN with its attempts reset so the sweep actually picks it up. A
 * blocked card is invisible to `claimNextCard`; recording an answer without reopening would be the
 * failure the operator described, with an extra text box.
 */

/**
 * THE RE-ASK CADENCE (her ruling 21 Nov 2026, "OS employees act like intelligent agents"). A question nobody has
 * answered is asked again about 2 days after it was asked, then about 7 days after that, then every 14 days, each time
 * shorter and never in the same words, on the same thread. It replaces the 24-hour ring, which asked Walker's
 * 2026-W42 hire question 37 times. `nagAt` is the one reader.
 */
export const REASK_DAYS: readonly number[] = [2, 7, 14];

/**
 * A TECHNICAL BLOCK RINGS LESS OFTEN THAN A QUESTION, AND HERE IS WHY.
 *
 * It appears on Work IMMEDIATELY — that is not in question and is the whole fix. What is different
 * is the ringing afterwards, and two facts pull against each other:
 *
 *   · A broken lane frequently un-breaks itself. Credit is topped up, a vendor's outage ends, a
 *     rate limit expires. A question she owes an answer to never resolves without her; a dead lane
 *     often does, and nagging her about something that has already fixed itself teaches her to
 *     ignore the nag — which is how the NEXT one gets missed.
 *   · A broken lane going unnoticed for a day is still worse than one notification. Every card in
 *     the firm can be queued behind it.
 *
 * So: forty-eight hours rather than twenty-four. One ring, well after the self-healing window, and
 * quiet hours are already honoured by the notification layer so it cannot ring at two in the
 * morning — she cannot act on a dead lane then anyway.
 */
export const TECHNICAL_BLOCK_NAG_HOURS = 48;

/** How long "send it to a different model" stands the refusing lane down for. */
export const LANE_STAND_DOWN_HOURS = 6;
/** How long "stop using this one" stands it down for. Long, and still self-clearing. */
export const LANE_PAUSE_HOURS = 24 * 7;
/** Nagging does not escalate for ever; after this many it says so and asks for an engineer. */
export const BLOCK_NAGS_BEFORE_ESCALATING = 3;

export interface BlockCardInput extends BlockFacts {
  reason: BlockReason;
  /** Scooter's office gets the notice instead of both partners. */
  tellOnly?: string;
  /** The provider key of the lane that refused, so a door can actually stand it down. */
  laneKey?: string;
  /** The provider's verbatim text, status code and all. Kept, never the headline. */
  raw?: string;
  /**
   * 0247. What was true of the world when the card stopped, as JSON, for a stop the world can undo by itself.
   * The only user today is the spend setting (`SPEND_SETTING_LANE`): see `releaseSpendSettingBlocks`.
   */
  context?: string;
}

export interface BlockedCard {
  id: string;
  title: string;
  firm_scope: string;
  /** Only used to name the employee in a notice; a card whose caller does not carry it still blocks. */
  owner_id?: string | null;
}

/**
 * WHO A STOP IS ADDRESSED TO WHEN THE CALLER DID NOT SAY: THE PARTNER WHO ASKED (5 Oct 2026).
 *
 * The catalogue's default is SEQUOIA, and since #201 the desk reads `block_who` FIRST to decide whose
 * "Needs you" a stopped card is. Almost no caller passes `who`, so a card Scooter asked for — by
 * email (`requested_by_email`) or on the page (`created_by`) — stopped as "Needs Sequoia" in his
 * view and sat out of his "Needs you" entirely: the Playwright artifact journey caught it
 * (run 36850533285). The requester is who can answer "what did you want"; the catalogue default
 * stays only for a card no partner asked for (the sweep, a machine). An explicit `who` always wins.
 * Pinned in tests/blockAddressedToRequester.test.ts.
 */
export async function requesterProvider(env: Env, cardId: string): Promise<BlockProvider | undefined> {
  const row = await env.WP_OS_DB.prepare("SELECT requested_by_email, created_by FROM work_card WHERE id = ?1")
    .bind(cardId)
    .first<{ requested_by_email: string | null; created_by: string | null }>();
  const partner = partnerByEmail(row?.requested_by_email) ?? partnerByFirmUserId(row?.created_by);
  if (!partner) return undefined;
  const provider = partner.firstName.toUpperCase();
  return (BLOCK_PROVIDERS as readonly string[]).includes(provider) ? (provider as BlockProvider) : undefined;
}

/** Which part failed: the Mac runner (scripts/), the Worker, a model route, or a person being waited on. */
type FailingSide = "mac" | "worker" | "lane" | "partner";

function failingPart(input: BlockCardInput, block: { who: string }): { side: FailingSide | null; step: string | null } {
  if (input.reason === "the_push_was_refused") return { side: "mac", step: "push" };
  if (isTechnicalBlock(input.reason)) return { side: "lane", step: input.laneKey ?? null };
  if (!isFaultOnOurSide(input.reason) && block.who !== "ENGINEER") return { side: "partner", step: null };
  const fault = deterministicFault(input.raw || input.detail);
  return { side: fault?.side ?? null, step: fault?.step ?? null };
}

/**
 * The code of that side that is deployed now (`scripts/deploy/production.mjs` sets both). A model route is carried by
 * the Worker and by the Mac runner, so either one changing counts. Null is unknown, and unknown is never retried.
 */
function deployedCode(env: Env, side: FailingSide | null): string | null {
  const mac = env.WP_OS_MAC_CODE || null;
  const worker = env.WP_OS_WORKER_CODE || null;
  if (side === "mac") return mac;
  if (side === "worker") return worker;
  return side === "lane" && mac && worker ? `${worker}/${mac}` : null;
}

/**
 * Put a card down with a reason a partner can read and act on.
 *
 * Returns the sentence written onto the card, which is what every caller already returned as its
 * `detail` — so a service swapping its UPDATE for this call keeps its own contract.
 */
export async function blockCard(env: Env, card: BlockedCard, input: BlockCardInput, now: Date = new Date()): Promise<string> {
  const block = describeBlock(input.reason, { ...input, who: input.who ?? (await requesterProvider(env, card.id)) });
  // A block that fails its own standard is a bug in the catalogue, not a thing to ship quietly.
  // Thrown rather than logged: the trigger in 0173 would refuse the row anyway, and a service
  // discovering that at the database is a worse place to find out.
  const problems = blockProblems(block);
  if (problems.length > 0) {
    throw new Error(`block reason "${input.reason}" is not fit for a partner to read: ${problems.join("; ")}`);
  }

  const sentence = blockSentence(block);
  const failing = failingPart(input, block);
  await env.WP_OS_DB.prepare(
    `UPDATE work_card
        SET state = 'BLOCKED',
            failing_side = ?15, failing_step = ?16, failing_code = ?17,
            next_action = ?2,
            block_reason = ?3, block_trying = ?4, block_stopped = ?5, block_needed = ?6,
            block_who = ?7, block_actions_json = ?8,
            blocked_at = ?9, block_nag_at = ?10, block_nags = 0,
            block_answer = NULL, block_answered_by = NULL, block_answered_at = NULL,
            -- Which lane refused, and its verbatim words. 0185: the doors need the first to act on
            -- it, and the second is the appendix she can open when she wants the real text.
            block_lane = ?11, block_lane_name = ?12, block_raw = ?13,
            block_context = ?14,
            lease_until = NULL,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?1`,
  )
    .bind(
      card.id, sentence.slice(0, 900),
      block.reason, block.trying.slice(0, 400), block.stopped, block.needed.slice(0, 900),
      block.who, JSON.stringify(block.actions),
      now.toISOString(), nagAt(now, block.reason),
      input.laneKey ?? null, input.lane ?? null, (input.raw ?? (isOurSideReason(input.reason) ? input.detail ?? "" : "")).slice(0, 900) || null,
      input.context?.slice(0, 400) ?? null,
      failing.side, failing.step, deployedCode(env, failing.side),
    )
    .run();

  await appendEvent(env, {
    eventType: "work_card.blocked",
    actorType: "system",
    actorId: "work_sweep",
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { reason: block.reason, who: block.who, actions: block.actions.map((a) => a.key) },
  });
  return sentence;
}

/**
 * ── A STOP THE FIRM'S OWN SETTING CAUSED, AND THE WORLD CAN UNDO (1 Oct 2026) ───────────────────────
 *
 * Parker's November Room stopped on `free_only_cannot_serve_protected_work`. The owner moved the setting; the
 * card stayed stopped until somebody pressed something. A stop that the world has since fixed should not wait
 * for a person to notice. So a card stopped by the spend setting records the state it stopped in
 * (`block_context`), and every sweep tick compares: when the setting now permits the work and it did not
 * before, the card goes back in the queue by itself.
 *
 * ONCE PER CHANGE, NEVER IN A LOOP. A card is released only when the state has moved from "did not permit"
 * to "permits". If it fails again in the new state it re-blocks with THAT state recorded, so the next tick
 * sees no change and leaves it — the owner's Retry button is the door from there.
 */
export const SPEND_SETTING_LANE = "spend_lever";
export const SPEND_SETTING_NAME = "the spend setting";

export interface SpendState {
  /** FREE_ONLY | MODERATE | OPEN. */
  lever: string;
  /** An awake, not-out-of-usage seat whose claimer declared it can search the web. */
  seatSearch: boolean;
}

/**
 * Does this state let the card's work run? A paid setting lets any of it run. A search-capable seat lets run
 * ONLY a SEARCH call — a seat cannot serve a call that carries a document or a picture, or one that is not a
 * search — so the seat clause is available only to a card whose failed call was a search call (review of #217:
 * recording "a seat could search" globally made a stop on some other call look already-permitted, and the card
 * would then never be released when the setting moved).
 */
export function spendStatePermits(state: SpendState, searchCall = false): boolean {
  return state.lever !== "FREE_ONLY" || (searchCall && state.seatSearch);
}

/** Was the call that the spend setting refused a live-web SEARCH call? The refusal names the call's class. */
export function isSearchCallRefusal(text: string | null | undefined): boolean {
  return /marked 'search'/.test(text ?? "");
}

/** The firm's spend state right now. Never throws: an unreadable policy reads as the safest answer. */
export async function currentSpendState(env: Env, firmScope: string, now: Date = new Date()): Promise<SpendState> {
  let lever = "FREE_ONLY";
  try {
    const row = await env.WP_OS_DB.prepare("SELECT spend_lever FROM budget_policy WHERE firm_scope = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .bind(firmScope)
      .first<{ spend_lever: string | null }>();
    lever = row?.spend_lever ?? "MODERATE";
  } catch {
    // An unreadable policy reads as the strictest setting, so nothing is released on a guess.
    lever = "FREE_ONLY";
  }
  let seatSearch = false;
  try {
    seatSearch = (await allSeatAvailability(env, now)).some((a) => a.available && a.canSearch === true);
  } catch {
    seatSearch = false;
  }
  return { lever, seatSearch };
}

/*
 * ── A SEAT THAT DID NOT ANSWER IS NOT A SPEND DECISION (26 Oct 2026) ───────────────────────────────
 *
 * Wynn's TLC brand batch (wc_dd3481d8…) stopped on `free_only_cannot_serve_protected_work` and Sequoia was
 * emailed STUCK, asked to move the spend setting. The setting was right. The firm's Mac seat — Claude Code and
 * Codex, declared "web_search", the lane that ran the W43 batch two days earlier — had simply not answered: two
 * seat runs sat unclaimed for the router's two minutes and were ABANDONED, and by the search call the seat's
 * heartbeat was outside its freshness window, so the router saw "no seat available" and the free lanes refused.
 * Twelve minutes later the seat was checking in again.
 *
 * That is an infrastructure wait dressed as her decision. So, at Free only, a refusal is a spend question ONLY
 * when the firm has no seat that could do the work at all. When a seat with the needed capability (search, for a
 * search call) checked in within `SEAT_STILL_OURS_MS` and is not out of usage, the card waits and tries again on
 * the seat by itself: no block, no email, no attempt spent. A seat silent for longer than that is genuinely absent,
 * and then — only then — the spend setting is the question.
 */
export const SEAT_STILL_OURS_MS = 24 * 60 * 60_000;
export const SEAT_WAIT_MINUTES = 10;
export { SEAT_WAIT_PREFIX } from "../ai/subscriptionSeats";

export interface SeatWait {
  seat: string;
  /** Plain words: which seat, on which machine, last seen how long ago. */
  said: string;
  /** Set only when every seat that could serve is out of usage: the earliest known reset (ISO). The card sleeps till then. */
  resetAt?: string;
}

/**
 * Is there a seat that could take this refused call once it answers? Pure over the device rows, so it is
 * testable. A search call needs a machine that declared "web_search"; any other call takes any machine.
 */
export function seatThatCouldServe(rows: readonly DeviceRow[], searchCall: boolean, now: Date): SeatWait | null {
  // ONE SEAT, ONE PLAN, ONE LIMIT (9 Dec 2026, wc_1d6a2b09): when any machine on a seat says its usage is spent, the whole seat is
  // out. Judged per row, the local-jobs claimer (never marked spent) kept a spent Claude Code seat looking usable, so the card said
  // "did not answer in time, trying again in 10 minutes" while the weekly limit ran to Dec 11. Same lesson as seatVerdict (22 Oct).
  const spentSeats = new Set(rows.filter((r) => isSeat(r.seat) && isExhausted(r, now)).map((r) => r.seat));
  const usable = rows
    .filter((r) => isSeat(r.seat))
    .filter((r) => !searchCall || deviceCanSearch(r))
    .filter((r) => !spentSeats.has(r.seat))
    .filter((r) => {
      const age = now.getTime() - Date.parse(r.last_seen_at);
      return Number.isFinite(age) && age <= SEAT_STILL_OURS_MS;
    })
    .sort((x, y) => (x.last_seen_at < y.last_seen_at ? 1 : -1));
  const lead = usable[0];
  if (!lead || !isSeat(lead.seat)) return null;
  const age = Math.max(0, now.getTime() - Date.parse(lead.last_seen_at));
  return {
    seat: lead.seat,
    said: `the ${SEAT_REGISTRY[lead.seat].displayName} seat on ${lead.hostname ?? lead.device_id} (last checked in ${describeAge(age)} ago) did not answer in time`,
  };
}

/** When every seat is out of usage, the plain sentence for the card: which seats, and when the first one is back. Null when none is spent. */
export function seatsOutOfUsageSaid(rows: readonly DeviceRow[], now: Date): string | null {
  const spent = rows.filter((r) => isSeat(r.seat) && isExhausted(r, now));
  if (spent.length === 0) return null;
  const names = [...new Set(spent.map((r) => SEAT_REGISTRY[r.seat as keyof typeof SEAT_REGISTRY].displayName))].join(" and ");
  const first = Math.min(...spent.map((r) => Date.parse(r.exhausted_until ?? "")));
  return `the ${names} plan${names.includes(" and ") ? "s are" : " is"} out of usage until about ${new Date(first).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** The firm's seats, read once. Never throws: an unreadable table reads as "no seat", the old behaviour. */
export async function seatToWaitFor(env: Env, searchCall: boolean, now: Date = new Date()): Promise<SeatWait | null> {
  try {
    const rows =
      (
        await env.WP_OS_DB.prepare(
          "SELECT seat, device_id, hostname, agent_version, last_seen_at, exhausted_until, exhausted_reason, capabilities_json FROM subscription_seat_device",
        ).all<DeviceRow>()
      ).results ?? [];
    const serve = seatThatCouldServe(rows, searchCall, now);
    if (serve || searchCall) return serve;
    // No seat can answer because every plan is spent: say so, with the reset time, instead of "did not answer in time".
    const spent = seatsOutOfUsageSaid(rows, now);
    const first = rows.find((r) => isSeat(r.seat) && isExhausted(r, now));
    if (!spent || !first || !isSeat(first.seat)) return null;
    const resets = rows.filter((r) => isSeat(r.seat) && isExhausted(r, now)).map((r) => Date.parse(r.exhausted_until ?? "")).filter(Number.isFinite);
    return { seat: first.seat, said: spent, ...(resets.length ? { resetAt: new Date(Math.min(...resets)).toISOString() } : {}) };
  } catch {
    return null;
  }
}

export const spendStateJson = (s: SpendState, searchCall = false): string =>
  JSON.stringify({ lever: s.lever, seat_search: s.seatSearch, search_call: searchCall });

function readSpendContext(raw: string | null | undefined): (SpendState & { searchCall: boolean }) | null {
  try {
    const j = JSON.parse(raw ?? "") as { lever?: unknown; seat_search?: unknown; search_call?: unknown };
    if (typeof j.lever !== "string") return null;
    return { lever: j.lever, seatSearch: j.seat_search === true, searchCall: j.search_call === true };
  } catch {
    return null;
  }
}

/**
 * Put back in the queue every card the spend setting stopped, whose world has since changed for the better.
 * Returns the ids released. Cheap: one indexed-ish query, and nothing at all when no card is so blocked.
 */
export async function releaseSpendSettingBlocks(env: Env, now: Date = new Date()): Promise<string[]> {
  const rows =
    (
      await env.WP_OS_DB.prepare(
        `SELECT id, title, firm_scope, owner_id, block_context FROM work_card
          WHERE state = 'BLOCKED' AND block_lane = ?1
            -- A HELD CARD KEEPS ITS UNDERLYING STATE AND THE SWEEP SKIPS IT (0227): releasing it would report a resume
            -- that cannot happen and lose its blocked state while held (review of #217).
            AND held_at IS NULL LIMIT 50`,
      )
        .bind(SPEND_SETTING_LANE)
        .all<{ id: string; title: string; firm_scope: string; owner_id: string | null; block_context: string | null }>()
    ).results ?? [];
  if (rows.length === 0) return [];
  const released: string[] = [];
  const byFirm = new Map<string, SpendState>();
  for (const r of rows) {
    // A card with no readable record of what stopped it is not released on a guess; its Retry button is the door.
    const then = readSpendContext(r.block_context);
    if (!then) continue;
    let nowState = byFirm.get(r.firm_scope);
    if (!nowState) {
      nowState = await currentSpendState(env, r.firm_scope, now);
      byFirm.set(r.firm_scope, nowState);
    }
    if (!spendStatePermits(nowState, then.searchCall) || spendStatePermits(then, then.searchCall)) continue;
    const why = nowState.lever !== "FREE_ONLY" ? `the spend setting is now ${nowState.lever === "OPEN" ? "Open" : "Moderate"}` : "a subscription seat can now search the web";
    const res = await env.WP_OS_DB.prepare(
      `UPDATE work_card
          SET state = 'OPEN', work_attempts = 0, work_steps = 0, lease_until = NULL,
              work_last_failure = NULL, work_last_failure_at = NULL,
              next_action = ?2,
              block_answer = ?3, block_answered_by = 'work_sweep', block_answered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
              block_nag_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ?1 AND state = 'BLOCKED' AND block_lane = ?4 AND held_at IS NULL`,
    )
      .bind(r.id, `Back in the queue: ${why}, so this is being tried again.`.slice(0, 900), `AUTO-RETRY: ${why}`, SPEND_SETTING_LANE)
      .run();
    if ((res.meta?.changes ?? 0) === 0) continue;
    await appendEvent(env, {
      eventType: "work_card.auto_released",
      actorType: "system",
      actorId: "work_sweep",
      objectType: "work_card",
      objectId: r.id,
      firmScope: r.firm_scope,
      payload: { reason: "spend_setting_changed", was: then, now: nowState },
    });
    released.push(r.id);
  }
  return released;
}

/**
 * A CARD OUR CODE OR RUNNER STOPPED IS TRIED ONCE MORE BY ITSELF AFTER THE NEXT DEPLOY (24 Dec 2026). The fix is
 * usually what shipped, and waiting for a person to press "try it again" is how a partner's request sat. Once per
 * card ever: a second failure stays stopped and goes the ordinary way. No version to read → nothing is retried.
 *
 * ONLY WHEN THE PART THAT FAILED CHANGED (25 Dec 2026). An unrelated Worker deploy reopened a card whose Mac git step
 * had failed; it failed the same way and pinged the partner again. A card with a recorded side waits for new code on
 * that side. A card with none keeps the rule above. A card the chief or the developer holds is theirs, never this's.
 */
export async function retryFaultBlocksAfterDeploy(env: Env): Promise<string[]> {
  const shipped = Date.parse(env.WP_OS_VERSION_METADATA?.timestamp ?? "");
  if (!Number.isFinite(shipped)) return [];
  const faults = RETRYABLE_BLOCK_REASONS.filter(isFaultOnOurSide);
  const marks = faults.map((_, i) => `?${i + 2}`).join(", ");
  // A stop under one of our-side reasons that still names a partner was a question to them (before 25 Dec 2026): a deploy must not run it and ask again.
  const ours = OUR_SIDE_REASONS.map((_, i) => `?${faults.length + i + 2}`).join(", ");
  const code = faults.length + OUR_SIDE_REASONS.length + 2;
  // Filtered in the query, before LIMIT, so held cards never crowd out the ones due. NULL in the CASE comparison
  // (no code recorded, none deployed, or a person's side) is not true: unknown never reopens.
  const rows =
    (
      await env.WP_OS_DB.prepare(
        `SELECT c.id, c.firm_scope FROM work_card c
          WHERE c.state = 'BLOCKED' AND c.held_at IS NULL AND c.blocked_at IS NOT NULL AND c.blocked_at < ?1 AND c.block_reason IN (${marks})
            AND (c.block_who = 'ENGINEER' OR c.block_reason NOT IN (${ours}))
            AND NOT EXISTS (SELECT 1 FROM event_record e WHERE e.object_type = 'work_card' AND e.object_id = c.id
                              AND e.event_type = 'work_card.auto_released' AND e.payload_json LIKE '%"after_deploy"%')
            AND (c.failing_side IS NULL
                 OR c.failing_code <> CASE c.failing_side WHEN 'mac' THEN ?${code} WHEN 'worker' THEN ?${code + 1} WHEN 'lane' THEN ?${code + 2} END)
            AND NOT EXISTS (SELECT 1 FROM event_record h WHERE h.object_type = 'work_card' AND h.object_id = c.id
                              AND h.event_type IN ('work_card.stuck_chief_handed', 'work_card.stuck_developer_held')
                              AND json_extract(h.payload_json, '$.at') >= c.blocked_at
                              AND COALESCE(json_extract(h.payload_json, '$.ok'), 1) != 0)
          LIMIT 20`,
      )
        .bind(new Date(shipped).toISOString(), ...faults, ...OUR_SIDE_REASONS, deployedCode(env, "mac"), deployedCode(env, "worker"), deployedCode(env, "lane"))
        .all<{ id: string; firm_scope: string }>()
    ).results ?? [];
  const released: string[] = [];
  for (const r of rows) {
    if (!(await reopen(env, r.id, "work_sweep", "AUTO-RETRY", "a newer build is live since this stopped"))) continue;
    await env.WP_OS_DB.prepare("UPDATE work_card SET next_action = 'Being tried again: a newer build is live since this stopped.' WHERE id = ?1").bind(r.id).run();
    await appendEvent(env, {
      eventType: "work_card.auto_released",
      actorType: "system",
      actorId: "work_sweep",
      objectType: "work_card",
      objectId: r.id,
      firmScope: r.firm_scope,
      payload: { reason: "after_deploy", deployed_at: new Date(shipped).toISOString() },
    });
    released.push(r.id);
  }
  return released;
}

/**
 * "TRY EVERY STOPPED CARD AGAIN" — the one button for a morning when several cards stopped for a reason that
 * has since been fixed. Every BLOCKED card whose reason is one a retry can help (see RETRYABLE_BLOCK_REASONS),
 * except one she has already sent to an engineer: that stays until they have fixed it. Returns how many.
 */
export async function retryAllStopped(env: Env, identity: FirmUserIdentity): Promise<{ retried: number; ids: string[]; skipped: number }> {
  const identityId = identity.id;
  /*
   * ONLY WHAT SHE COULD HAVE RETRIED ONE AT A TIME (review of #217). A bulk door that skipped the gates the single
   * door and the board apply would be a way round them: an analyst or a user scoped to another firm could reopen
   * cards they cannot see or individually clear. So the candidate set is exactly the board's — the caller's privacy
   * visibility and firm scope. Either partner clears any blocked card, whoever asked (her ruling, 13 Dec 2026).
   */
  const scopes = identity.authorityScopes.filter((s) => s.scopeKey === "firm_scope").map((s) => s.scopeValue);
  const isManagingPartner = identity.roles.includes("MANAGING_PARTNER");
  const marks = RETRYABLE_BLOCK_REASONS.map((_, i) => `?${i + 1}`).join(", ");
  const visibility = privacyVisibilityClause(identity, "privacy_label");
  const rows =
    (
      await env.WP_OS_DB.prepare(
        `SELECT id, firm_scope FROM work_card
          WHERE state = 'BLOCKED' AND COALESCE(block_who, '') <> 'ENGINEER' AND block_reason IN (${marks}) AND ${visibility}
          LIMIT 200`,
      )
        .bind(...RETRYABLE_BLOCK_REASONS)
        .all<{ id: string; firm_scope: string }>()
    ).results ?? [];
  const ids: string[] = [];
  let skipped = 0;
  for (const r of rows) {
    // Firm scope: a user scoped to another firm retries none of this firm's cards. A managing partner holds every scope.
    if (!isManagingPartner && !scopes.includes(r.firm_scope)) {
      skipped += 1;
      continue;
    }
    const card = await env.WP_OS_DB.prepare("SELECT id, title, firm_scope FROM work_card WHERE id = ?1").bind(r.id).first<{ id: string; title: string; firm_scope: string }>();
    if (!card) continue;
    if (!(await reopen(env, r.id, identityId, "RETRY", "tried again with every other stopped card"))) continue;
    await record(env, card, identityId, "RETRY", "retry all stopped");
    ids.push(r.id);
  }
  return { retried: ids.length, ids, skipped };
}

/** POST /api/work-cards/retry-stopped — a person, never an employee. */
export async function handleRetryStoppedCards(ctx: RouteContext): Promise<Response> {
  if (!ctx.identity) return json({ error: "human_required" }, { status: 403 });
  const out = await retryAllStopped(ctx.env, ctx.identity);
  const left = out.skipped > 0 ? ` ${out.skipped} more ${out.skipped === 1 ? "is" : "are"} not yours to clear — a partner can.` : "";
  return json({
    ok: true,
    retried: out.retried,
    skipped: out.skipped,
    said:
      out.retried === 0
        ? `Nothing was stopped in a way a retry could help.${left}`
        : `${out.retried} stopped card${out.retried === 1 ? "" : "s"} back in the queue. They try again within a few minutes.${left}`,
  });
}

/** When this block rings again if nobody has acted, after `asked` re-asks so far. A fault rings on its own interval. */
export function nagAt(now: Date, reason?: string | null, asked = 0): string {
  const hours = isTechnicalBlock(reason) ? TECHNICAL_BLOCK_NAG_HOURS : 24 * REASK_DAYS[Math.min(Math.max(0, asked), REASK_DAYS.length - 1)]!;
  return new Date(now.getTime() + hours * 3_600_000).toISOString();
}

/** The block as stored, for the page and for the resurfacing sweep. */
export interface StoredBlock {
  id: string;
  title: string;
  firm_scope: string;
  owner_id: string | null;
  block_reason: string | null;
  block_trying: string | null;
  block_stopped: string | null;
  block_needed: string | null;
  block_who: string | null;
  block_actions_json: string | null;
  blocked_at: string | null;
  block_nag_at: string | null;
  block_nags: number;
  /** Who asked for the card by email, if anyone — the reminder goes back to them by email too. */
  requested_by_email: string | null;
  /** Why it is blocked, as a fact (`{"wait":"MAC_ASLEEP",…}`, the spend-setting record); null when unknown. */
  block_context?: string | null;
}

export const BLOCK_COLUMNS =
  "id, title, firm_scope, owner_id, block_reason, block_trying, block_stopped, block_needed, " +
  "block_who, block_actions_json, blocked_at, block_nag_at, COALESCE(block_nags, 0) AS block_nags, requested_by_email, block_context";

/**
 * NOTHING STAYS STUCK SILENTLY.
 *
 * A block nobody has acted on rings again a day later, and keeps ringing. This is the same rule
 * the roster already holds for employees — they cannot drop work they own — applied to the system
 * itself, which could previously let a block age into the bottom of a list. After three unanswered
 * rings the notice says plainly that it has been asked three times, because at that point the
 * problem is not that she missed it.
 */
export async function resurfaceStaleBlocks(env: Env, now: Date): Promise<StoredBlock[]> {
  await closeReplacedRunBlocks(env, now);
  await retryFailedStatusLines(env, now);
  // What did not get through is tried again here: an owed answer, and a missing-keys notice that did not write.
  const porter = await import("./webPropertyChange");
  await porter.resendUnsentAnswers(env, now);
  await porter.retryKeysMissingNotices(env, now);
  const rows = (
    await env.WP_OS_DB.prepare(
      `SELECT ${BLOCK_COLUMNS} FROM work_card
        WHERE state = 'BLOCKED' AND block_answered_at IS NULL
          -- HELD (0227, Wave D). A card blocked and then held keeps state = 'BLOCKED' underneath
          -- — HELD is not a state value, held_at IS NOT NULL is the fact — so without this
          -- clause a held card's stale pre-hold nag clock would still ring every 24 hours, which is
          -- exactly the silence this feature promises and the thing tests/hold.test.ts proves
          -- negatively.
          AND held_at IS NULL
          AND block_nag_at IS NOT NULL AND block_nag_at < ?1
          -- A DAILY LIMIT ASKS NOTHING OF HIM: it was told once, with "ask again tomorrow", so "still waiting on you" would be false.
          -- (The 0255 trigger gives every BLOCKED card a nag clock, so the reason is excluded here.)
          AND COALESCE(block_reason, '') <> 'daily_limit_reached'
          -- An unsent answer asks nothing of him: it is tried above, not reminded about.
          AND COALESCE(block_context, '') <> '{"wait":"ANSWER_NOT_SENT"}'
          -- A chief's own health card goes up the stuck ladder only: no partner is reminded about it.
          AND COALESCE(kind, '') <> 'CHIEF_HEALTH'
          -- 0302: THE PARTNER SAID WHEN HE WILL BE BACK. No reminder before that time has passed.
          AND (partner_back_at IS NULL OR partner_back_at < ?1)
        ORDER BY blocked_at ASC LIMIT 5`,
    )
      .bind(now.toISOString())
      .all<StoredBlock>()
  ).results ?? [];
  // The one day-1 note on a block waiting on Scooter's own answer (dayOneReask.ts); the reminders below are unchanged.
  const { dayOneReasks } = await import("./dayOneReask");
  await dayOneReasks(env, now);

  for (const row of rows) {
    const nags = (row.block_nags ?? 0) + 1;
    // D8: a preview wait whose pull request is closed or merged is never re-asked, in the OS or by email.
    const { previewWaitStillStands } = await import("./webPropertyChange");
    const wait = await previewWaitStillStands(env, row, now);
    if (!wait.ask) {
      await appendEvent(env, { eventType: "work_card.reask_not_emailed", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: row.id, firmScope: row.firm_scope, payload: { nag: nags, reason: wait.reason, will_retry: false } });
      if (!wait.released) await env.WP_OS_DB.prepare("UPDATE work_card SET block_nags = ?2, block_nag_at = ?3 WHERE id = ?1").bind(row.id, nags, nagAt(now, row.block_reason, nags)).run();
      continue;
    }
    // An answer whose email did not go is sent again instead: it waits on nobody (27 Dec 2026).
    const days = row.blocked_at ? Math.max(1, Math.round((now.getTime() - Date.parse(row.blocked_at)) / 86_400_000)) : 1;
    const who = await employeeName(env, row.owner_id);
    // R7 / R8 FOR EVERY KIND (6 Oct 2026): the reminder is the same three parts as the block itself,
    // and every way to clear it is a reply — never "on the Work page".
    const actions = (() => {
      try {
        return JSON.parse(row.block_actions_json ?? "[]") as Array<{ key: string }>;
      } catch {
        return [];
      }
    })();
    const body = [
      blockWaitDetail({ trying: row.block_trying ?? row.title, stopped: row.block_stopped ?? "", needed: row.block_needed ?? "", who: row.block_who ?? "SEQUOIA", actions }),
      nags >= BLOCK_NAGS_BEFORE_ESCALATING ? `This is the ${nags}th time of asking. If it is not yours to answer, reply "send it to an engineer".` : "",
    ].filter(Boolean).join(" ");
    await notifyQuietlyOrPartners(env, row, {
      title: `Still waiting on you: ${who} on "${row.title.slice(0, 60)}" (${days} day${days === 1 ? "" : "s"})`,
      body,
      dedupeKey: `work_card:${row.id}:block_nag:${nags}`,
    });
    /*
     * THE EMAIL IS PART OF THE RE-ASK (21 Nov 2026). The partner who asked by email hears it on the card's thread. A send
     * that failed (the mail service down, a refused key) leaves the clock where it is, so the next sweep asks the SAME
     * re-ask again; the notice ledger (cause nag:<n>) and the in-app dedupe key make sure it never lands twice.
     */
    const mail = await remindRequester(env, row, nags, now);
    // A re-ask that sent no email says why on the card (27 Nov 2026): a skip is never silent.
    if (mail && !mail.sent) {
      await appendEvent(env, { eventType: "work_card.reask_not_emailed", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: row.id, firmScope: row.firm_scope, payload: { nag: nags, reason: mail.reason, will_retry: !mail.settled } });
    }
    if (mail && !mail.sent && !mail.settled) continue;
    await env.WP_OS_DB.prepare("UPDATE work_card SET block_nags = ?2, block_nag_at = ?3 WHERE id = ?1")
      .bind(row.id, nags, nagAt(now, row.block_reason, nags))
      .run();
  }
  return rows;
}

/**
 * A LATER RUN REPLACED IT (19 Nov 2026; closed, not just silenced, 21 Nov 2026). A recurring job's card (cardKinds door
 * "JOB") still waiting on a partner when its job has since opened a newer card of the same kind for the same employee is
 * last week's question: the newer run asks afresh. It is closed as replaced, with the newer card named on it and in the
 * log. Only that card's row changes: every week's results (deliverables, candidates, notes) stay as they are.
 * A chief's daily session is not a recurring kind, so its own rule closes it (dailySessions.ts, 27 Dec 2026).
 */
export async function closeReplacedRunBlocks(env: Env, now: Date = new Date()): Promise<string[]> {
  const rows = (
    await env.WP_OS_DB.prepare(
      `SELECT c.id, c.firm_scope,
              (SELECT later.id FROM work_card later
                WHERE later.kind = c.kind AND later.owner_id IS c.owner_id AND later.created_by LIKE 'system:%' AND later.created_at > c.created_at
                ORDER BY later.created_at DESC LIMIT 1) AS later_id
         FROM work_card c
        WHERE c.state = 'BLOCKED' AND c.kind IN (SELECT value FROM json_each(?1))
          AND EXISTS (SELECT 1 FROM work_card later
                       WHERE later.kind = c.kind AND later.owner_id IS c.owner_id AND later.created_by LIKE 'system:%' AND later.created_at > c.created_at)
        LIMIT 20`,
    )
      .bind(JSON.stringify(RECURRING_CARD_KINDS))
      .all<{ id: string; firm_scope: string; later_id: string }>()
  ).results ?? [];
  for (const r of rows) {
    const line = `• ${now.toISOString().slice(0, 10)}: closed as replaced by a later run (card ${r.later_id}); its question is asked afresh there. Nothing else changed.`;
    await env.WP_OS_DB.prepare(
      `UPDATE work_card SET state = 'CANCELLED', next_action = ?2, block_nag_at = NULL, lease_until = NULL,
              description = substr(COALESCE(description, '') || char(10) || ?2, 1, 16000), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ?1 AND state = 'BLOCKED'`,
    ).bind(r.id, line).run();
    await appendEvent(env, { eventType: "work_card.replaced_by_later_run", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: r.id, firmScope: r.firm_scope, payload: { later_card_id: r.later_id } });
  }
  const { closeReplacedDailySessions } = await import("./dailySessions");
  return [...rows.map((r) => r.id), ...(await closeReplacedDailySessions(env, now))];
}

/** The block's recorded cause is a Porter wait that asks the partner for nothing (`ASKS_HIM_NOTHING`). Unknown → false. */
export function waitAsksHimNothing(blockContext: string | null | undefined): boolean {
  try {
    const wait = (JSON.parse(blockContext ?? "null") as { wait?: unknown } | null)?.wait;
    return typeof wait === "string" && ASKS_HIM_NOTHING.has(wait as PorterWaitKind);
  } catch {
    return false;
  }
}

/**
 * D5 (25 Dec 2026): ONE HONEST STATUS LINE FOR A FAULT. The partner who asked hears who has it and when he hears next,
 * once per reason; `followUp` is the one 24 h update, sent only where the first line was. No question, no doors, never
 * held for a yes. Null where no status line is owed: then the card's ordinary mail applies.
 */
export async function tellFaultStatus(
  env: Env,
  cardId: string,
  opts: { followUp?: boolean; asksToTell?: string; now?: Date } = {},
): Promise<{ sent: boolean; settled: boolean; to: string | null; reason: string } | null> {
  const card = await env.WP_OS_DB.prepare(
    "SELECT id, title, kind, requested_by_email, firm_scope, owner_id, preview_first, preview_owner_id, assigned_from_card_id, block_reason, block_who, block_lane FROM work_card WHERE id = ?1",
  ).bind(cardId).first<{ id: string; title: string; kind: string | null; requested_by_email: string | null; firm_scope: string; owner_id: string | null; preview_first: number | null; preview_owner_id: string | null; assigned_from_card_id: string | null; block_reason: string | null; block_who: string | null; block_lane: string | null }>();
  if (!card) return null;
  const reason = card.block_reason ?? "";
  const asker = partnerByEmail(card.requested_by_email)?.firstName.toUpperCase();
  // Only a partner who asked. A stop its own asker can clear, or one that is Scooter's to answer, keeps its own mail.
  // A lane that failed on Scooter's card is named to him by the catalogue, but there is nothing for him to clear: it is
  // ours. A spend-setting stop is a real money question and keeps its own mail, whoever it names.
  const laneOfOurs = isTechnicalBlock(reason) && asker === "SCOOTER";
  if (!isStatusFault(reason) || !asker || card.block_lane === SPEND_SETTING_LANE) return null;
  if (!laneOfOurs && (asker === card.block_who || card.block_who === "SCOOTER")) return null;
  const now = opts.now ?? new Date();
  const notice = (cause: string) =>
    env.WP_OS_DB.prepare("SELECT sent, sent_at FROM work_card_notice WHERE work_card_id = ?1 AND kind = 'STUCK' AND cause = ?2")
      .bind(cardId, cause)
      .first<{ sent: number; sent_at: string }>();
  const followUp = opts.followUp === true;
  // With a chief's reminders off no update follows, so the first line promises no time.
  let quiet = false;
  if (card.owner_id === "aie_wren" || card.owner_id === "aie_walker") {
    const { remindersOff } = await import("./chiefReplies");
    quiet = await remindersOff(env, card.owner_id);
  }
  if (followUp) {
    if (quiet) return null;
    // The update follows a first line that went: a card that stopped before status lines existed gets none.
    if (!(await notice(`status:${reason}`))?.sent || (await notice(`followup:${reason}`))?.sent) return null;
  }
  const email = faultStatusEmail({ title: card.title, reason, blockWho: card.block_who, cardId, followUp, quiet, now });
  const asks = opts.asksToTell ? [{ label: "Where each ask stands", bullets: opts.asksToTell.split("\n").filter(Boolean) }] : [];
  const { replyToRequester } = await import("./requestReply");
  const out = await replyToRequester(env, card, "BLOCKED", await employeeName(env, card.owner_id), "", { kind: "STUCK", cause: `${followUp ? "followup" : "status"}:${reason}` }, { ...email, sections: [...asks, ...email.sections], tldrBullets: [], statusLine: true }, Boolean(opts.asksToTell));
  if (!followUp) await keepStatusClock(env, cardId, now);
  return { sent: out.sent, settled: out.sent || !out.failed, to: out.sent ? out.to : null, reason: out.reason };
}

/** A first status line the mail service refused goes on the next sweep: its card's own clock may be days away. */
async function retryFailedStatusLines(env: Env, now: Date): Promise<void> {
  const { SEND_FAILED } = await import("./requestReply");
  const failed = await env.WP_OS_DB.prepare(
    `SELECT c.id FROM work_card c
       JOIN work_card_notice n ON n.work_card_id = c.id AND n.kind = 'STUCK' AND n.cause = 'status:' || c.block_reason AND n.sent = 0 AND n.detail LIKE ?1
      WHERE c.state = 'BLOCKED' AND c.held_at IS NULL AND c.block_answered_at IS NULL
      ORDER BY c.blocked_at ASC LIMIT 5`,
  ).bind(`${SEND_FAILED}%`).all<{ id: string }>();
  for (const card of failed.results ?? []) await tellFaultStatus(env, card.id, { now });
}

/**
 * THE CLOCK KEEPS THE PROMISE: the 24 h update is due a day after the first line went, whatever else set the card's
 * clock. A card stopped again past that time is due now, so the next sweep sends the update it is still owed.
 */
async function keepStatusClock(env: Env, cardId: string, now: Date): Promise<void> {
  const first = await env.WP_OS_DB.prepare(
    `SELECT n.sent_at FROM work_card c
       JOIN work_card_notice n ON n.work_card_id = c.id AND n.kind = 'STUCK' AND n.cause = 'status:' || c.block_reason AND n.sent = 1
      WHERE c.id = ?1
        AND NOT EXISTS (SELECT 1 FROM work_card_notice f WHERE f.work_card_id = c.id AND f.kind = 'STUCK' AND f.cause = 'followup:' || c.block_reason AND f.sent = 1)`,
  ).bind(cardId).first<{ sent_at: string }>();
  if (!first) return;
  const due = Date.parse(first.sent_at) + 24 * 3_600_000;
  await env.WP_OS_DB.prepare("UPDATE work_card SET block_nag_at = ?2 WHERE id = ?1 AND state = 'BLOCKED'")
    .bind(cardId, new Date(Math.max(now.getTime(), due)).toISOString())
    .run();
}

/**
 * THE RE-ASK BY EMAIL, FOR EVERY EMPLOYEE'S CARD THAT WAITS ON A PARTNER (her ruling 21 Nov 2026). It goes to the partner
 * the card waits on (`block_who`), on the card's thread, in the card's own employee's name. Porter's site job asked for by
 * that partner reuses his stage notice (the preview, the plan) through his own sender; every other card goes through the
 * one employee sender (`replyToRequester`). Both are written by `reAskEmail`. Null when no partner is waited on.
 * `settled`: nothing to retry (sent, already sent for this re-ask, or held in the preview lane).
 */
async function remindRequester(env: Env, row: StoredBlock, nags: number, now: Date): Promise<{ sent: boolean; settled: boolean; reason: string } | null> {
  const partner = partnerByName(row.block_who ?? "");
  // D5: the one 24 h status update to the partner who asked (once: the notice ledger holds it). It asks nothing.
  if (isStatusFault(row.block_reason)) {
    const update = await tellFaultStatus(env, row.id, { followUp: true, now });
    if (update && (!partner || isFaultOnOurSide(row.block_reason))) return update;
  }
  // A fault on our side (a lane refused, the Mac, attempts spent) waits on no partner's answer: there is nothing to re-ask.
  if (!partner || isFaultOnOurSide(row.block_reason)) return null;
  /*
   * A WAIT THAT CLEARS ITSELF IS NOT HIS TO ANSWER (23 Nov 2026, wc_59ef2d40). A build the sleeping Mac never claimed was
   * blocked "the Mac; it resumes by itself", and a day later Porter's re-ask re-sent his stage notice: "ACTION REQUIRED:
   * New preview ready", for a rebuild that had not run. A wait that asks him for nothing (the Mac, a plan reset, a key
   * the developer adds) gets its in-app ring only; a wait he clears himself (a DNS record, the Drive files) is still re-asked.
   */
  if (waitAsksHimNothing(row.block_context)) return null;
  if (row.owner_id === "aie_wren" || row.owner_id === "aie_walker") {
    const { remindersOff } = await import("./chiefReplies");
    if (await remindersOff(env, row.owner_id)) return { sent: false, settled: true, reason: "The chief's reminders are off." };
  }

  try {
    const card = await env.WP_OS_DB.prepare("SELECT id, title, kind, firm_scope, requested_by_email, preview_first, preview_owner_id, assigned_from_card_id FROM work_card WHERE id = ?1")
      .bind(row.id)
      .first<{ id: string; title: string; kind: string | null; firm_scope: string; requested_by_email: string | null; preview_first: number | null; preview_owner_id: string | null; assigned_from_card_id: string | null }>();
    if (!card) return null;
    const askedByThem = (card.requested_by_email ?? "").trim().toLowerCase() === partner.email.toLowerCase();
    if (card.kind === WEB_PROPERTY_CHANGE_KIND && askedByThem) {
      const { remindRequesterByEmail } = await import("./webPropertyChange");
      const out = await remindRequesterByEmail(env, { ...row, block_nags: nags - 1 }, now);
      return { ...out, settled: out.sent || !out.failed };
    }
    const days = row.blocked_at ? Math.max(1, Math.round((now.getTime() - Date.parse(row.blocked_at)) / 86_400_000)) : 1;
    const title = card.title.replace(/^From [^:]+@[^:]+:\s*/i, "").trim() || card.title;
    const email = reAskEmail({ nag: nags, days, title, cardId: card.id, needed: row.block_needed ?? "", nextAskAt: nagAt(now, row.block_reason, nags), now, onUs: isFaultOnOurSide(row.block_reason) });
    const { replyToRequester } = await import("./requestReply");
    const out = await replyToRequester(env, { ...card, requested_by_email: partner.email }, "BLOCKED", await employeeName(env, row.owner_id), "", { kind: isFaultOnOurSide(row.block_reason) ? "STUCK" : "QUESTION", cause: (await import("./requestReply")).reAskCause(nags, row.blocked_at) }, { ...email, tldrBullets: [] });
    return { sent: out.sent, settled: out.sent || !out.failed, reason: out.reason };
  } catch (err) {
    return { sent: false, settled: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

async function notifyQuietlyOrPartners(
  env: Env,
  row: Pick<StoredBlock, "id" | "firm_scope" | "block_who">,
  n: { title: string; body: string; dedupeKey: string },
): Promise<void> {
  const input = {
    kind: "MEETING" as const,
    severity: "WARNING" as const,
    title: n.title,
    body: n.body.slice(0, 600),
    objectType: "work_card",
    objectId: row.id,
    dedupeKey: n.dedupeKey,
    firmScope: row.firm_scope,
  };
  if (row.block_who === "SCOOTER") {
    // Asked of the registry, not typed. `block_who` names a partner by first name; the registry is
    // what turns that into the `firm_user` the notice is addressed to.
    await notifyQuietly(env, { ...input, firmUserId: partnerByName(row.block_who)!.firmUserId });
    return;
  }
  await notifyPartners(env, input);
}

async function employeeName(env: Env, id: string | null): Promise<string> {
  if (!id) return "An employee";
  const row = await env.WP_OS_DB.prepare("SELECT name FROM ai_employee WHERE id = ?1").bind(id).first<{ name: string }>();
  return row?.name ?? id;
}

// ── The four doors ────────────────────────────────────────────────────────────────────────────

export interface UnblockInput {
  action: BlockActionKey;
  /** What she typed, or the key of a fixed choice. */
  text?: string;
  choice?: string;
}

export interface UnblockResult {
  ok: boolean;
  state: string;
  /** What to tell her happened, in her own terms. */
  said: string;
}

/** What the second of two answers is told; its words are kept on the card as a note. */
export const ANSWERED_FIRST = "Somebody answered this a moment before you. Nothing was changed by yours.";

/**
 * ANSWER — the door that has to work.
 *
 * Three writes, and the card is genuinely back in the queue:
 *
 *   1. `block_answer` on the card, which is where a specialised runner (the packet chain, the
 *      monthly note) reads it — those do not run the general loop and would never see a note;
 *   2. a `work_card_note`, which the general employee loop re-reads on EVERY step and places above
 *      the original brief, and which it must acknowledge in words before it can carry on;
 *   3. state OPEN with `work_attempts` and `work_steps` back to zero, because the sweep claims
 *      OPEN and IN_PROGRESS cards and a blocked one is invisible to it.
 *
 * `allow_page` is the one choice that also DOES something: a block asking permission to open a
 * page is answered by granting it, not by describing the grant in prose the loop has to interpret.
 */
export async function answerBlock(
  env: Env,
  cardId: string,
  identityId: string,
  input: UnblockInput,
): Promise<UnblockResult> {
  const card = await env.WP_OS_DB.prepare(
    `SELECT id, title, state, firm_scope, owner_id, block_reason, block_who, description, requested_by_email, kind
       FROM work_card WHERE id = ?1`,
  )
    .bind(cardId)
    .first<{
      id: string;
      title: string;
      state: string;
      firm_scope: string;
      owner_id: string | null;
      block_reason: string | null;
      block_who: string | null;
      description: string | null;
      requested_by_email: string | null;
      kind: string | null;
    }>();
  if (!card) return { ok: false, state: "", said: "That card is not here." };
  if (card.state !== "BLOCKED") {
    return { ok: false, state: card.state, said: "This work is not blocked, so there is nothing to clear." };
  }

  /*
   * TWO ANSWERS WITHIN SECONDS: ONE WINS (13 Dec 2026). Either partner may answer, so both can, at once, after both
   * read the card BLOCKED above. Every write below carries `AND state = 'BLOCKED'`; the one that changes no row lost,
   * changes nothing, and is told so, and its door keeps the words as a note (`emailThread.ts`, below for the page).
   */
  const lost = (res: { meta?: { changes?: number } }): boolean => (res.meta?.changes ?? 0) === 0;
  const tooLate: UnblockResult = { ok: false, state: "OPEN", said: ANSWERED_FIRST };
  const who = await employeeName(env, card.owner_id);
  // Cut only past the one cap, and then saying so: a silent cut lost the end of a partner's reply.
  const typed = statedCut((input.text ?? "").trim(), PARTNER_ANSWER_MAX, "the stored email");

  if (input.action === "DROP") {
    if (typed.length < 2) return { ok: false, state: card.state, said: "Say in a few words why you are dropping it, so the record makes sense later." };
    // A site job that stopped on its way live may have merged: the drop is a partner's stop, and GitHub is asked first.
    const pressed = await (await import("./webPropertyChange")).pressStop(env, card.id, identityId, { to: "CANCEL" }, typed);
    if (pressed?.landing) {
      await record(env, card, identityId, "DROP", typed);
      return { ok: true, state: "OPEN", said: pressed.said };
    }
    const wrote = await env.WP_OS_DB.prepare(
      `UPDATE work_card
          SET state = 'CANCELLED', next_action = NULL,
              description = substr(COALESCE(description, '') || char(10) || '• Dropped by you: ' || ?2, 1, 16000),
              block_answer = ?2, block_answered_by = ?3, block_answered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
              block_nag_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ?1 AND state = 'BLOCKED'`,
    )
      .bind(card.id, typed.slice(0, PARTNER_ANSWER_MAX), identityId)
      .run();
    if (lost(wrote)) return tooLate;
    await record(env, card, identityId, "DROP", typed);
    // Fire-and-forget, like every other notification path in this file: the drop itself is already
    // committed above, and a failure telling the requester must never undo or fail the drop.
    // Both partners hear a stopped landing in one line each, so the requester is not told twice.
    if (pressed) await pressed.tell();
    else await notifyRequesterOfDrop(env, card, who, typed).catch((err) => console.error("drop notice failed", err));
    return { ok: true, state: "CANCELLED", said: pressed?.said ?? `Dropped. ${who} stops asking, and your reason is on the record.` };
  }

  if (input.action === "ESCALATE") {
    // STILL BLOCKED, DELIBERATELY. Escalating is not clearing: the work has not moved and saying it
    // has would be the "runs but inert" failure in a nicer jacket. What changes is who it is
    // addressed to and that somebody outside this office now knows.
    const wrote = await env.WP_OS_DB.prepare(
      `UPDATE work_card
          SET block_who = 'ENGINEER',
              block_needed = ?2,
              block_answer = ?3, block_answered_by = ?4, block_answered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
              block_nag_at = ?5, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ?1 AND state = 'BLOCKED'`,
    )
      .bind(
        card.id,
        "An engineer has to look at this one — it is not something you can answer.",
        typed.slice(0, PARTNER_ANSWER_MAX) || "Sent to an engineer.",
        identityId,
        nagAt(new Date()),
      )
      .run();
    if (lost(wrote)) return tooLate;
    await notifyPartners(env, {
      kind: "MEETING",
      severity: "WARNING",
      title: `Sent to an engineer: ${who} on "${card.title.slice(0, 60)}"`,
      body: `${typed || "No extra detail was given."} They will need the card and what it was asked to do. It stays blocked until they have fixed it.`,
      objectType: "work_card",
      objectId: card.id,
      dedupeKey: `work_card:${card.id}:escalated`,
      firmScope: card.firm_scope,
    });
    await record(env, card, identityId, "ESCALATE", typed);
    return { ok: true, state: "BLOCKED", said: "Sent to an engineer. It stays on this list until they have fixed it, so it cannot go quiet." };
  }

  /*
   * ── THE FOUR DOORS A TECHNICAL BLOCK NEEDS (17 Sep 2026) ───────────────────────────────────
   *
   * The test this feature is judged against: SHE COULD HAVE FIXED THAT NIGHT'S FAILURE WITHOUT AN
   * ENGINEER. Every one of these is a real write, and every one ends with the card back in the
   * queue — a door that records an intention and leaves the work blocked is the same "runs but
   * inert" defect answering a question used to be.
   */
  if (input.action === "RETRY" || input.action === "ANOTHER_LANE" || input.action === "PAUSE_LANE") {
    const lane = await laneOf(env, cardId);
    let said: string;
    if (input.action === "RETRY") {
      said = `Back in the queue. ${who} tries again within a few minutes, the same way as before.`;
    } else {
      if (!lane) {
        return {
          ok: false,
          state: card.state,
          said: "This one did not record which model refused it, so there is nothing to stand down. Try it again, or send it to an engineer.",
        };
      }
      const hours = input.action === "PAUSE_LANE" ? LANE_PAUSE_HOURS : LANE_STAND_DOWN_HOURS;
      await standLaneDown(env, lane.key, identityId, hours, card.title);
      said =
        input.action === "PAUSE_LANE"
          ? `${lane.name} is stood down for a week — nothing in the firm will use it until then, and it comes back on its own. The work is back in the queue.`
          : `${lane.name} is stood down for six hours, so the next run has to take a different one. ${who} tries again within a few minutes.`;
    }
    if (!(await reopen(env, cardId, identityId, input.action, typed))) return tooLate;
    await record(env, card, identityId, input.action, typed || said);
    return { ok: true, state: "OPEN", said };
  }

  if (input.action === "HAND_ON") {
    // The employee is named by `choice`, because the roster is not something the catalogue can
    // know — the page offers whoever is actually employed and the server refuses anybody else.
    const seat = (input.choice ?? "").trim();
    const to = seat
      ? await env.WP_OS_DB.prepare("SELECT id, name FROM ai_employee WHERE id = ?1 AND status = 'ACTIVE'").bind(seat).first<{ id: string; name: string }>()
      : null;
    if (!to) return { ok: false, state: card.state, said: "Pick which employee should take it." };
    if (to.id === card.owner_id) return { ok: false, state: card.state, said: `${who} already has this one. Pick somebody else.` };
    const wrote = await env.WP_OS_DB.prepare(
      `UPDATE work_card
          SET owner_type = 'AI', owner_id = ?2, state = 'OPEN', work_attempts = 0, work_steps = 0, lease_until = NULL,
              work_last_failure = NULL, work_last_failure_at = NULL,
              next_action = ?3,
              block_answer = ?4, block_answered_by = ?5, block_answered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
              block_nag_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ?1 AND state = 'BLOCKED'`,
    )
      .bind(card.id, to.id, `Handed to ${to.name} by you.`.slice(0, 900), `Handed to ${to.name}. ${typed}`.trim().slice(0, PARTNER_ANSWER_MAX), identityId)
      .run();
    if (lost(wrote)) return tooLate;
    await leaveNote(env, card.id, identityId, `This has moved to you from ${who}. ${typed || "It stopped on the way through and you are starting it again."}`);
    await record(env, card, identityId, "HAND_ON", `${to.name}: ${typed}`);
    return { ok: true, state: "OPEN", said: `${to.name} has it now and starts within a few minutes.` };
  }

  // ANSWER and CHANGE both put the work back in the queue; they differ in what the employee reads.
  if (input.action === "CHANGE") {
    if (typed.length < 5) return { ok: false, state: card.state, said: "Write the job again in your own words — that is what they will work from." };
    const wrote = await env.WP_OS_DB.prepare(
      `UPDATE work_card
          SET state = 'OPEN', title = ?1, next_action = ?2, work_attempts = 0, work_steps = 0, lease_until = NULL,
              block_answer = ?3, block_answered_by = ?4, block_answered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
              block_nag_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ?5 AND state = 'BLOCKED'`,
    )
      .bind(card.title, typed.slice(0, 900), typed.slice(0, PARTNER_ANSWER_MAX), identityId, card.id)
      .run();
    if (lost(wrote)) return tooLate;
    await leaveNote(env, card.id, identityId, `What you asked for has changed. This is the job now: ${typed}`);
    await record(env, card, identityId, "CHANGE", typed);
    return { ok: true, state: "OPEN", said: `${who} picks this up again within a few minutes, working from your new words.` };
  }

  // ANSWER.
  const choice = (input.choice ?? "").trim();
  const answer = typed || choiceLabel(choice);
  if (!answer) return { ok: false, state: card.state, said: "Type your answer, or pick one of the options." };

  const grantsPage = choice === "allow_page";
  const wrote = await env.WP_OS_DB.prepare(
    `UPDATE work_card
        SET state = 'OPEN', work_attempts = 0, work_steps = 0, lease_until = NULL,
            allows_browser = CASE WHEN ?2 = 1 THEN 1 ELSE allows_browser END,
            next_action = ?3,
            block_answer = ?4, block_answered_by = ?5, block_answered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            block_nag_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?1 AND state = 'BLOCKED'`,
  )
    .bind(card.id, grantsPage ? 1 : 0, `You answered: ${answer}`.slice(0, 900), answer.slice(0, PARTNER_ANSWER_MAX), identityId)
    .run();
  if (lost(wrote)) return tooLate;

  // The steering note is what the general loop reads. Written as her answer to a question, not as a
  // new instruction, so the employee resumes rather than restarting.
  await leaveNote(env, card.id, identityId, `You asked what to do. The answer is: ${answer}`);
  await record(env, card, identityId, "ANSWER", answer);
  return {
    ok: true,
    state: "OPEN",
    said: grantsPage
      ? `${who} can open that page now and picks the work up again within a few minutes.`
      : `${who} picks this up again within a few minutes, with your answer in front of them.`,
  };
}

function choiceLabel(choice: string): string {
  if (choice === "allow_page") return "Yes — open it.";
  if (choice === "deny_page") return "No — carry on without opening it.";
  return "";
}

/**
 * A note the employee must acknowledge, written by the partner who answered.
 *
 * Written directly rather than through `handleAddWorkCardNote`: that handler refuses a card it
 * thinks nobody will read, and by the time this runs the card is already back to OPEN.
 */
async function leaveNote(env: Env, cardId: string, authorId: string, body: string): Promise<void> {
  // A note's author is a person (`work_card_note.author_id` references firm_user, 0134). A chief's answer goes on the
  // card's own text, which the employee reads, and is never written under a partner's name.
  if (authorId.startsWith("aie_")) {
    await appendFinding(env, { id: cardId, description: null } as Parameters<typeof appendFinding>[1], body);
    return;
  }
  await env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body) VALUES (?1, ?2, ?3, ?4)")
    .bind(`wcn_${crypto.randomUUID()}`, cardId, authorId, statedCut(body, PARTNER_WORDS_ON_CARD, "the card's answer"))
    .run();
}

/** Which lane this block named, if any. Null means nothing to stand down. */
async function laneOf(env: Env, cardId: string): Promise<{ key: string; name: string } | null> {
  const row = await env.WP_OS_DB.prepare("SELECT block_lane, block_lane_name FROM work_card WHERE id = ?1")
    .bind(cardId)
    .first<{ block_lane: string | null; block_lane_name: string | null }>();
  if (!row?.block_lane) return null;
  return { key: row.block_lane, name: row.block_lane_name ?? row.block_lane };
}

/**
 * STAND A LANE DOWN — the write that makes "stop using this one" a fact rather than a promise.
 *
 * `paused_until`, not `enabled = 0`. `enabled` is the operator's own switch on the Integrations
 * page with no clock attached to it, and a button on a work card that turns a vendor off for ever,
 * from a surface with no way to turn it back on, is a trap. A pause names who set it and why (the
 * database refuses one that does not — migration 0185) and expires by itself.
 *
 * Every place that picks a lane to run on honours this; `validate:stopped-cards` is what keeps that
 * true for the next one somebody writes.
 */
async function standLaneDown(env: Env, laneKey: string, byId: string, hours: number, cardTitle: string): Promise<void> {
  const until = new Date(Date.now() + hours * 3_600_000).toISOString();
  await env.WP_OS_DB.prepare(
    "UPDATE provider_registry SET paused_until = ?2, paused_reason = ?3, paused_by = ?4 WHERE provider_key = ?1",
  )
    .bind(laneKey, until, `Stood down from the work card "${cardTitle.slice(0, 80)}" after it refused the work.`, byId)
    .run();
  await appendEvent(env, {
    eventType: "provider.stood_down",
    actorType: "firm_user",
    actorId: byId,
    objectType: "provider_registry",
    objectId: laneKey,
    firmScope: "west-peek",
    payload: { until, hours },
  });
}

/** Put the card back in the queue with a clean slate — the half every fault door shares. */
async function reopen(env: Env, cardId: string, identityId: string, action: string, typed: string): Promise<boolean> {
  const res = await env.WP_OS_DB.prepare(
    `UPDATE work_card
        SET state = 'OPEN', work_attempts = 0, work_steps = 0, lease_until = NULL,
            -- The failure is cleared because it is no longer the current fact about this card.
            -- What happened is on the record; what the page shows is where the work IS.
            work_last_failure = NULL, work_last_failure_at = NULL,
            next_action = ?2,
            block_answer = ?3, block_answered_by = ?4, block_answered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            block_nag_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?1 AND state = 'BLOCKED'`,
  )
    .bind(cardId, "Being tried again — you sent it back.", `${action}${typed ? `: ${typed}` : ""}`.slice(0, PARTNER_ANSWER_MAX), identityId)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

/**
 * DROP TELLS WHOEVER ASKED, IN A PREVIEW SHE APPROVES BEFORE IT GOES (her explicit ask, 22 Sep
 * 2026).
 *
 * "Dropped" used to be silent past the record on the card: the requester — if there was one — went
 * on believing the work was still coming, and found out only by asking. One case (Scooter's) had to
 * be hand-filed as a `preview_approval` because nothing did this automatically.
 *
 * SKIPPED WHEN THERE IS NOBODY TO TELL. `requested_by_email` is set only by `openAssignmentCard`
 * after DKIM/DMARC passed (migration 0160); a card she opened herself, or a scheduled duty, has none
 * — there is no requester who is owed an explanation, so this is silent, not a notice to nobody.
 *
 * FILED, NEVER SENT DIRECTLY. This goes through the exact door `filePreview` is — a PENDING
 * `preview_approval` row with `laneReason: 'ASKED_FOR'`, on her Home and in her inbox with Send it /
 * Send it back / Dismiss. There is no direct-send path here and none should exist: a drop notice is
 * still outbound mail on the firm's behalf, and every one of those goes through the lane.
 *
 * THE BUSY-EXECUTIVE SHAPE, in the employee's own voice — the same `renderExecEmail` every other
 * partner-facing notice in this codebase uses (see `replyToRequester` in `requestReply.ts`), with
 * the already-required, already-captured drop reason (`block_answer`) as the finding.
 */
async function notifyRequesterOfDrop(
  env: Env,
  card: { id: string; title: string; firm_scope: string; requested_by_email: string | null; kind: string | null },
  who: string,
  reason: string,
): Promise<void> {
  const requester = (card.requested_by_email ?? "").trim().toLowerCase();
  if (!requester) return;

  const owner = previewOwnerFor({ requestedByEmail: requester });
  const findings = bulletsFrom(reason);
  const email: ExecEmailInput = {
    employee: who,
    what: `dropped — ${card.title.slice(0, 60)}`,
    tldr: `${who} dropped what you asked for: ${card.title}. Nothing is coming unless you ask again.`,
    sections: [
      { label: "What you asked", bullets: [card.title] },
      { label: "What's true", bullets: findings.length ? findings : ["No further detail was given."] },
      {
        label: "Your call",
        bullets: [
          "Nothing, if this no longer matters.",
          `Ask again and ${who} will pick it back up — reply and say so.`,
        ],
      },
    ],
    details: reason,
  };
  const rendered = renderExecEmail(email);
  await filePreview(env, {
    employee: who,
    what: `dropped — ${card.title.slice(0, 60)}`,
    subject: rendered.subject,
    bodyText: rendered.text,
    bodyHtml: rendered.html,
    recipient: requester,
    laneReason: "ASKED_FOR",
    owner,
    workCardId: card.id,
    cardKind: card.kind ?? null,
    firmScope: card.firm_scope,
  });
}

async function record(env: Env, card: { id: string; firm_scope: string }, actorId: string, action: string, text: string): Promise<void> {
  await appendEvent(env, {
    eventType: "work_card.unblocked",
    actorType: actorId.startsWith("aie_") ? "ai_employee" : "firm_user",
    actorId,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { action, said: text.slice(0, 300) },
  });
}

// ── HTTP ──────────────────────────────────────────────────────────────────────────────────────

/** POST /api/work-cards/:id/unblock — the button on the card. */
export async function handleUnblockWorkCard(ctx: RouteContext): Promise<Response> {
  const cardId = ctx.params.id;
  if (!cardId) return json({ error: "invalid_input" }, { status: 400 });
  const body = (await ctx.request.json().catch(() => null)) as { action?: unknown; text?: unknown; choice?: unknown } | null;
  const action = String(body?.action ?? "") as BlockActionKey;
  if (!BLOCK_ACTIONS.includes(action)) {
    return json(
      {
        error: "invalid_input",
        detail:
          "Say what you are doing with it: answering it, changing it, dropping it, sending it to an engineer, " +
          "trying it again, sending it to a different model, standing that model down, or handing it to somebody else.",
      },
      { status: 400 },
    );
  }
  // A PERSON CLEARS A BLOCK. An employee answering the question it asked would be the loop talking
  // to itself, which is the failure work_card_note's author_id column already refuses.
  if (!ctx.identity) return json({ error: "human_required" }, { status: 403 });

  // EITHER PARTNER CLEARS IT, WHOEVER ASKED AND WHOEVER IT WAS HANDED TO (her ruling, 13 Dec 2026). What an answer may
  // APPROVE is decided where it is read, from the person recorded here (`approvingPartner`), never at this door.
  const out = await answerBlock(ctx.env, cardId, ctx.identity.id, {
    action,
    text: typeof body?.text === "string" ? body.text : undefined,
    choice: typeof body?.choice === "string" ? body.choice : undefined,
  });
  // Somebody answered while this page was open: the words typed here are kept as a note the next run reads, never lost.
  const typedHere = typeof body?.text === "string" ? body.text.trim() : "";
  if (!out.ok && typedHere && action === "ANSWER" && (out.state === "OPEN" || out.state === "IN_PROGRESS")) {
    await leaveNote(ctx.env, cardId, ctx.identity.id, statedCut(typedHere, PARTNER_ANSWER_MAX, "the note"));
    return json({ ...out, said: `${out.said} Your words are kept as a note on the card, and the next run reads them.` }, { status: 409 });
  }
  return json(out, { status: out.ok ? 200 : 409 });
}

/** The stored block, read back for a page. Null for a card that is not blocked. */
export function blockOf(
  row: Partial<StoredBlock> & { state?: string; block_lane?: string | null; block_lane_name?: string | null; block_raw?: string | null },
): (Block & { blockedAt: string | null; lane: string | null; laneName: string | null; raw: string | null }) | null {
  if (row.state !== "BLOCKED" || !row.block_stopped) return null;
  let actions: Block["actions"] = [];
  try {
    actions = JSON.parse(row.block_actions_json ?? "[]") as Block["actions"];
  } catch {
    actions = [];
  }
  return {
    reason: (row.block_reason ?? "a_question_for_you") as BlockReason,
    trying: row.block_trying ?? "",
    stopped: row.block_stopped,
    needed: row.block_needed ?? "",
    who: (row.block_who ?? "SEQUOIA") as Block["who"],
    // THE DOORS ARE STORED WHEN THE CARD STOPS, so a card that stopped before "try it again" existed would
    // keep its old list for ever. Added on the way out, so every stopped card is retryable.
    actions: withRetryDoor(actions, row.block_reason),
    blockedAt: row.blocked_at ?? null,
    // 0185 — what the doors act on, and the appendix behind "show me what it said". `raw` is the
    // provider's verbatim text and is NEVER the headline: the page keeps it shut until she opens it.
    lane: row.block_lane ?? null,
    laneName: row.block_lane_name ?? null,
    raw: row.block_raw ?? null,
  };
}

/**
 * PUT A WRONGLY CLEARED BLOCK BACK, REMINDER AND ALL (9 Oct 2026, rule 3).
 *
 * Scooter's NEW email "New site build: voting.topbarz.xyz/entry" was recorded as the answer to his
 * spam card's preview gate: `block_answer` set, the card OPEN, and `block_nag_at` wiped — so even once
 * somebody put the card back to BLOCKED by hand, no reminder would ever have rung. Restoring a block is
 * this function and nothing else: the block's own words stay (they were never wrong), the recorded
 * "answer" goes, and the reminder clock is set again from now. Only a card that was answered — OPEN or
 * IN_PROGRESS with an answer on it and its block still described — can be restored; anything else is
 * left exactly as it is. Returns whether the card was restored.
 */
export async function restoreBlock(env: Env, cardId: string, why: string, now: Date = new Date()): Promise<boolean> {
  const row = await env.WP_OS_DB.prepare("SELECT block_reason FROM work_card WHERE id = ?1").bind(cardId).first<{ block_reason: string | null }>();
  const res = await env.WP_OS_DB.prepare(
    `UPDATE work_card
        SET state = 'BLOCKED',
            block_answer = NULL, block_answered_by = NULL, block_answered_at = NULL,
            block_nag_at = ?2, lease_until = NULL,
            description = substr(COALESCE(description, '') || char(10) || '• Block restored: ' || ?3, 1, 16000),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?1 AND state IN ('OPEN', 'IN_PROGRESS') AND block_answered_at IS NOT NULL
        AND IFNULL(length(trim(block_trying)), 0) > 0 AND IFNULL(length(trim(block_stopped)), 0) > 0
        AND IFNULL(length(trim(block_needed)), 0) > 0 AND block_who IS NOT NULL`,
  )
    .bind(cardId, nagAt(now, row?.block_reason ?? null), why.slice(0, 400))
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

/**
 * THE PARTNER WHO ASKED SAID WHEN HE WILL BE BACK (0302; `partnerBackIn`). Recorded on the card —
 * the time, his words, and a line in its history — so `resurfaceStaleBlocks` sends no reminder
 * before then. A later reply that names a new time replaces it. Returns what was recorded.
 */
export async function recordPartnerBack(env: Env, cardId: string, back: PartnerBack | null, partnerFirstName: string): Promise<PartnerBack | null> {
  if (!back) return null;
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(back.back_at));
  await env.WP_OS_DB.prepare(
    "UPDATE work_card SET partner_back_at = ?2, partner_back_words = ?3, description = substr(COALESCE(description, '') || char(10) || '• ' || ?4, 1, 16000) WHERE id = ?1",
  )
    .bind(cardId, back.back_at, back.words, `${partnerFirstName} said when to expect him (${back.when}): "${back.words}". No reminder about this card before ${day} CT.`)
    .run();
  return back;
}
