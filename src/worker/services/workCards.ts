import { recordCcFrom } from "./ccPartners";
import { ownershipFromWords } from "./handOff";
import { ownershipView } from "../../shared/work/partnerOwnership";
import { z } from "zod";
import type { Env } from "../env";
import { artifactAskFromWords } from "../../shared/artifacts/artifact";
import { SUBSCRIPTION_CLAIMER_EMAIL, type FirmUserIdentity } from "../auth";
import { parsePartnerMessageAsk, partnerMessageTitle, toldNames } from "../../shared/intake/partnerMessage";
import type { RouteContext } from "../router";
import { json } from "../router";
import { appendEvent } from "../events";
import { privacyLabelSchema, DEFAULT_PRIVACY_LABEL } from "../../shared/privacy";
import { actorFromIdentity, authorize, canAccessPrivacyLabel, privacyVisibilityClause } from "./authorize";
import { getVisibleCapture } from "./captures";
import { blockOf } from "./blocks";
import {
  NO_KIND_FILTER_VALUE,
  RECORD_GROUP_COLUMNS,
  RECORD_GROUP_SQL,
  RECORD_ORIGIN_KINDS,
  RECORD_STATES,
  monthLabel,
  recordOriginLabel,
  searchTerms,
  type RecordOriginKind,
  type RecordState,
} from "../../shared/work/record";
import { PARTNERS, partnerByEmail, partnerByFirmUserId } from "../../shared/registry/partners";
import { cardKind, startableByHand } from "../../shared/work/cardKinds";
import { originBadgeText, originOf } from "../../shared/work/origin";
import { hostsSentence, type WebPropertyAsk } from "../../shared/intake/webPropertyChange";
import { loadRegistry } from "./webPropertyRegistry";
import { queueStamp } from "./workQueue";
import { PARTNER_SESSION_KIND, WEB_PROPERTY_CHANGE_KIND } from "../../shared/work/localJobs";
import { plainTitle, siteTries } from "../../shared/work/siteChange";
import { CARD_STATES } from "../../shared/work/workCards";

/**
 * Work spine (P3): the unit of governed work. State transitions are enforced
 * here; every material mutation appends to the event spine (D15).
 */

export interface WorkCardRow {
  id: string;
  kind: string | null;
  capture_id: string | null;
  title: string;
  description: string | null;
  domain_id: string | null;
  machine_id: number | null;
  owner_type: string;
  owner_id: string | null;
  state: string;
  priority: string;
  privacy_label: string;
  /**
   * THE TWO LABELS THE OWNER ASKED FOR, and they are two because one column answering both
   * questions is what sent a hire search to the dearest model on the account.
   *
   *   model_access → WHICH MODELS MAY SEE IT. PUBLIC_MODEL_APPROVED (default) or
   *                   PRIVATE_MODEL_ONLY: LP names, deal terms, fund figures, diligence.
   *   audience     → PREVIEW AND APPROVAL. External is anyone but sequoia@ or scooter@.
   *
   * Neither is derived from the other: an LP memo for Sequoia is PRIVATE_MODEL_ONLY AND internal;
   * an event kit for a guest is PUBLIC_MODEL_APPROVED AND external.
   */
  model_access: string;
  audience: string;
  firm_scope: string;
  next_action: string | null;
  due_at: string | null;
  created_by: string;
  /**
   * THE TWO FIELDS ON EVERY WORK CARD, and the person behind the second of them (0183, 0190).
   *
   *     Who is this for?     [ Scooter          ]     → result_recipient
   *     Show me first?       [✓]                      → preview_first
   *
   * 0183 added the first two columns and NOTHING EVER WROTE EITHER. The preview lane has therefore
   * never run: `preview_approval` holds zero rows. These three are the reachable half.
   *
   * `preview_first` is a CHECKBOX WITH A SMART DEFAULT, never a rule derived from the recipient.
   * NULL is "nobody said" and the default rule decides from the address; 1 and 0 are a person
   * saying. `previewStartsTicked` in shared/work/previewLane.ts is only where the box STARTS.
   *
   * `preview_owner_id` is who ticked it, and therefore whose preview the result becomes. See
   * `previewOwnerFor`: Scooter's previews are Scooter's to answer.
   */
  preview_first: number | null;
  result_recipient: string | null;
  preview_owner_id: string | null;
  /** The authenticated address this work was asked for from, when it was asked for by email (0160). */
  requested_by_email: string | null;
  /**
   * HELD (0227, Wave D). Her own words on why a card is paused, so its owning employee can relay
   * them to anyone who asks — "I want to make sure I'm at my desk when this one is being done since
   * it's a big job." Required by a row trigger whenever `held_at` is set; all three are NULL
   * otherwise, and `releaseHeldCard` clears them together, never leaving a stale reason attributed
   * to a card that is no longer held.
   *
   * NOT A `state` VALUE — see the long comment on migration 0227. `state` keeps whatever it
   * legitimately was (OPEN, IN_PROGRESS or BLOCKED) while a card is held; `held_at IS NOT NULL` is
   * the actual fact, and every route that hands a card to the client synthesises `state: "HELD"`
   * in its place so the client never has to know the database did not widen a column to hold it.
   */
  held_reason: string | null;
  held_by: string | null;
  held_at: string | null;
  created_at: string;
  updated_at: string;
}

/** The stored states — the shared list, never a second copy (shared/work/workCards.ts). */
export const WORK_CARD_STATES = CARD_STATES;
export type WorkCardState = (typeof WORK_CARD_STATES)[number];

/** The state a card ACTUALLY reads as, `held_at` layered over the stored column (0227, Wave D). */
export function displayState(card: { state: string; held_at?: string | null }): string {
  return card.held_at ? "HELD" : card.state;
}

/**
 * Which moves are legal.
 *
 * TWO RULES, AND THE SECOND ONE IS WHY THIS TABLE WAS WRONG. First: nothing is deleted, so every
 * terminal state can be walked back — a card is a record of what the firm decided, and a decision
 * gets revisited. Second, and the one that actually bit: **this table must permit every move the
 * interface offers.** It did not. `CANCELLED` allowed nothing at all while the page rendered a
 * "Put it back" button on exactly those cards, and `OPEN` did not allow `DONE` while every open
 * card rendered a "Done" button. Both 409'd. The card sat there, the operator pressed the button,
 * and nothing happened — the failure was a one-line notice under a legend most of the way up the
 * page.
 *
 * Walking back always lands on OPEN rather than on whatever the card was before. What it was is
 * history; what it is now is undecided, and reconstructing a prior state would be inventing one.
 *
 * `tests/workCardModel.test.ts` asserts this table against the moves the page can offer, so the two
 * cannot drift apart again in silence.
 *
 * HELD (0227, Wave D) IS NOT IN THIS TABLE AT ALL, because it is not a value of `state` — see the
 * long comment on migration 0227. Holding and releasing go through their own doors (`holdCard`,
 * `releaseHeldCard`), which read and write `held_at` directly rather than asking this table
 * anything; `handleUpdateWorkCard` below refuses to let a plain state change touch a held card by
 * hand, in either direction.
 */
const ALLOWED_TRANSITIONS: Readonly<Record<WorkCardState, readonly WorkCardState[]>> = {
  OPEN: ["IN_PROGRESS", "BLOCKED", "DONE", "CANCELLED"],
  IN_PROGRESS: ["OPEN", "BLOCKED", "DONE", "CANCELLED"],
  BLOCKED: ["OPEN", "IN_PROGRESS", "DONE", "CANCELLED"],
  DONE: ["OPEN"], // reopened
  CANCELLED: ["OPEN"], // put back — the decision not to act was revisited
};

/** Whether a move is legal. The single reader of the table above, so nothing consults it twice. */
export function canTransition(from: WorkCardState, to: WorkCardState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/**
 * The moves the Work page can put in front of somebody, as a function of the card's state.
 *
 * Kept beside the table it has to agree with, and exported so a test can hold them together. This
 * is the honest shape of the coupling: the page decides which buttons exist, the server decides
 * which moves are legal, and there is no reason for those two to be discovered as different at
 * runtime by an operator pressing a button.
 */
export function offeredMoves(state: WorkCardState): readonly WorkCardState[] {
  // A finished or dropped card is out of the live board and offers exactly one move: back to open.
  // Everything else is live and offers the working moves. HELD is not a `state` value (0227) — it
  // is `held_at IS NOT NULL` layered on top — so it has no row in this table at all; the card page
  // offers Release regardless of what `offeredMoves` says about the underlying stored state.
  if (state === "DONE" || state === "CANCELLED") return ["OPEN"];
  const out: WorkCardState[] = ["DONE", "CANCELLED"];
  if (state === "OPEN") out.unshift("IN_PROGRESS");
  return out;
}

export class WorkCardError extends Error {
  constructor(
    public status: number,
    public code: string,
    detail?: string,
  ) {
    super(detail ?? code);
  }
}

const createWorkCardSchema = z.object({
  capture_id: z.string().min(1).optional(),
  title: z.string().trim().min(1),
  description: z.string().optional(),
  domain_id: z.string().trim().min(1).optional(),
  machine_id: z.number().int().positive().optional(),
  owner_type: z.enum(["HUMAN", "AI", "UNASSIGNED"]).optional(),
  owner_id: z.string().trim().min(1).optional(),
  priority: z.string().trim().min(1).optional(),
  /** Optional instruction for whoever works it. */
  prompt: z.string().max(4000).optional(),
  privacy_label: privacyLabelSchema.optional(),
  /*
   * DEFAULTS ARE THE DESIGN HERE, not a convenience. "MOST WORK IS INTERNAL AND NOT-CONFIDENTIAL SO
   * CAN USE FREE TRAINING MODELS WITH REASONING AND CLOSE TO $0." If the common case needed a
   * deliberate tick it would go unticked, the free lanes would stay unused, and the bill would not
   * move — which is exactly the state this change exists to leave behind.
   */
  model_access: z.enum(["PUBLIC_MODEL_APPROVED", "PRIVATE_MODEL_ONLY"]).default("PUBLIC_MODEL_APPROVED"),
  audience: z.enum(["INTERNAL", "EXTERNAL"]).default("INTERNAL"),
  next_action: z.string().optional(),
  due_at: z.string().trim().min(1).optional(),
  /*
   * HER TWO FIELDS. Present on every card, always.
   *
   * `result_recipient` blank means IT IS FOR HER: it lands on Home, there is nothing to send and
   * nothing to preview. `preview_first` omitted is "nobody said" (NULL), which leaves the default
   * rule to decide from the address — that is what a machine-created card carries. The UI always
   * sends a boolean, because the box is always on the form and always hers to change.
   */
  result_recipient: z.string().trim().max(200).nullable().optional(),
  preview_first: z.boolean().nullable().optional(),
  /*
   * `kind` WAS A SECOND NEVER-SENT FIELD (Wave B, plan §2/§8). `CreateWorkCardInput` has carried it
   * and `createWorkCardInternal` has written it since 19 Sep — this schema simply never let it
   * through, so a card typed directly in the OS could only ever become `ARTIFACT`, inferred from her
   * words. Checked against `src/shared/work/cardKinds.ts` in the handler below, not restated as a
   * second enum here: an enum copied from the registry is the same "two lists" defect the registry
   * exists to end.
   */
  kind: z.string().trim().min(1).optional(),
  /**
   * "<Employee>, tell <Partner>: <what to say>" — the PARTNER_MESSAGE ask in the words an email to os@ uses, read by the
   * same `parsePartnerMessageAsk` (scripts/ops/tell-partner.mjs). Fills the owner, the partner and the instruction.
   */
  partner_message: z.string().trim().min(1).max(4200).optional(),
  /** The job this one came from; its thread carries this one's email (see `handleCreateWorkCard`). */
  from_card_id: z.string().trim().min(1).optional(),
  /**
   * WEB_PROPERTY_CHANGE ONLY. The site, chosen from a dropdown of `WEB_PROPERTIES` hosts — never
   * free text. The handler below is where that rule is actually enforced; this is just the shape.
   */
  property_host: z.string().trim().min(1).optional(),
});

const updateWorkCardSchema = z
  .object({
    state: z.enum(WORK_CARD_STATES).optional(),
    title: z.string().trim().min(1).optional(),
    description: z.string().nullable().optional(),
    owner_type: z.enum(["HUMAN", "AI", "UNASSIGNED"]).optional(),
    owner_id: z.string().trim().min(1).nullable().optional(),
    priority: z.string().trim().min(1).optional(),
    next_action: z.string().nullable().optional(),
    prompt: z.string().max(4000).nullable().optional(),
    due_at: z.string().trim().min(1).nullable().optional(),
    /*
     * ALWAYS HERS TO CHANGE, INCLUDING AFTER THE CARD EXISTS. Her rule is that the box is always
     * present and always hers; a form that could only be answered at creation would make "actually,
     * show me this one first" a new card rather than a tick.
     */
    result_recipient: z.string().trim().max(200).nullable().optional(),
    preview_first: z.boolean().nullable().optional(),
    /*
     * HER WORDS FOR THE FINISHED EMAIL (0224, 22 Sep 2026). A Managing Partner's own lines, carried
     * out with the employee's finished work as a section in her name. A MANAGING PARTNER'S ONLY:
     * `authorize()` lets an analyst move a card, and moving a card is not the same as speaking for
     * the firm in an email that leaves it. The handler checks the role explicitly below.
     */
    requester_notes: z.string().max(2000).nullable().optional(),
  })
  .strict();

async function parseJsonBody(request: Request): Promise<unknown | null> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function firmScopesOf(identity: FirmUserIdentity): string[] {
  const scopes = identity.authorityScopes.filter((s) => s.scopeKey === "firm_scope").map((s) => s.scopeValue);
  return scopes.length > 0 ? scopes : ["west-peek"];
}

/**
 * The card, IF this identity may see it — firm scope AND privacy label, in one place.
 *
 * EXPORTED SINCE 22 SEP 2026 so a new route cannot invent a fourth answer to "may you see this
 * card". The notes routes read `SELECT id FROM work_card WHERE id = ?1` with no scope or label
 * clause at all, which is a known missing guard; the request-message routes (0226) import this one
 * rather than copy that shape, and `validate:every-door-keeps-the-message` pins that they do.
 */
export async function getVisibleWorkCard(env: Env, identity: FirmUserIdentity, id: string): Promise<WorkCardRow | null> {
  const row = await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<WorkCardRow>();
  if (!row) return null;
  if (!firmScopesOf(identity).includes(row.firm_scope)) return null;
  if (!canAccessPrivacyLabel(identity, row.privacy_label)) return null;
  return row;
}

export interface CreateWorkCardInput {
  capture_id?: string;
  title: string;
  description?: string;
  domain_id?: string;
  machine_id?: number;
  owner_type?: "HUMAN" | "AI" | "UNASSIGNED";
  owner_id?: string;
  priority?: string;
  privacy_label?: string;
  model_access?: "PUBLIC_MODEL_APPROVED" | "PRIVATE_MODEL_ONLY";
  audience?: "INTERNAL" | "EXTERNAL";
  firm_scope?: string;
  next_action?: string;
  due_at?: string;
  /** Optional instruction for whoever works it — how to do it, not what it is. */
  prompt?: string;
  /**
   * "Who is this for?" — the address the finished result goes to. BLANK MEANS IT IS FOR HER: it
   * lands on Home, there is nothing to send and nothing to preview.
   */
  result_recipient?: string | null;
  /**
   * "Show me first?" — the checkbox. `undefined`/`null` is "nobody said", and the default rule in
   * `previewFirstFor` decides from the recipient. A machine-created card says nothing; a card a
   * person filled in always says something, because the box is always on the form.
   */
  preview_first?: boolean | null;
  /** Migration 0199. The meeting this card was raised from, so it returns to it. */
  meeting_id?: string | null;
  /** The chain that works it. Left unset, an ask to build a dashboard, deck or document becomes `ARTIFACT` from the words. */
  kind?: string | null;
  /**
   * WEB_PROPERTY_CHANGE'S OWN BRIEF (Wave B, 22 Sep 2026), pre-built by `handleCreateWorkCard` from
   * a dropdown-chosen `WEB_PROPERTIES` host — a `WebPropertyAsk` (`shared/intake/webPropertyChange`),
   * JSON-stringified. `runWebPropertyChangeCard` already self-heals from this on its first tick when
   * no `web_property_change` row exists yet (`readWebPropertyAsk` → `openWebPropertyChange`, see
   * `services/webPropertyChange.ts:1069-1076`) — the same path an email-born card already takes, so
   * a hand-created one needs nothing new written here beyond the column.
   */
  request_json?: string | null;
}

/** Shared creation path (HTTP handler and capture routing). Authorizes internally. */
/**
 * How many cards one employee may open before the firm treats it as a malfunction.
 *
 * NOT A PERMISSION — a health signal. Decided 22 Aug 2026; reasoning in
 * `docs/APPROVAL_AND_WORK_DESIGN.md`. An employee opening forty cards in an hour is not exercising
 * judgement the partners need to review, it is looping, and the right answer is to stop that
 * employee and tell them — not to queue forty approvals, which delivers the flood to the partners
 * instead of stopping it.
 *
 * THE NUMBERS ARE NOT DELICATE, which is the point of choosing them this way. A working employee on
 * a real queue opens something like five to fifteen cards a day; a loop produces hundreds in an
 * hour. The gap is two orders of magnitude, so the threshold does not need tuning — it needs to sit
 * in the canyon between the two. Twenty in an hour is roughly a day's honest work arriving at once,
 * which is the earliest point at which "this is not normal" is certainly true.
 */
export const CARDS_PER_HOUR_TRIP = 20;

/** Nobody works sixty things. A standing ceiling, independent of rate. */
export const OPEN_CARDS_CEILING = 60;

/** The states in which a card is still somebody's problem. */
const LIVE_STATES = "('OPEN','IN_PROGRESS','BLOCKED')";

/**
 * The card this one would duplicate, if there is one.
 *
 * A CORRECTNESS RULE, ALWAYS ON, NOT A THRESHOLD. The same employee opening the same card twice is
 * never intended: it is a retry, a re-read of the same inbox, or a job that ran twice. So this is
 * uniqueness rather than volume — at most one live card per (machine, object, owner).
 *
 * Deliberately NOT a UNIQUE index. The caller must be able to JOIN the existing card rather than
 * fail: an employee told "denied, duplicate" will reword the title and file it anyway, which turns a
 * clean duplicate into a dirty one. A constraint could only refuse.
 *
 * THE OBJECT IS THE THIRD TERM AND IT WAS MISSING. The rule above says (machine, object, owner); the
 * query matched only (machine, owner), which is a different and much larger claim — "this employee
 * may hold one live card per machine". Deal intake found it the hard way: Wyatt owns the top of the
 * funnel and every arrival runs on the early-stage deal machine, so the SECOND company emailed in
 * joined the FIRST company's card and vanished. A firm cannot lose an inbound deal to a dedupe rule.
 *
 * Which column is the object depends on where the card came from. A capture-derived card IS about
 * its capture, and its title is whatever the router wrote, so `capture_id` decides. A card opened
 * directly has only its title to name what it is about — "Deal flow: Northwind Robotics" — so the
 * title decides, compared case- and whitespace-insensitively because a retry regenerates it and a
 * stray space is not a second piece of work.
 */
async function duplicateOf(
  env: Env,
  input: CreateWorkCardInput,
  firmScope: string,
): Promise<WorkCardRow | null> {
  // Nothing to match on means nothing to duplicate. A card with no machine and no capture is a
  // one-off somebody typed, and two of those are two different thoughts.
  if (input.machine_id == null && !input.capture_id) return null;
  const row = await env.WP_OS_DB.prepare(
    `SELECT * FROM work_card
      WHERE firm_scope = ?1
        AND state IN ${LIVE_STATES}
        AND IFNULL(owner_id, '') = IFNULL(?2, '')
        AND IFNULL(machine_id, -1) = IFNULL(?3, -1)
        /*
         * THE SAME CAPTURE, OR THE SAME SUBJECT. Either makes it the same piece of work.
         *
         * Capture alone was too narrow and title alone too broad. Two emails about one company —
         * an intro on Monday, an updated deck on Thursday — arrive as two captures, so a
         * capture-only rule opened a second card for a company Wyatt was already working. The title
         * is what actually names the subject ("Deal flow: Sensori"), so it is checked as well, and
         * matching on either is what "one live card per machine, subject and owner" always meant.
         */
        AND (
          (IFNULL(?4, '') <> '' AND capture_id = ?4)
          OR lower(trim(title)) = lower(trim(?5))
        )
      ORDER BY created_at ASC LIMIT 1`,
  )
    .bind(firmScope, input.owner_id ?? null, input.machine_id ?? null, input.capture_id ?? null, input.title)
    .first<WorkCardRow>();
  return row ?? null;
}

/**
 * Whether this owner has stopped working and started looping.
 *
 * Returns the reason when tripped, so the caller can say which limit and by how much rather than
 * "too many". Only counts an OWNER — a partner opening cards by hand is not rate-limited, because a
 * human doing something forty times is a human who means it.
 *
 * COUNTED BY ID, SAID BY NAME. `ownerId` must be the RESOLVED `aie_*` id, because that is what the
 * column holds; `saidAs` is whatever the caller wrote, because "Wyatt has opened 40 work cards" is
 * a sentence a partner can act on and "aie_wyatt has opened 40" is one she has to decode. The two
 * used to be the same argument, and passing the display name made the counts always zero.
 */
async function rateTrip(
  env: Env,
  ownerId: string | null | undefined,
  firmScope: string,
  saidAs?: string | null,
): Promise<string | null> {
  if (!ownerId) return null;
  const who = saidAs?.trim() || ownerId;
  const row = await env.WP_OS_DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM work_card
         WHERE firm_scope = ?1 AND owner_id = ?2
           AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')) AS last_hour,
       (SELECT COUNT(*) FROM work_card
         WHERE firm_scope = ?1 AND owner_id = ?2 AND state IN ${LIVE_STATES}) AS open_now`,
  )
    .bind(firmScope, ownerId)
    .first<{ last_hour: number; open_now: number }>();
  if (!row) return null;
  if (row.last_hour >= CARDS_PER_HOUR_TRIP) {
    return `${who} has opened ${row.last_hour} work cards in the last hour, past the ${CARDS_PER_HOUR_TRIP} that means something is looping rather than working.`;
  }
  if (row.open_now >= OPEN_CARDS_CEILING) {
    return `${who} is holding ${row.open_now} open work cards, past the ceiling of ${OPEN_CARDS_CEILING}. Nobody works sixty things.`;
  }
  return null;
}

export async function createWorkCardInternal(
  env: Env,
  identity: FirmUserIdentity,
  input: CreateWorkCardInput,
  filing: CardFiling = {},
): Promise<WorkCardRow> {
  return (await fileWorkCard(env, identity, input, filing)).card;
}

/** The card's own bound values in the INSERT below; `unless` is numbered after them. */
const CARD_COLUMNS_BOUND = 23;

/** What is filed WITH a card in one transaction, and the open card it must join instead of doubling. */
export interface CardFiling {
  /** A SELECT of one `id`, its parameters ?1..?n: the open card that already is this piece of work. */
  unless?: { sql: string; binds: (string | null)[] };
  /** Rows written with the card, all or none. Each names the card's id, so none is written when the card is not. */
  also?: (cardId: string) => D1PreparedStatement[];
  /** Filed from outside words (an alert): those words never pick the card's kind, so nothing is built from them. */
  plain?: boolean;
}

/**
 * ONE STATEMENT DECIDES (13 Dec 2026, #701). Looking for an open card and then opening one is two trips to the
 * database, and two callers can both look before either writes. The card is inserted only where `unless` finds nothing,
 * so the database settles it: the second caller writes nothing and gets the first one's card, `joined`. The batch is
 * one transaction, so a crash leaves the card with everything in `also`, or nothing at all.
 */
export async function fileWorkCard(
  env: Env,
  identity: FirmUserIdentity,
  input: CreateWorkCardInput,
  filing: CardFiling = {},
): Promise<{ card: WorkCardRow; joined: boolean }> {
  const firmScope = input.firm_scope ?? "west-peek";
  const actor = actorFromIdentity(identity);
  const authz = await authorize(env, actor, "work_card.create", { objectType: "work_card", firmScope });
  if (authz.decision !== "ALLOW") throw new WorkCardError(403, "forbidden", authz.reason);

  /*
   * A DUPLICATE JOINS THE EXISTING CARD. It does not fail, and it does not open a second one.
   * Returning the original is what keeps the pipeline honest: the second caller gets a real card id
   * and carries on, and the firm has one place where that piece of work lives.
   */
  /*
   * AN AI OWNER IS STORED BY ID, NEVER BY NAME — resolved here so no caller can get it wrong.
   *
   * The bug this closes was live in production and silent. `DEAL_INTAKE_EMPLOYEE` is the string
   * "Wyatt", used for display, and the intake path wrote it straight into `owner_id` while other
   * paths wrote `aie_wyatt`. Two formats in one column. `runEmployeeWork` looks the owner up with
   * `ai_employee WHERE id = ?`, so every card the email intake created answered **"That employee
   * does not exist" and could never be worked** — the whole route from an email to Wyatt doing
   * something died at the last step, and nothing said so. `validate:value-shapes` found it.
   *
   * Resolved rather than rejected: a caller naming a real colleague means something obvious, and
   * refusing would only move the failure. A name that matches nobody still falls through unchanged
   * and fails loudly at the foreign key.
   */
  let ownerId = input.owner_id ?? null;
  if (input.owner_type === "AI" && ownerId && !ownerId.startsWith("aie_")) {
    const seat = await env.WP_OS_DB.prepare("SELECT id FROM ai_employee WHERE name = ?1")
      .bind(ownerId)
      .first<{ id: string }>();
    if (seat) ownerId = seat.id;
  }

  /*
   * RESOLVED BEFORE THE DUPLICATE CHECK, and the order is the bug. Doing it after meant the check
   * compared the raw "Wyatt" against a stored "aie_wyatt" and never matched, so the guard silently
   * stopped guarding for exactly the route it was written for.
   */
  const existing = await duplicateOf(env, { ...input, owner_id: ownerId ?? undefined }, firmScope);
  if (existing) {
    await appendEvent(env, {
      eventType: "work_card.duplicate_joined",
      actorType: "firm_user",
      actorId: identity.id,
      objectType: "work_card",
      objectId: existing.id,
      payload: { title: input.title, machine_id: input.machine_id ?? null, capture_id: input.capture_id ?? null },
    });
    return { card: existing, joined: true };
  }

  /*
   * A LOOPING EMPLOYEE IS STOPPED HERE AND THE PARTNERS ARE TOLD — the card is refused, but the
   * refusal is the alarm rather than the point. Escalation goes through the health spine, which
   * already reports only what persists, tells both partners once, and announces recovery.
   *
   * THE RESOLVED ID, FOR THE SAME REASON THE DUPLICATE CHECK ABOVE TAKES IT. This read `input.owner_id`
   * — the raw value a caller passed — while `rateTrip` counts `work_card WHERE owner_id = ?` and the
   * column holds `aie_wyatt`. Every machine route into this function names an employee by their
   * display string (`DEAL_INTAKE_EMPLOYEE` "Wyatt", `ROUTING_EMPLOYEE` "Porter",
   * `PORTFOLIO_UPDATE_EMPLOYEE` "Winter", `IC_FACILITATOR` "Poppy"), so both counts came back 0 and
   * the breaker could never trip — for exactly the unattended routes it exists to stop. A partner
   * opening cards by hand was never the risk; a job in a loop is.
   *
   * The event's `objectId` takes it too: it is declared `objectType: "ai_employee"`, so a display
   * name there is the same two-formats-in-one-column fault in the spine rather than in the table.
   */
  const tripped = await rateTrip(env, ownerId, firmScope, input.owner_id);
  if (tripped) {
    await appendEvent(env, {
      eventType: "work_card.rate_limited",
      actorType: "firm_user",
      actorId: identity.id,
      objectType: "ai_employee",
      objectId: ownerId ?? "unknown",
      payload: { detail: tripped },
    });
    throw new WorkCardError(429, "opening_too_fast", tripped);
  }

  const id = `wc_${crypto.randomUUID()}`;
  /*
   * A CARD THAT ASKS FOR SOMETHING BUILT IS AN ARTIFACT CARD (19 Sep 2026). "Wyatt, build me a
   * one-pager on the Sensori round" typed onto a card, from Intent, from the room or from an email,
   * is recognised from her words here — the one place every card passes — so the sweep hands it to
   * the one producer rather than the general loop. Her words still reach a reasoning model first:
   * `runArtifactCard` calls `steerFor` before any stage runs. A kind a caller set explicitly wins.
   */
  const kind = input.kind ?? (!filing.plain && artifactAskFromWords(`${input.title} ${input.prompt ?? ""}`) ? "ARTIFACT" : null);
  const unless = filing.unless;
  const insert = env.WP_OS_DB.prepare(
    `INSERT INTO work_card
       (id, capture_id, title, description, domain_id, machine_id, owner_type, owner_id,
        state, priority, privacy_label, firm_scope, next_action, due_at, created_by, prompt,
        model_access, audience, result_recipient, preview_first, preview_owner_id, meeting_id, kind,
        request_json)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'OPEN', ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17,
             ?18, ?19, ?20, ?21, ?22, ?23${unless ? ` WHERE NOT EXISTS (${unless.sql.replace(/\?(\d+)/g, (_, n) => `?${CARD_COLUMNS_BOUND + Number(n)}`)})` : ""}`,
  )
    .bind(
      id,
      input.capture_id ?? null,
      input.title,
      input.description ?? null,
      input.domain_id ?? null,
      input.machine_id ?? null,
      input.owner_type ?? "UNASSIGNED",
      // The RESOLVED id, not the raw input — see the note above.
      ownerId,
      input.priority ?? "NORMAL",
      input.privacy_label ?? DEFAULT_PRIVACY_LABEL,
      firmScope,
      input.next_action ?? null,
      input.due_at ?? null,
      identity.id,
      input.prompt ?? null,
      input.model_access ?? "PUBLIC_MODEL_APPROVED",
      input.audience ?? "INTERNAL",
      (input.result_recipient ?? "").trim().toLowerCase() || null,
      /*
       * THREE VALUES, NOT TWO, AND THE THIRD IS THE POINT. NULL is "nobody said" and leaves the
       * default rule in charge; 1 and 0 are a person answering. Collapsing null into 0 would turn
       * every machine-created card into "she said do not preview this", which is the opposite of
       * what silence means here.
       */
      input.preview_first === true ? 1 : input.preview_first === false ? 0 : null,
      /*
       * WHOSE PREVIEW THIS BECOMES. Recorded only when the box was actually ticked, and only when
       * the person who ticked it is a partner in the registry — `previewOwnerFor` does that lookup
       * at send time and falls back the same way, so this column can never widen who may answer a
       * preview. It only says which of the two partners asked to see this one.
       */
      input.preview_first === true ? (partnerByFirmUserId(identity.id)?.firmUserId ?? null) : null,
      input.meeting_id ?? null,
      kind,
      // WEB_PROPERTY_CHANGE'S OWN BRIEF, when `handleCreateWorkCard` built one from the dropdown —
      // see `CreateWorkCardInput.request_json`. Any other caller leaves it unset and this is NULL,
      // same as a plain card always has been.
      input.request_json ?? null,
      ...(unless?.binds ?? []),
    );
  const statements = [insert, queueStamp(env.WP_OS_DB, id), ...(filing.also?.(id) ?? [])];
  if (unless) statements.push(env.WP_OS_DB.prepare(unless.sql).bind(...unless.binds));
  const results = await env.WP_OS_DB.batch(statements);
  if (unless && !results[0]!.meta.changes) {
    const open = (results[results.length - 1]!.results as { id: string }[])[0]!.id;
    return { card: (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(open).first<WorkCardRow>())!, joined: true };
  }

  await appendEvent(env, {
    eventType: "work_card.created",
    actorType: "firm_user",
    actorId: identity.id,
    objectType: "work_card",
    objectId: id,
    firmScope,
    payload: { title: input.title, capture_id: input.capture_id ?? null, machine_id: input.machine_id ?? null },
  });

  return { card: (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<WorkCardRow>())!, joined: false };
}

export async function handleCreateWorkCard(ctx: RouteContext): Promise<Response> {
  const { env, identity } = ctx;
  const body = await parseJsonBody(ctx.request);
  const parsed = createWorkCardSchema.safeParse(body);
  if (!parsed.success) return json({ error: "invalid_input", issues: parsed.error.issues }, { status: 400 });
  const { property_host, from_card_id: fromCardId, partner_message: partnerMessageWords, ...parsedInput } = parsed.data;
  let messageCopy: string | null = null;
  let input = parsedInput;

  /*
   * THE PARTNER MESSAGE, IN THE EMAIL'S OWN WORDS (20 Nov 2026, "i should be able to tell u to tell wesley to message a
   * partner"). The sentence is read by the one parser the os@ door uses, so it means exactly what it means in an email;
   * the employee must be on the payroll. The card is the PARTNER_MESSAGE the email door makes, and its runner composes
   * and sends to that partner only, as before.
   */
  if (partnerMessageWords !== undefined) {
    const ask = parsePartnerMessageAsk("", partnerMessageWords);
    if (!ask) return json({ error: "invalid_input", detail: 'Write it as "<Employee>, tell <Scooter, Sequoia or both>: <what to say>".' }, { status: 400 });
    messageCopy = ask.copy?.email ?? null;
    const seat = await env.WP_OS_DB.prepare("SELECT id, name, status FROM ai_employee WHERE lower(name) = lower(?1)").bind(ask.employeeName).first<{ id: string; name: string; status: string }>();
    if (!seat || seat.status !== "ACTIVE") return json({ error: "invalid_input", detail: `${ask.employeeName} is not an employee working here right now.` }, { status: 400 });
    input = {
      ...input,
      kind: "PARTNER_MESSAGE",
      title: partnerMessageTitle(toldNames(ask), ask.instruction),
      owner_type: "AI",
      owner_id: seat.id,
      result_recipient: ask.partner.email,
      prompt: ask.instruction,
      next_action: `Tell ${toldNames(ask)}: ${ask.instruction}`.slice(0, 300),
    };
  }

  /*
   * A KIND SOMEBODY CHOSE MUST BE ONE SHE CAN OPEN BY HAND. `startableByHand` reads
   * `src/shared/work/cardKinds.ts` — the one registry — so a recurring, job-opened kind
   * (`ROOM_PACKET`, the four `PRODUCTIONS_*`, `DECK_REWORK`) can never be typed here: `duplicateOf()`
   * would silently join a hand-made one to the job's own live card and the person who wrote it would
   * watch nothing happen. See the registry's own comment for why that is not a rough door — it is no
   * door.
   */
  if (input.kind !== undefined && !startableByHand(input.kind)) {
    return json(
      { error: "invalid_input", detail: `"${input.kind}" cannot be started by hand — see the kind list on the create door for what can.` },
      { status: 400 },
    );
  }

  /*
   * WEB_PROPERTY_CHANGE'S OWN BRIEF, BUILT FROM THE DROPDOWN — never from typed text. `property_host`
   * must name one of `WEB_PROPERTIES` exactly; anything else is refused rather than guessed at,
   * which is the anti-footgun rule the plan calls out by name. The `ask` — what actually changes —
   * comes from whatever she wrote in the instruction box, falling back to the next action or the
   * title so a card is never opened with nothing for Porter to read.
   */
  let requestJson: string | undefined;
  if (input.kind === WEB_PROPERTY_CHANGE_KIND) {
    const registry = await loadRegistry(ctx.env);
    const property = registry.find((p) => p.host === property_host);
    if (!property) {
      return json(
        { error: "invalid_input", detail: `Pick the site from the list — ${hostsSentence(registry)}. Never typed.` },
        { status: 400 },
      );
    }
    const ask: WebPropertyAsk = {
      drive_folder_id: null,
      drive_folder_url: null,
      drive_file_url: null,
      property_host: property.host,
      target_repo: property.repo,
      site: property.site,
      ask: (input.prompt?.trim() || input.next_action?.trim() || input.title).slice(0, 6000),
      pre_approval: null,
      force: null,
      addressee: null,
      property_unresolved: false,
    };
    requestJson = JSON.stringify(ask);
  }

  try {
    let derived: CreateWorkCardInput = { ...input, ...(requestJson !== undefined ? { request_json: requestJson } : {}) };
    if (input.capture_id) {
      const capture = await getVisibleCapture(env, identity!, input.capture_id);
      if (!capture) return json({ error: "not_found", detail: "capture not found or not visible" }, { status: 404 });
      // The work card inherits the capture's sensitivity and firm scope.
      derived = {
        ...derived,
        privacy_label: input.privacy_label ?? capture.privacy_label,
        firm_scope: capture.firm_scope,
      };
    }
    const card = await createWorkCardInternal(env, identity!, derived);
    // "tell both": the other partner is copied on the one email (`recordMessageCopy`, the cc writer).
    if (messageCopy) await (await import("./ccPartners")).recordMessageCopy(env, card.id, messageCopy);
    /*
     * A JOB THE MAC OPENS IS ASKED FOR BY THE PARTNER IT ACTS FOR (20 Nov 2026). The claimer opens work on the
     * developer's word (her tail), and a card with no requester had nobody its employee's reply, questions or finished
     * email could reach: `replyToRequester` sends only to `requested_by_email`. So it is the one active developer, the
     * same partner `soleDeveloper` records the Mac's other doors under; none (or two) leaves it unset, as before.
     */
    if (identity!.email.toLowerCase() === SUBSCRIPTION_CLAIMER_EMAIL && !card.requested_by_email) {
      const actsFor = await (await import("./developerDirection")).macActsFor(env);
      if (actsFor) {
        await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = ?2 WHERE id = ?1").bind(card.id, actsFor.email).run();
        card.requested_by_email = actsFor.email;
      }
    }
    /*
     * FILED ON ANOTHER JOB'S THREAD. `from_card_id` names the job this one is about (a visible card only); a partner
     * message opened with it goes out on that job's thread (`services/partnerMessage.ts`, `on_thread_of`).
     */
    if (fromCardId) {
      const from = await getVisibleWorkCard(env, identity!, fromCardId);
      if (!from) return json({ error: "not_found", detail: "from_card_id is not a card you can see" }, { status: 404 });
      await env.WP_OS_DB.prepare("UPDATE work_card SET assigned_from_card_id = ?2, request_json = COALESCE(request_json, ?3) WHERE id = ?1")
        .bind(card.id, from.id, JSON.stringify({ on_thread_of: from.id }))
        .run();
    }
    return json(card, { status: 201 });
  } catch (err) {
    if (err instanceof WorkCardError) return json({ error: err.code, detail: err.message }, { status: err.status });
    throw err;
  }
}

export async function handleListWorkCards(ctx: RouteContext): Promise<Response> {
  const url = new URL(ctx.request.url);
  const state = url.searchParams.get("state");
  const ownerId = url.searchParams.get("owner_id");
  const visibility = privacyVisibilityClause(ctx.identity!);
  const scopes = firmScopesOf(ctx.identity!);
  const scopeClause = `firm_scope IN (${scopes.map((s) => `'${s.replaceAll("'", "''")}'`).join(", ")})`;

  const conditions = [scopeClause, visibility];
  const binds: string[] = [];
  if (state) {
    binds.push(state);
    conditions.push(`state = ?${binds.length}`);
  }
  if (ownerId) {
    binds.push(ownerId);
    conditions.push(`owner_id = ?${binds.length}`);
  }
  const rows = await ctx.env.WP_OS_DB.prepare(
    `SELECT * FROM work_card WHERE ${conditions.join(" AND ")} ORDER BY created_at DESC, id`,
  )
    .bind(...binds)
    .all<WorkCardRow>();
  return json({ work_cards: rows.results ?? [] });
}

/**
 * GET /api/work-cards/:id — the one card, enriched the same way `handleWorkByOwner`'s board is.
 *
 * WAVE A (22 Sep 2026). This route pre-dates the card detail page and returned the bare row
 * (`SELECT *`) — every base column, `held_reason` and `requested_by_email` included, but no
 * resolved owner name, no held-by name, no structured block and no run/look history. The board's
 * per-card enrichment is repeated here in miniature rather than imported, because the board's query
 * is a single JOIN over every live card and this one is a single JOIN over one row by id; sharing a
 * function would mean either running the board's query for one card (wasteful) or splitting it in a
 * way that has to stay in lockstep by hand — the same "two components, one list" trap this repo
 * keeps a rule against.
 */
export async function handleGetWorkCard(ctx: RouteContext): Promise<Response> {
  const card = await getVisibleWorkCard(ctx.env, ctx.identity!, ctx.params.id!);
  if (!card) return json({ error: "not_found" }, { status: 404 });

  const owner = await ctx.env.WP_OS_DB.prepare(
    `SELECT COALESCE(e.name, u.full_name) AS owner_name, e.role AS owner_role
       FROM work_card wc
       LEFT JOIN ai_employee e ON e.id = wc.owner_id AND wc.owner_type = 'AI'
       LEFT JOIN firm_user u  ON u.id = wc.owner_id AND wc.owner_type = 'HUMAN'
      WHERE wc.id = ?1`,
  )
    .bind(card.id)
    .first<{ owner_name: string | null; owner_role: string | null }>();

  const heldBy = card.held_by
    ? await ctx.env.WP_OS_DB.prepare("SELECT full_name FROM firm_user WHERE id = ?1").bind(card.held_by).first<{ full_name: string }>()
    : null;

  const looks = (
    await ctx.env.WP_OS_DB.prepare(
      `SELECT id, work_card_id, objective, start_url, status, result_text, refusal_reason, created_at
         FROM browser_task WHERE work_card_id = ?1 ORDER BY created_at DESC`,
    )
      .bind(card.id)
      .all<Record<string, unknown>>()
  ).results ?? [];

  const lastRun = await ctx.env.WP_OS_DB.prepare(
    `SELECT p.provider_key, r.model, r.status, r.actual_usage_json, r.created_at
       FROM ai_run_attribution a
       JOIN ai_run r ON r.id = a.ai_run_id
       LEFT JOIN provider_registry p ON p.id = r.provider_id
      WHERE a.work_card_id = ?1
      ORDER BY r.created_at DESC LIMIT 1`,
  )
    .bind(card.id)
    .first<{ provider_key: string | null; model: string | null; status: string; actual_usage_json: string | null; created_at: string }>();
  let lastRunCost: number | null = null;
  try {
    lastRunCost = lastRun?.actual_usage_json ? ((JSON.parse(lastRun.actual_usage_json) as { cost_usd?: number }).cost_usd ?? null) : null;
  } catch {
    lastRunCost = null;
  }

  // THE SAME FACTS THE BOARD SERVES (23 Sep 2026, the work-card redesign): the run her Mac holds,
  // the website job's own row, and the card it was handed from — so the card's page and the desk's
  // expanded card read one status and one title, never two.
  const runByCard = await liveRunsByCard(ctx.env, card.id);
  const site = await ctx.env.WP_OS_DB.prepare(
    `SELECT wpc.property_host AS site_host, wpc.target_repo AS site_repo, wpc.phase AS site_phase,
            wpc.preview_url AS site_preview_url, wpc.land_approved_at AS site_land_approved_at,
            wpc.merge_sha AS site_merge_sha, wpc.publish_ready AS site_publish_ready,
            wpc.preview_only AS site_preview_only,
            wpc.check_state AS site_check_state, wpc.forced_by AS site_forced_by,
            wpc.plan_filed_at AS site_plan_filed_at, wpc.plan_approved_at AS site_plan_approved_at,
            wpc.run_history_json AS site_run_history,
            substr(COALESCE(wpc.request_text, wpc.ask), 1, 600) AS site_ask
       FROM web_property_change wpc WHERE wpc.work_card_id = ?1`,
  )
    .bind(card.id)
    .first<Record<string, unknown>>();
  const fromCard = (card as { assigned_from_card_id?: string | null }).assigned_from_card_id ?? null;
  const parent = fromCard
    ? await ctx.env.WP_OS_DB.prepare("SELECT title FROM work_card WHERE id = ?1").bind(fromCard).first<{ title: string }>()
    : null;
  const siteFacts = { site_host: null, site_repo: null, site_phase: null, site_preview_url: null, site_land_approved_at: null, site_merge_sha: null, site_publish_ready: null, site_preview_only: null, site_check_state: null, site_forced_by: null, site_plan_filed_at: null, site_plan_approved_at: null, site_run_history: null, site_ask: null, ...(site ?? {}) };

  return json({
    ...card,
    ...siteFacts,
    parent_title: parent?.title ?? null,
    current_run: runByCard.get(card.id) ?? null,
    plain_title: plainTitleOf({ ...card, ...siteFacts, parent_title: parent?.title ?? null }),
    site_run_history: undefined,
    site_tries: triesOf(siteFacts as Record<string, unknown>, runByCard.get(card.id) ?? null),
    // 0241: the same primary / secondary the board serves.
    ...ownershipView(card as { requested_by_email: string | null; secondary_partner_email?: string | null }),
    // HELD (0227): the client reads `state`, not `held_at`, everywhere it renders a badge, a
    // masthead or a band — the same union `CARD_STATES` already has a HELD entry for. The database
    // never stores the word (see migration 0227); this is the one place a single card is handed to
    // the client, so it is the one place that has to say so. A held card's `block` is suppressed
    // too — its underlying `state` can still be BLOCKED (holding does not clear it), and showing
    // both a HELD banner and a live block callout together would read as two different cards.
    state: displayState(card),
    owner_name: owner?.owner_name ?? null,
    owner_role: owner?.owner_role ?? null,
    held_by_name: heldBy?.full_name ?? null,
    block: card.held_at ? null : blockOf(card as never),
    looks,
    last_run: lastRun ? { provider_key: lastRun.provider_key, model: lastRun.model, status: lastRun.status, cost_usd: lastRunCost, at: lastRun.created_at } : null,
  });
}

export async function handleUpdateWorkCard(ctx: RouteContext): Promise<Response> {
  const { env, identity } = ctx;
  const card = await getVisibleWorkCard(env, identity!, ctx.params.id!);
  if (!card) return json({ error: "not_found" }, { status: 404 });

  const body = await parseJsonBody(ctx.request);
  const parsed = updateWorkCardSchema.safeParse(body);
  if (!parsed.success) return json({ error: "invalid_input", issues: parsed.error.issues }, { status: 400 });
  const input = parsed.data;

  const actor = actorFromIdentity(identity!);
  const authz = await authorize(env, actor, "work_card.update", { objectType: "work_card", objectId: card.id, firmScope: card.firm_scope });
  if (authz.decision !== "ALLOW") return json({ error: "forbidden", reason: authz.reason }, { status: 403 });

  /*
   * A NOTE THAT GOES OUT IN THE FIRM'S NAME IS A MANAGING PARTNER'S (0224). Everything else on this
   * handler is housekeeping — a title, an owner, a due date — and `work_card.update` is the right
   * gate for it. `requester_notes` is not housekeeping: it is text that leaves the firm, under a
   * partner's first name, on an employee's finished work. So it takes the second gate.
   */
  if (input.requester_notes !== undefined && (actor.type !== "HUMAN" || !actor.roles.includes("MANAGING_PARTNER"))) {
    return json(
      { error: "forbidden", detail: "Words that go out with the finished work are a Managing Partner's to write." },
      { status: 403 },
    );
  }

  /*
   * A PERSON DOES NOT BLOCK A CARD FROM HERE (0173). A block has to say what stopped the work,
   * what would clear it and who can clear it — the columns are NOT NULL at the row for that
   * reason — and this handler carries none of them, so the write would be refused by the trigger
   * with a message nobody could act on. Nothing in the UI offers it; what a person does with work
   * they have decided against is Drop, which is its own state and its own record.
   */
  if (input.state === "BLOCKED" && card.state !== "BLOCKED") {
    return json(
      { error: "cannot_block_by_hand", detail: "Only an employee blocks work, and only with a reason and a way to clear it. If you have decided against this, drop it." },
      { status: 409 },
    );
  }

  /*
   * NOR DOES A PERSON RELEASE A HELD CARD FROM HERE (0227). HELD is not a `state` value — it is
   * `held_at IS NOT NULL` layered on top (see migration 0227) — so `state: "OPEN"` on a held card
   * would pass `canTransition` from whatever the card's real underlying state is and silently walk
   * it back to OPEN while leaving `held_reason`/`held_by`/`held_at` stale, attributed to a card that
   * no longer reads as held anywhere else. `releaseHeldCard` clears all three in the same write;
   * this generic handler has no field for them, so `POST /api/work-cards/:id/release` is the one
   * door, the same shape as unblocking.
   */
  if (card.held_at && input.state !== undefined) {
    return json(
      { error: "cannot_release_by_hand", detail: "Releasing a held card clears the reason it was held for — use \"Release\" on the card." },
      { status: 409 },
    );
  }

  if (input.state !== undefined && input.state !== card.state) {
    if (!canTransition(card.state as WorkCardState, input.state)) {
      return json(
        { error: "illegal_transition", detail: `work card cannot transition ${card.state} → ${input.state}` },
        { status: 409 },
      );
    }
  }

  // "STOP THIS WORK" ON A SITE JOB ON ITS WAY LIVE IS A PARTNER'S STOP (13 Dec 2026): `landing` means the Mac has it, the
  // state is not written here, and the settlement ends the card cancelled or live.
  const pressed = input.state === "CANCELLED" && card.state !== "CANCELLED"
    ? await (await import("./webPropertyChange")).pressStop(env, card.id, identity!.id, { to: "CANCEL" }, "Stop this work")
    : null;
  if (pressed?.landing) {
    delete input.state;
    if (Object.keys(input).length === 0) {
      const now = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(card.id).first<WorkCardRow>())!;
      return json({ ...now, state: displayState(now), said: pressed.said });
    }
  }

  const sets: string[] = [];
  const binds: unknown[] = [];
  for (const field of ["title", "description", "owner_type", "owner_id", "priority", "next_action", "due_at", "state", "result_recipient", "preview_first", "requester_notes"] as const) {
    if (input[field] !== undefined) {
      binds.push(input[field]);
      sets.push(`${field} = ?${binds.length + 1}`);
    }
  }
  // WHO WROTE THEM AND WHEN, so the section can carry their own first name and the card can say
  // when it was last said. Cleared together with the notes, never left pointing at nothing.
  if (input.requester_notes !== undefined) {
    const has = typeof input.requester_notes === "string" && input.requester_notes.trim() !== "";
    binds.push(has ? identity!.id : null);
    sets.push(`requester_notes_by = ?${binds.length + 1}`);
    sets.push(`requester_notes_at = ${has ? "strftime('%Y-%m-%dT%H:%M:%fZ','now')" : "NULL"}`);
  }
  if (sets.length === 0) return json({ error: "invalid_input", detail: "no updatable fields provided" }, { status: 400 });

  /*
   * PUTTING A CARD BACK GIVES IT ITS ATTEMPTS BACK (18 Sep 2026).
   *
   * `claimNextCard` takes OPEN and IN_PROGRESS cards under `MAX_WORK_ATTEMPTS`, so a card walked
   * back to OPEN with its count still at the cap is UNCLAIMABLE — and, because it is not BLOCKED,
   * it carries no reason, no doors and no nag. It reads as ordinary open work forever. That is
   * exactly what happened to "Draft event kit: October workshop with Kirx Diaz", which sat OPEN at
   * three attempts for fourteen hours while it was the thing the owner most wanted that day.
   *
   * THIS HANDLER WAS THE ONE PATH THAT DID NOT DO THIS. Every other door that puts a card back —
   * `answerBlock` and `reopen` in services/blocks.ts, the preview lane's "send it back", migration
   * 0173's own backfill — already writes `work_attempts = 0, work_steps = 0, lease_until = NULL`.
   * `ALLOWED_TRANSITIONS` permits BLOCKED → OPEN and IN_PROGRESS → OPEN from here, and neither
   * reset the allowance.
   *
   * WHY A FRESH ALLOWANCE IS THE RIGHT ANSWER rather than a refusal. A person moving a card back
   * into the queue is SAYING try this again; handing it back still exhausted would honour the
   * button and not the intent. The lease goes too — a card put back is not leased to a run that is
   * no longer happening.
   *
   * It is refused at the row as well, by migration 0194: a service that forgets this in future
   * cannot write the state at all.
   */
  const putBack = input.state !== undefined && input.state !== card.state && (input.state === "OPEN" || input.state === "IN_PROGRESS");
  const allowanceReset = putBack ? ", work_attempts = 0, work_steps = 0, lease_until = NULL" : "";

  await env.WP_OS_DB.prepare(
    `UPDATE work_card SET ${sets.join(", ")}${allowanceReset}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1`,
  )
    .bind(card.id, ...binds)
    .run();

  const stateChanged = input.state !== undefined && input.state !== card.state;
  await appendEvent(env, {
    eventType: stateChanged ? "work_card.state_changed" : "work_card.updated",
    actorType: "firm_user",
    actorId: identity!.id,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: stateChanged
      ? { from_state: card.state, to_state: input.state, allowance_reset: putBack }
      : { fields: Object.keys(input) },
  });

  await pressed?.tell();
  const updated = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(card.id).first<WorkCardRow>())!;
  // HELD (0227): a non-state edit (reassign, priority, …) is legal on a held card and this is the
  // one other route that hands a single card straight back — without this it would show "OPEN"
  // instead of "HELD" the moment anything else about a held card changed.
  return json({ ...updated, state: displayState(updated), ...(pressed ? { said: pressed.said } : {}) });
}

// ── HELD (0227, Wave D) ───────────────────────────────────────────────────────────────────────

const holdWorkCardSchema = z.object({
  reason: z.string().trim().min(2).max(2000),
});

/**
 * Pull a card off the board with a reason, releasing any live claim on it in the same write.
 *
 * THE SINGLE MOST IMPORTANT CORRECTNESS RULE IN THIS WAVE. If the card is picked up right now —
 * `lease_until` in the future, mid-`work_attempts` — this write clears the lease unconditionally,
 * in the same UPDATE that sets `held_at`. Without that, the Mac keeps executing a card that now
 * reads "held," which is the exact contradiction the feature exists to prevent. The row trigger in
 * 0227 backs this up: a write that sets `held_at` while `lease_until` is still non-NULL is refused
 * at the database regardless of what this function does.
 *
 * `state` ITSELF IS NEVER TOUCHED HERE — see migration 0227. A hold is legal while the card is OPEN,
 * IN_PROGRESS or BLOCKED, because "pull it and save it for later" is meaningful for all three, and
 * whichever it was stays the stored value; only `held_at`/`held_reason`/`held_by` change. It is
 * illegal on DONE or CANCELLED (nothing to pull) and on a card already held.
 */
export async function holdCard(
  env: Env,
  identity: FirmUserIdentity,
  cardId: string,
  reason: string,
): Promise<(WorkCardRow & { said?: string }) | WorkCardError> {
  const card = await getVisibleWorkCard(env, identity, cardId);
  if (!card) return new WorkCardError(404, "not_found");

  const actor = actorFromIdentity(identity);
  const authz = await authorize(env, actor, "work_card.hold", { objectType: "work_card", objectId: card.id, firmScope: card.firm_scope });
  if (authz.decision !== "ALLOW") return new WorkCardError(403, "forbidden", authz.reason);

  if (card.held_at) {
    return new WorkCardError(409, "already_held", "This card is already held.");
  }
  if (!(["OPEN", "IN_PROGRESS", "BLOCKED"] as const).includes(card.state as never)) {
    return new WorkCardError(409, "illegal_transition", `${card.state} work cannot be held — nothing to pull`);
  }
  const trimmed = reason.trim();
  if (trimmed.length < 2) {
    return new WorkCardError(400, "invalid_input", "Say why you are holding it — the owner relays this to anyone who asks.");
  }
  // A site job on its way live: the hold is a partner's stop, and a landing the Mac has is held only once it has answered.
  const pressed = await (await import("./webPropertyChange")).pressStop(env, card.id, identity.id, { to: "HOLD", reason: trimmed }, trimmed);
  if (!pressed?.landing) await writeHold(env, card, identity.id, trimmed);
  await pressed?.tell();
  const held = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(card.id).first<WorkCardRow>())!;
  return pressed ? { ...held, said: pressed.said } : held;
}

/** The one write that holds a card: at the button, or when a landing it was pressed on has stopped in time. */
export async function writeHold(env: Env, card: { id: string; state: string; firm_scope: string }, by: string, reason: string): Promise<void> {
  await env.WP_OS_DB.prepare(
    `UPDATE work_card
        SET held_reason = ?2, held_by = ?3, held_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            -- THE RULE: a live claim cannot survive a hold. Unconditional, not "only if leased" —
            -- an already-NULL lease is a no-op write, and a live one is the whole point of the rule.
            lease_until = NULL,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?1`,
  )
    .bind(card.id, reason.slice(0, 2000), by)
    .run();

  await appendEvent(env, {
    eventType: "work_card.held",
    actorType: "firm_user",
    actorId: by,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { underlying_state: card.state, reason: reason.slice(0, 400) },
  });
}

/**
 * Release puts a held card back to OPEN with its attempts reset — it re-queues fresh, it does not
 * resume mid-step. The reason, who held it and when are all cleared in the same write: a released
 * card carries no stale claim to still be held.
 */
export async function releaseHeldCard(env: Env, identity: FirmUserIdentity, cardId: string): Promise<WorkCardRow | WorkCardError> {
  const card = await getVisibleWorkCard(env, identity, cardId);
  if (!card) return new WorkCardError(404, "not_found");

  const actor = actorFromIdentity(identity);
  const authz = await authorize(env, actor, "work_card.release", { objectType: "work_card", objectId: card.id, firmScope: card.firm_scope });
  if (authz.decision !== "ALLOW") return new WorkCardError(403, "forbidden", authz.reason);

  if (!card.held_at) {
    return new WorkCardError(409, "not_held", "This card is not held, so there is nothing to release.");
  }

  await env.WP_OS_DB.prepare(
    `UPDATE work_card
        SET state = 'OPEN',
            held_reason = NULL, held_by = NULL, held_at = NULL,
            -- RE-QUEUES FRESH, NEVER MID-STEP (her rule). The same reset every other door that puts
            -- a card back already performs — see the comment above handleUpdateWorkCard's own.
            work_attempts = 0, work_steps = 0, lease_until = NULL,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?1`,
  )
    .bind(card.id)
    .run();

  await appendEvent(env, {
    eventType: "work_card.released",
    actorType: "firm_user",
    actorId: identity.id,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { held_reason: card.held_reason?.slice(0, 400) ?? null },
  });

  return (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(card.id).first<WorkCardRow>())!;
}

/** POST /api/work-cards/:id/hold — always a required reason, never a bare toggle. */
export async function handleHoldWorkCard(ctx: RouteContext): Promise<Response> {
  const body = await parseJsonBody(ctx.request);
  const parsed = holdWorkCardSchema.safeParse(body);
  if (!parsed.success) {
    return json({ error: "invalid_input", detail: "Say why you are holding it — the owner relays this to anyone who asks." }, { status: 400 });
  }
  const out = await holdCard(ctx.env, ctx.identity!, ctx.params.id!, parsed.data.reason);
  if (out instanceof WorkCardError) return json({ error: out.code, detail: out.message }, { status: out.status });
  return json({ ...out, state: displayState(out) });
}

/** POST /api/work-cards/:id/release — back to OPEN, attempts reset, re-queues fresh. */
export async function handleReleaseWorkCard(ctx: RouteContext): Promise<Response> {
  const out = await releaseHeldCard(ctx.env, ctx.identity!, ctx.params.id!);
  if (out instanceof WorkCardError) return json({ error: out.code, detail: out.message }, { status: out.status });
  return json({ ...out, state: displayState(out) });
}

/**
 * Who is carrying what — the firm's work, grouped by the person or employee doing it.
 *
 * WHY GROUPED BY OWNER. A flat list answers "what is open"; the question actually being asked is
 * "what is my team doing", and that is a question about people. Grouping also exposes the two
 * failures a flat list hides: an owner carrying nothing, and work carrying no owner at all.
 *
 * IT INCLUDES LIVE ACTIVITY, not just cards. An employee running a sweep right now is doing work
 * that no card describes, and a page claiming to show what the team is doing while missing that is
 * lying by omission. Runs and cards are kept SEPARATE in the response rather than merged into one
 * list, because they are different things: a card is work somebody owns over time, a run is a
 * single act that already happened. Turning every run into a card would make cards a log, and a log
 * is the one thing this surface must not become.
 *
 * UNASSIGNED WORK IS ITS OWN GROUP and deliberately first. A card nobody owns is the most likely
 * thing in this system to be quietly dropped.
 */
/**
 * THE RUN HER MAC HOLDS, PER CARD (23 Sep 2026, the work-card redesign). A QUEUED or CLAIMED
 * `subscription_seat_run` is the only evidence that something is actually working a card on the
 * Mac; `liveStatus` says "Working now" from a CLAIMED run that has pinged recently and from nothing
 * weaker. The newest live run per card wins (the 0219 index allows one live LOCAL_JOB per card).
 */
export interface LiveRunRow {
  work_card_id: string;
  status: string;
  run_kind: string | null;
  claimed_by: string | null;
  claimed_at: string | null;
  progressed_at: string | null;
  progress_note: string | null;
  created_at: string;
  /** Why a queued row is queued, when the reaper put it back (the Mac slept, 28 Sep 2026). */
  resolution: string | null;
}

export async function liveRunsByCard(env: Env, cardId?: string): Promise<Map<string, Omit<LiveRunRow, "work_card_id">>> {
  const rows = (
    await env.WP_OS_DB.prepare(
      `SELECT work_card_id, status, run_kind, claimed_by, claimed_at, progressed_at, progress_note, created_at, resolution
         FROM subscription_seat_run
        WHERE work_card_id IS NOT NULL AND status IN ('QUEUED', 'CLAIMED')
          ${cardId ? "AND work_card_id = ?1" : ""}
        ORDER BY created_at ASC`,
    )
      .bind(...(cardId ? [cardId] : []))
      .all<LiveRunRow>()
  ).results ?? [];
  const out = new Map<string, Omit<LiveRunRow, "work_card_id">>();
  for (const { work_card_id, ...run } of rows) out.set(work_card_id, run);
  return out;
}

/** A website job's tries per phase, from its run history plus the run the Mac holds now. Null off site cards. */
function triesOf(c: Record<string, unknown>, run: { status: string } | null): Array<{ phase: string; tries: number }> | null {
  if (c.site_phase == null) return null;
  return siteTries((c.site_run_history as string | null) ?? null, { phase: c.site_phase as string, status: run?.status ?? null });
}

/** The plain title of a board row, from the columns the board query selects. */
function plainTitleOf(c: Record<string, unknown>): string {
  let ask: { property_host?: string | null; ask?: string | null } = {};
  try {
    ask = c.request_json ? (JSON.parse(String(c.request_json)) as typeof ask) : {};
  } catch {
    ask = {};
  }
  return plainTitle({
    title: String(c.title ?? ""),
    kind: (c.kind as string | null) ?? null,
    host: (c.site_host as string | null) ?? ask.property_host ?? null,
    subject: (c.parent_title as string | null) ?? null,
    ask: (c.site_ask as string | null) ?? ask.ask ?? null,
  });
}

export async function handleWorkByOwner(ctx: RouteContext): Promise<Response> {
  const visibility = privacyVisibilityClause(ctx.identity!, "wc.privacy_label");

  const cards = await ctx.env.WP_OS_DB.prepare(
    `SELECT wc.id, wc.title, wc.description, wc.state, wc.priority, wc.owner_type, wc.owner_id,
            wc.next_action, wc.due_at, wc.capture_id, wc.created_at, wc.allows_browser,
            -- WAVE C (22 Sep 2026): who OPENED the row, resolved to a name when it was an AI
            -- employee's own seat rather than a hand-off (a hand-off already carries
            -- assigned_from_card_id, which originOf reads first). Feeds the desk's origin
            -- badge, "from an AI employee", without a second query per row.
            creator.name AS created_by_ai_name,
            -- THE TWO LABELS, SERVED SO THEY ARE VISIBLE ON THE CARD. A label you set once and
            -- never see again cannot be corrected, and a wrong one is exactly what sends a room
            -- packet to the dearest model on the account.
            wc.model_access, wc.audience,
            -- WAVE A (22 Sep 2026): the columns the card detail page needs that this route never
            -- selected — who asked and how, her two fields, and the hand-off trail. Without these
            -- an email-born card is invisible AS an email-born card, and the fix to the create form
            -- that finally writes result_recipient/preview_first would still read as broken.
            wc.requested_by_email, wc.request_json, wc.preview_first, wc.result_recipient,
            wc.assigned_from_card_id,
            -- originOf (shared/work/origin.ts) reads these two alongside the four above to answer
            -- "where did this card come from" — it had no consumer until this page.
            wc.created_by, wc.meeting_id,
            COALESCE(wc.work_attempts, 0) AS work_attempts,
            -- 0173: a block carries its own sentences and its own doors, so the page never has to
            -- guess what a partner can do about it.
            wc.block_reason, wc.block_trying, wc.block_stopped, wc.block_needed, wc.block_who,
            wc.block_actions_json, wc.blocked_at, wc.block_answered_at,
            -- 0185: which lane refused, and its verbatim words. The doors act on the first; the
            -- second is what "show me what it actually said" opens.
            wc.block_lane, wc.block_lane_name, wc.block_raw,
            -- A CARD THAT IS STILL RETRYING. Written on every failed attempt, so the page can tell
            -- a card that is stumbling from a card that is merely queued — which it could not do on
            -- 17 Sep, when three failures in fourteen minutes all read "Open · queued".
            wc.work_last_failure, wc.work_last_failure_at,
            -- WHICH CHAIN WORKS IT. Served so the page can show an ARTIFACT card's build row
            -- (19 Sep 2026); the board read every column but this one and the row never rendered.
            wc.kind,
            -- 0238 (23 Sep 2026): a site change's own preview gate, beside — never instead of —
            -- preview_first. The desk draws it as a read-only badge (client sitePreviewBadge.ts);
            -- NULL for every card that is not a web property change.
            wpc.preview_only AS site_preview_only,
            -- 0227, Wave D: silent by design, but not invisible. "Held by Sequoia — '…' — since
            -- Tuesday" reads from these three, wherever the card is referenced.
            wc.held_reason, wc.held_by, wc.held_at, held_user.full_name AS held_by_name,
            -- THE WORK-CARD REDESIGN (23 Sep 2026): what liveStatus (shared/work/liveStatus.ts)
            -- reads to say "Working now" only while something actually holds the card — the
            -- sweep's lease — plus the step counter for the Technical line.
            wc.lease_until, wc.waiting_until, wc.waiting_for, COALESCE(wc.work_steps, 0) AS work_steps,
            -- 0239: the partners cc'd on the finished email, for the expanded card's
            -- "Finished email goes to" row (the single-card route serves it through SELECT *).
            wc.cc_emails,
            -- 0241: the card's secondary partner, for "Owner: <primary> · Secondary: <secondary>"
            -- (served resolved, as primary_partner / secondary_partner, below).
            wc.secondary_partner_email,
            -- A WEBSITE JOB'S OWN FACTS, for the plain title and the Plan → Build → Preview → Live
            -- track on the collapsed row (shared/work/siteChange.ts). NULL on every other card.
            wpc.property_host AS site_host, wpc.target_repo AS site_repo, wpc.phase AS site_phase,
            wpc.preview_url AS site_preview_url, wpc.land_approved_at AS site_land_approved_at,
            wpc.merge_sha AS site_merge_sha, wpc.publish_ready AS site_publish_ready,
            -- Where it waits on her (liveStatus.siteWait): a green preview not yet approved, or a
            -- filed plan not yet approved — read from the row, never from the block's text.
            wpc.check_state AS site_check_state, wpc.forced_by AS site_forced_by,
            wpc.plan_filed_at AS site_plan_filed_at, wpc.plan_approved_at AS site_plan_approved_at,
            -- The Mac runs so far, per phase (siteTries) — a website job's real try count.
            wpc.run_history_json AS site_run_history,
            -- (site_preview_only is served above, 0238.)
            substr(COALESCE(wpc.request_text, wpc.ask), 1, 600) AS site_ask,
            -- The card it was handed from — for an email-born job, "From <partner>: <her subject>",
            -- which is the name she gave the work.
            parent.title AS parent_title,
            COALESCE(e.name, u.full_name) AS owner_name,
            e.role AS owner_role
       FROM work_card wc
       LEFT JOIN ai_employee e ON e.id = wc.owner_id AND wc.owner_type = 'AI'
       LEFT JOIN firm_user u  ON u.id = wc.owner_id AND wc.owner_type = 'HUMAN'
       LEFT JOIN firm_user held_user ON held_user.id = wc.held_by
       LEFT JOIN ai_employee creator ON creator.id = wc.created_by
       LEFT JOIN web_property_change wpc ON wpc.work_card_id = wc.id
       LEFT JOIN work_card parent ON parent.id = wc.assigned_from_card_id
      WHERE ${visibility}
        -- LIVE WORK ONLY, AND THAT IS THE FIX RATHER THAN A TRIM.
        --
        -- This query used to return every card the firm had ever made under a LIMIT of 500, and the
        -- page then rendered the first fifty of them. Measured on 18 Sep 2026 against a
        -- day-200 database: 531 finished cards, 50 reachable, 481 gone with nothing on screen
        -- saying so. Worse, the cap is ordered by age — so on the day the firm passes 500 finished
        -- cards, an OPEN card nobody has picked up since March falls off the BOARD, which is the
        -- one row this page exists to keep visible.
        --
        -- Finished work is now served by /api/work-cards/record, which searches, groups and pages
        -- it properly. What is left here is bounded by the firm's actual capacity to have work in
        -- flight, so it needs no cap and can no longer push a waiting card out of its own list.
        --
        -- A HELD CARD IS STILL IN THIS LIST (0227, Wave D), FOR FREE. Holding does not change
        -- state at all — see migration 0227 — so a held card's real underlying value (OPEN,
        -- IN_PROGRESS or BLOCKED) already matches this filter. She can still see it, open it and
        -- release it from the same board everything else lives on; the sweep skips it and the
        -- resurfacing nag never fires, both keyed on held_at, not on this clause.
        AND wc.state IN ('OPEN', 'IN_PROGRESS', 'BLOCKED')
      ORDER BY wc.created_at DESC`,
  ).all<Record<string, unknown>>();

  // What each employee has actually been doing. Recent rather than all time — "currently" is the
  // question, and a run from March answers a different one.
  const runs = await ctx.env.WP_OS_DB.prepare(
    `SELECT r.ai_employee_id, e.name AS employee_name, r.purpose, r.status, r.created_at
       FROM ai_run r
       JOIN ai_employee e ON e.id = r.ai_employee_id
      WHERE r.ai_employee_id IS NOT NULL
      ORDER BY r.created_at DESC
      LIMIT 40`,
  ).all<Record<string, unknown>>();

  // WHAT ANY LOOKS FOUND. A card can send somebody to read a page; without this the answer was
  // stored and invisible, which is worse than not having asked — the work looks undone and the
  // reading gets repeated.
  const looks = await ctx.env.WP_OS_DB.prepare(
    `SELECT id, work_card_id, objective, start_url, status, result_text, refusal_reason, created_at
       FROM browser_task
      WHERE work_card_id IS NOT NULL
      ORDER BY created_at DESC
      LIMIT 100`,
  ).all<Record<string, unknown>>();

  const looksByCard = new Map<string, Record<string, unknown>[]>();
  for (const l of looks.results ?? []) {
    const key = String(l.work_card_id);
    if (!looksByCard.has(key)) looksByCard.set(key, []);
    looksByCard.get(key)!.push(l);
  }

  /*
   * ── THE TRAIL: WHAT THE CLASSIFICATION ACTUALLY CAUSED ────────────────────────────────────────
   *
   * "they should include sensitivity public or private and audience: internal or external ON THE
   * CARD so we can have a trail of how it's working" — the owner, 17 Sep 2026.
   *
   * A label on its own answers "how was this classified". The question worth answering is "DID IT
   * GO WHERE I EXPECTED", and that needs the label and the lane side by side — otherwise she is
   * correlating the Work page against the cost centre by hand, which is how nobody checks.
   *
   * READ FROM `ai_run`, WHICH IS IMMUTABLE. That is what makes this a trail rather than a caption:
   * recategorising a card tomorrow changes where its NEXT run goes and cannot touch the record of
   * where the last one went. A label that could rewrite history would be worse than no label.
   */
  const laneByCard = await ctx.env.WP_OS_DB.prepare(
    `SELECT a.work_card_id, p.provider_key, r.model, r.status, r.actual_usage_json, r.created_at
       FROM ai_run_attribution a
       JOIN ai_run r ON r.id = a.ai_run_id
       LEFT JOIN provider_registry p ON p.id = r.provider_id
      WHERE a.work_card_id IS NOT NULL
        AND r.created_at = (
          SELECT MAX(r2.created_at) FROM ai_run r2
            JOIN ai_run_attribution a2 ON a2.ai_run_id = r2.id
           WHERE a2.work_card_id = a.work_card_id
        )`,
  ).all<{ work_card_id: string; provider_key: string | null; model: string | null; status: string; actual_usage_json: string | null; created_at: string }>();

  const lastRunByCard = new Map<string, { provider_key: string | null; model: string | null; status: string; cost_usd: number | null; at: string }>();
  for (const r of laneByCard.results ?? []) {
    let cost: number | null = null;
    try {
      cost = r.actual_usage_json ? ((JSON.parse(r.actual_usage_json) as { cost_usd?: number }).cost_usd ?? null) : null;
    } catch {
      cost = null;
    }
    lastRunByCard.set(r.work_card_id, { provider_key: r.provider_key, model: r.model, status: r.status, cost_usd: cost, at: r.created_at });
  }

  const runByCard = await liveRunsByCard(ctx.env);

  const employed = await ctx.env.WP_OS_DB.prepare(
    "SELECT id, name, role FROM ai_employee WHERE status = 'ACTIVE' ORDER BY name",
  ).all<{ id: string; name: string; role: string }>();

  const partners = await ctx.env.WP_OS_DB.prepare(
    "SELECT id, full_name FROM firm_user WHERE status = 'ACTIVE' ORDER BY full_name",
  ).all<{ id: string; full_name: string }>();

  /*
   * WAVE C, 0225: THE MOMENT SHE LAST LOOKED — read, never written, here. Writing it is its own
   * door (`handleMarkWorkDeskSeen`, POST /api/work-cards/desk-seen) pressed once the desk has
   * actually rendered, so a board fetch that merely refreshes in the background can never quietly
   * mark everything "seen" before she has read it.
   */
  const deskSeen = await ctx.env.WP_OS_DB.prepare("SELECT seen_at FROM work_desk_seen WHERE firm_user_id = ?1")
    .bind(ctx.identity!.id)
    .first<{ seen_at: string }>();

  return json({
    desk_seen_at: deskSeen?.seen_at ?? null,
    cards: (cards.results ?? []).map((c) => ({
      ...c,
      // HELD (0227): synthesised the same way `handleGetWorkCard` does — the desk reads `state`,
      // never `held_at` directly, and a held card's stale block columns (holding does not clear
      // them) must not also render a live block callout beside the "held" banner.
      state: displayState(c as { state: string; held_at?: string | null }),
      looks: looksByCard.get(String(c.id)) ?? [],
      /** Where the card's most recent run actually went. Immutable; a relabel cannot rewrite it. */
      last_run: lastRunByCard.get(String(c.id)) ?? null,
      block: (c as { held_at?: string | null }).held_at ? null : blockOf(c as never),
      /** The run her Mac holds for this card, if any — `liveStatus` reads it for "Working now". */
      current_run: runByCard.get(String(c.id)) ?? null,
      /** "Community site redesign · joinwestpeek.com" — never the raw email cut off mid-word. */
      plain_title: plainTitleOf(c),
      site_run_history: undefined,
      site_tries: triesOf(c, runByCard.get(String(c.id)) ?? null),
      /** 0241: primary first, then secondary, resolved through the partner registry. */
      ...ownershipView(c as { requested_by_email: string | null; secondary_partner_email?: string | null }),
    })),
    recent_runs: runs.results ?? [],
    /** Everyone a card can be given to, so the UI never offers an owner the server would refuse. */
    assignable: {
      employees: employed.results ?? [],
      partners: partners.results ?? [],
    },
    note:
      "Cards are work somebody owns over time. Runs are single acts that already happened. They are " +
      "kept apart on purpose — turning every run into a card would make this a log.",
  });
}

/**
 * POST /api/work-cards/desk-seen — she opened the Desk; record the moment (migration 0225,
 * `work_desk_seen`).
 *
 * WHY A SEPARATE DOOR FROM THE BOARD FETCH ITSELF. `handleWorkByOwner` runs on every poll and every
 * background refresh, not only when she is actually reading it — marking seen there would make
 * "new since you last looked" mean "new since the tab last fetched," which is the same failure
 * `work_desk_seen`'s own migration comment rejects for `mp_home_module_seen`. The client calls this
 * once the Desk has rendered (`WorkCardsPage.tsx`), fire-and-forget, the same shape as Home's own
 * `POST /api/mp-home/visited`.
 *
 * ONE ROW PER PARTNER, UPSERTED — there is exactly one desk, so there is exactly one "last looked",
 * never a set keyed by anything else.
 */
export async function handleMarkWorkDeskSeen(ctx: RouteContext): Promise<Response> {
  const firmScope = actorFromIdentity(ctx.identity!).firmScopes[0] ?? "west-peek";
  const seenAt = new Date().toISOString();
  await ctx.env.WP_OS_DB.prepare(
    `INSERT INTO work_desk_seen (firm_user_id, seen_at, firm_scope) VALUES (?1, ?2, ?3)
     ON CONFLICT (firm_user_id) DO UPDATE SET seen_at = excluded.seen_at, firm_scope = excluded.firm_scope`,
  )
    .bind(ctx.identity!.id, seenAt, firmScope)
    .run();
  return json({ ok: true, seen_at: seenAt });
}

/**
 * THE RECORD — every finished card, searchable, grouped by month, identical runs collapsed.
 *
 * WHY THIS IS A ROUTE AND NOT A FILTER ON THE BOARD. `by-owner` capped at 500 rows and the page
 * sliced 50 of them; at day-200 volume that made 481 of 531 finished cards unreachable with no
 * symptom on screen. Filtering a truncated list client-side would have kept the truncation and
 * hidden it behind a search box that appeared to work — the worse of the two states, because she
 * would then TRUST an empty result. Retrieval belongs where the rows are.
 *
 * THE COLLAPSE IS IN SQL, NOT IN THE CLIENT, for the same reason. Collapsing after paging gives a
 * page of eleven rows where the reader asked for forty; collapsing before paging is only possible
 * where the whole set is. `RECORD_GROUP_COLUMNS` in `@shared/work/record` is the definition of
 * "the same thing, run again", and `validate:record-scales` reads that array and requires the
 * GROUP BY below to name exactly those columns, so the two cannot drift apart.
 *
 * SEARCH COVERS THE RESULT LINE, NOT JUST THE TITLE. What she remembers about last month's Room
 * packet is "Black lawyers" — which is in the line an employee wrote, not in the title the
 * machinery generated.
 */
/**
 * ORIGIN, IN SQL (Addendum 4, 22 Sep 2026): the same precedence `originOf()`
 * (`@shared/work/origin`) reads off a row — hand-off, then meeting, then capture, then email, then
 * a partner's own id, else the system — expressed once here so the record can filter on it BEFORE
 * paging, at the scale `validate:record-scales` exists to hold. It cannot literally call the TS
 * function (D1 runs SQL), so the two are pinned together by `tests/workRecordFilters.test.ts`,
 * which asserts this CASE agrees with `originOf()` for one fixture of every kind. The two partner
 * ids are inlined as SQL literals from `PARTNERS` — our own registry, never request input, exactly
 * as `@shared/work/record`'s `RECURRING_KIND_LIST_SQL` inlines its own registry's keys.
 */
const PARTNER_ID_LIST_SQL = PARTNERS.map((p) => `'${p.firmUserId.replace(/'/g, "''")}'`).join(", ") || "''";
const ORIGIN_CASE_SQL = `CASE
          WHEN wc.assigned_from_card_id IS NOT NULL THEN 'ANOTHER_CARD'
          WHEN wc.meeting_id IS NOT NULL THEN 'MEETING'
          WHEN wc.capture_id IS NOT NULL THEN 'CAPTURE'
          WHEN COALESCE(wc.requested_by_email, '') <> '' THEN 'EMAIL'
          WHEN wc.created_by IN (${PARTNER_ID_LIST_SQL}) THEN 'PARTNER'
          ELSE 'SYSTEM'
        END`;

/** `"2026-09-16"` → `"2026-09-17"`. UTC throughout — a date-only string carries no zone of its
 *  own, and the record's date-range filter is a calendar day, not a moment in Chicago's zone. */
function nextDay(dateOnly: string): string {
  const d = new Date(`${dateOnly}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

const recordQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  who: z.string().trim().max(120).optional(),
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  state: z.enum(RECORD_STATES).optional(),
  /** `NO_KIND_FILTER_VALUE` is the plain, un-kinded card — a real sentinel, not empty-string-vs-
   *  absent, so it is unambiguously "filtering" for `isFiltered()` on the client. */
  kind: z.string().trim().min(1).max(80).optional(),
  origin: z.enum(RECORD_ORIGIN_KINDS as unknown as [RecordOriginKind, ...RecordOriginKind[]]).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  cursor: z.coerce.number().int().min(0).max(100_000).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export async function handleWorkRecord(ctx: RouteContext): Promise<Response> {
  const visibility = privacyVisibilityClause(ctx.identity!, "wc.privacy_label");
  const url = new URL(ctx.request.url);
  const parsed = recordQuerySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) {
    return json({ error: "invalid_input", detail: parsed.error.issues[0]?.message ?? "bad query" }, { status: 400 });
  }
  const { q, who, month, kind, origin, from, to, cursor = 0 } = parsed.data;
  const state: RecordState = parsed.data.state ?? "ALL";
  const limit = parsed.data.limit ?? 40;

  /*
   * FINISHED MEANS DONE OR DROPPED, AND A DROPPED CARD IS PART OF THE RECORD. A decision not to do
   * something is still a decision; hiding it would make this a highlight reel. It is filterable and
   * labelled differently, and it is never silently absent.
   *
   * STOWED IS A SEPARATE ROOM, NOT A THIRD THING "ALL" QUIETLY INCLUDES (Addendum 10, 22 Sep 2026).
   * A card the intake classifier caught as banter (`auto_resolution = 'NO_ACTION_NEEDED'`) shares
   * `state = 'CANCELLED'` with a real Drop, so it is excluded from the ordinary DONE/CANCELLED/ALL
   * listing by the second clause below, and reachable only through its own named `STOWED` filter —
   * her instruction was an actual place these live, not just an invisible exclusion.
   */
  const isStowed = state === "STOWED";
  const where: string[] = [
    visibility,
    isStowed
      ? "wc.auto_resolution = 'NO_ACTION_NEEDED'"
      : "wc.state IN ('DONE', 'CANCELLED') AND COALESCE(wc.auto_resolution, '') <> 'NO_ACTION_NEEDED'",
  ];
  const binds: unknown[] = [];
  const bind = (value: unknown): string => {
    binds.push(value);
    return `?${binds.length}`;
  };
  if (!isStowed && state !== "ALL") where.push(`wc.state = ${bind(state)}`);
  if (who) where.push(`wc.owner_id = ${bind(who)}`);
  if (month) where.push(`substr(wc.created_at, 1, 7) = ${bind(month)}`);
  // KIND (Addendum 4): "by kind" — the literal `work_card.kind`, same values `cardKinds.ts` names.
  if (kind) where.push(kind === NO_KIND_FILTER_VALUE ? "wc.kind IS NULL" : `wc.kind = ${bind(kind)}`);
  // ORIGIN (Addendum 4): the same precedence `originOf()` reads, computed in SQL — see ORIGIN_CASE_SQL.
  if (origin) where.push(`(${ORIGIN_CASE_SQL}) = ${bind(origin)}`);
  // DATE RANGE (Addendum 4). `to` is a calendar day, inclusive — `< to + 1 day` rather than
  // `<= to`, so a card finished at 23:59 on the last day of the range is not silently dropped by a
  // string comparison against a bare `YYYY-MM-DD`.
  if (from) where.push(`wc.created_at >= ${bind(`${from}T00:00:00.000Z`)}`);
  if (to) where.push(`wc.created_at < ${bind(`${nextDay(to)}T00:00:00.000Z`)}`);
  /*
   * ONE TERM PER WORD, ANDed — see `searchTerms`. A single `%<the whole query>%` is what this used
   * to do, and D1 answers a LIKE pattern of 50 characters or more with `SQLITE_ERROR: LIKE or GLOB
   * pattern too complex`, so the longest and most specific searches — the ones she makes when she
   * actually remembers something — returned a 500 and a blank record.
   *
   * Bound, never interpolated: a search box is user input and this one runs against the firm's
   * entire history. The wildcards in what she typed are escaped, so a stray % is a percent sign.
   */
  for (const term of searchTerms(q ?? "")) {
    const like = `%${term.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
    where.push(
      `(wc.title LIKE ${bind(like)} ESCAPE '\\' OR COALESCE(wc.description, '') LIKE ${bind(like)} ESCAPE '\\')`,
    );
  }
  const filter = where.join("\n        AND ");
  const groupBy = RECORD_GROUP_COLUMNS.map((c) => RECORD_GROUP_SQL[c]).join(", ");
  /** The same key as one string, for counting distinct groups without a subquery. */
  const groupKey = RECORD_GROUP_COLUMNS.map((c) => `COALESCE(${RECORD_GROUP_SQL[c]}, '')`).join(" || ' ' || ");

  const page = await ctx.env.WP_OS_DB.prepare(
    `SELECT wc.title    AS title,
            wc.state    AS state,
            wc.auto_resolution AS auto_resolution,
            wc.owner_id AS owner_id,
            COALESCE(e.name, u.full_name) AS owner_name,
            substr(wc.created_at, 1, 7)   AS month,
            MAX(wc.created_at)            AS at,
            COUNT(*)                      AS runs,
            wc.id           AS id,
            wc.description  AS description,
            wc.model_access AS model_access,
            wc.audience     AS audience,
            wc.kind         AS kind,
            wc.created_by            AS created_by,
            wc.requested_by_email    AS requested_by_email,
            wc.capture_id            AS capture_id,
            wc.meeting_id            AS meeting_id,
            wc.assigned_from_card_id AS assigned_from_card_id
       FROM work_card wc
       LEFT JOIN ai_employee e ON e.id = wc.owner_id AND wc.owner_type = 'AI'
       LEFT JOIN firm_user u  ON u.id = wc.owner_id AND wc.owner_type = 'HUMAN'
      WHERE ${filter}
      GROUP BY ${groupBy}
      ORDER BY at DESC
      LIMIT ${limit + 1} OFFSET ${cursor}`,
  )
    .bind(...binds)
    .all<Record<string, unknown>>();

  /*
   * `wc.id` AND `wc.description` ARE THE ROW THAT PRODUCED `MAX(created_at)`, and that is a
   * documented SQLite guarantee rather than luck: in a query with exactly one bare MAX() or MIN()
   * aggregate, every bare column is taken from the row that produced it. So "Reopen" acts on the
   * most recent attempt and the result line is that attempt's, not an arbitrary sibling's. If this
   * query ever grows a second bare aggregate the guarantee lapses, which `validate:record-scales`
   * checks for.
   */
  const raw = page.results ?? [];
  const hasMore = raw.length > limit;
  const rows = raw.slice(0, limit);

  const counts = await ctx.env.WP_OS_DB.prepare(
    `SELECT COUNT(*) AS cards, COUNT(DISTINCT ${groupKey}) AS row_count
       FROM work_card wc
      WHERE ${filter}`,
  )
    .bind(...binds)
    .first<{ cards: number; row_count: number }>();

  /*
   * THESE FACETS ANSWER FOR THE ORDINARY RECORD ONLY (Addendum 10, 22 Sep 2026): "everything the
   * firm has finished" excludes a card the intake classifier auto-resolved as banter, the same way
   * DONE/CANCELLED/ALL do above. Stowed cards get their own facets only if a future wave needs
   * them — this interim page does not filter Stowed by who or when.
   *
   * `totals` DOES switch with `isStowed`, unlike the other two facets: it is the denominator
   * `recordSummary` prints as "N of TOTAL finished match", and printing the ordinary finished total
   * while looking at the Stowed tab would be exactly the kind of denominator-does-not-match-the-
   * screen defect this page was rebuilt to stop doing (see the file header).
   */
  const totals = await ctx.env.WP_OS_DB.prepare(
    `SELECT COUNT(*) AS cards, COUNT(DISTINCT ${groupKey}) AS row_count, MIN(wc.created_at) AS since
       FROM work_card wc
      WHERE ${visibility} AND ${isStowed ? "wc.auto_resolution = 'NO_ACTION_NEEDED'" : "wc.state IN ('DONE', 'CANCELLED') AND COALESCE(wc.auto_resolution, '') <> 'NO_ACTION_NEEDED'"}`,
  ).first<{ cards: number; row_count: number; since: string | null }>();

  /*
   * THE FACETS COUNT THE WHOLE RECORD, NOT THE CURRENT FILTER. A month list that shrank as she
   * typed would remove the very control she needs to widen the search again.
   */
  const months = await ctx.env.WP_OS_DB.prepare(
    `SELECT substr(wc.created_at, 1, 7) AS month, COUNT(*) AS cards
       FROM work_card wc
      WHERE ${visibility} AND wc.state IN ('DONE', 'CANCELLED') AND COALESCE(wc.auto_resolution, '') <> 'NO_ACTION_NEEDED'
      GROUP BY month ORDER BY month DESC LIMIT 60`,
  ).all<{ month: string; cards: number }>();

  const people = await ctx.env.WP_OS_DB.prepare(
    `SELECT wc.owner_id AS owner_id, COALESCE(e.name, u.full_name, 'Nobody') AS name, COUNT(*) AS cards
       FROM work_card wc
       LEFT JOIN ai_employee e ON e.id = wc.owner_id AND wc.owner_type = 'AI'
       LEFT JOIN firm_user u  ON u.id = wc.owner_id AND wc.owner_type = 'HUMAN'
      WHERE ${visibility} AND wc.state IN ('DONE', 'CANCELLED') AND COALESCE(wc.auto_resolution, '') <> 'NO_ACTION_NEEDED' AND wc.owner_id IS NOT NULL
      GROUP BY wc.owner_id, name ORDER BY cards DESC LIMIT 40`,
  ).all<{ owner_id: string; name: string; cards: number }>();

  // KIND, AS A FACET (Addendum 4). `NULL` (the plain, un-kinded card) is a real, common value here
  // and is named plainly rather than dropped — a facet that silently excluded the ordinary case
  // would make it look rarer than it is.
  const kinds = await ctx.env.WP_OS_DB.prepare(
    `SELECT wc.kind AS kind, COUNT(*) AS cards
       FROM work_card wc
      WHERE ${visibility} AND wc.state IN ('DONE', 'CANCELLED') AND COALESCE(wc.auto_resolution, '') <> 'NO_ACTION_NEEDED'
      GROUP BY wc.kind ORDER BY cards DESC LIMIT 40`,
  ).all<{ kind: string | null; cards: number }>();

  // ORIGIN, AS A FACET (Addendum 4). Same ORIGIN_CASE_SQL the WHERE clause filters on above.
  const origins = await ctx.env.WP_OS_DB.prepare(
    `SELECT (${ORIGIN_CASE_SQL}) AS origin, COUNT(*) AS cards
       FROM work_card wc
      WHERE ${visibility} AND wc.state IN ('DONE', 'CANCELLED') AND COALESCE(wc.auto_resolution, '') <> 'NO_ACTION_NEEDED'
      GROUP BY origin ORDER BY cards DESC`,
  ).all<{ origin: RecordOriginKind; cards: number }>();

  return json({
    rows: rows.map((r) => {
      // The verdict is the LAST "• …" line the employee wrote. Everything above it is working.
      const lines = String(r.description ?? "").split("\n").filter((l) => l.startsWith("• "));
      // ORIGIN, FOR DISPLAY: `originOf()`/`originBadgeText()` themselves (`@shared/work/origin`,
      // built by Wave C) — never re-derived. No viewer is passed (see RECORD_ORIGIN_KINDS above),
      // so a partner-created card always reads `PARTNER` here, consistently for either reader.
      const origin = originOf(
        {
          created_by: (r.created_by as string | null) ?? null,
          requested_by_email: (r.requested_by_email as string | null) ?? null,
          capture_id: (r.capture_id as string | null) ?? null,
          meeting_id: (r.meeting_id as string | null) ?? null,
          assigned_from_card_id: (r.assigned_from_card_id as string | null) ?? null,
          created_at: String(r.at),
        },
        null,
      );
      return {
        id: String(r.id),
        title: String(r.title),
        state: String(r.state),
        auto_resolution: (r.auto_resolution as "NO_ACTION_NEEDED" | null) ?? null,
        owner_id: (r.owner_id as string | null) ?? null,
        owner_name: (r.owner_name as string | null) ?? null,
        month: String(r.month),
        at: String(r.at),
        runs: Number(r.runs ?? 1),
        result: lines.length > 0 ? lines[lines.length - 1]!.slice(2, 402) : null,
        model_access: String(r.model_access ?? "PUBLIC_MODEL_APPROVED"),
        audience: String(r.audience ?? "INTERNAL"),
        kind: (r.kind as string | null) ?? null,
        origin_kind: origin.kind,
        origin_label: originBadgeText(origin, (r.owner_name as string | null) ?? null),
      };
    }),
    matched: { cards: counts?.cards ?? 0, rows: counts?.row_count ?? 0 },
    total: { cards: totals?.cards ?? 0, rows: totals?.row_count ?? 0 },
    next_cursor: hasMore ? String(cursor + limit) : null,
    months: (months.results ?? []).map((m) => ({ ...m, label: monthLabel(m.month) })),
    people: people.results ?? [],
    kinds: (kinds.results ?? []).map((k) => ({
      kind: k.kind ?? NO_KIND_FILTER_VALUE,
      label: k.kind ? (cardKind(k.kind)?.label ?? k.kind) : "No kind (a plain card)",
      cards: k.cards,
    })),
    origins: (origins.results ?? []).map((o) => ({ origin: o.origin, label: recordOriginLabel(o.origin), cards: o.cards })),
    since: totals?.since ?? null,
  });
}

/**
 * A partner telling an employee something while the work is being done.
 *
 * Operator, 22 Aug 2026: "can the MPs give feedback on a work card that we want the ai employee to
 * acknowledge while they are doing the work?"
 *
 * NOT AN APPROVAL, and deliberately not routed through one. Approving is a decision at a moment;
 * this is steering something already in motion, and it must not stop the work to wait for a round
 * trip. The note lands in the employee's prompt on their next step — see `employeeLoop.ts`, where it
 * is placed ABOVE the original brief because it was said later and while watching the work.
 */
export async function handleAddWorkCardNote(ctx: RouteContext): Promise<Response> {
  const body = (await ctx.request.json().catch(() => null)) as { body?: unknown } | null;
  const text = typeof body?.body === "string" ? body.body.trim() : "";
  if (text.length < 2) return json({ error: "invalid_input", detail: "Say what you want them to do differently." }, { status: 400 });

  /*
   * A MISSING AUTHORITY CHECK, FIXED WHILE THE FILE IS OPEN (22 Sep 2026, Wave A). This route read
   * `SELECT id, state FROM work_card WHERE id = ?1` with no scope or privacy check at all — every
   * other card route goes through `getVisibleWorkCard`, which checks firm scope AND privacy label.
   * Sized honestly: latent, not live — every card in production is `firm_scope = 'west-peek'` and
   * `privacy_label = 'INTERNAL'`, so nothing tighter existed to leak. It becomes real the first time
   * a CONFIDENTIAL card or a second scope exists, and the fix belongs here, not filed for later.
   */
  const card = await getVisibleWorkCard(ctx.env, ctx.identity!, ctx.params.id!);
  if (!card) return json({ error: "not_found" }, { status: 404 });

  const isSession = card.kind === PARTNER_SESSION_KIND;
  if (isSession) {
    const session = await (await import("./partnerSession")).readSession(ctx.env, card.id);
    if (!session || session.requested_by !== partnerByFirmUserId(ctx.identity!.id)?.email) {
      return json({ error: "not_found" }, { status: 404 });
    }
  }

  // A note on finished work would never be read: the loop only re-reads notes on a card it is
  // still working. Refusing plainly beats accepting it into a void.
  if (!["OPEN", "IN_PROGRESS", "BLOCKED"].includes(card.state)) {
    return json(
      { error: "not_in_flight", detail: "This work is finished, so nobody will read a note on it. Reopen the card first." },
      { status: 409 },
    );
  }

  /*
   * "HAND THIS TO SCOOTER" / "TAKE THIS BACK" IN A NOTE (0241). The signed-in partner's own
   * identity decides, through the same rules as the reply and the route; the note is not filed as
   * steering, because it is not an instruction to the employee.
   */
  const owned = await ownershipFromWords(ctx.env, { cardId: card.id, writer: ctx.identity!.email, text, via: "NOTE" });
  if (owned) {
    return json(owned.ok ? { hand_off: owned, ack: owned.ack } : { error: "refused", detail: owned.reason }, { status: owned.ok ? 201 : owned.status });
  }

  const id = `wcn_${crypto.randomUUID()}`;
  await ctx.env.WP_OS_DB.prepare(
    "INSERT INTO work_card_note (id, work_card_id, author_id, body) VALUES (?1, ?2, ?3, ?4)",
  )
    .bind(id, card.id, ctx.identity!.id, text)
    .run();
  // "CC SCOOTER" IN A NOTE (0239): the signed-in partner's own address, never one typed in the note.
  const cc = await recordCcFrom(ctx.env, card.id, text, partnerByFirmUserId(ctx.identity!.id)?.email ?? null);
  /*
   * A NOTE ON A SESSION CARD STEERS THE SESSION (20 Nov 2026). A PARTNER_SESSION run reads its brief, corrections and
   * answers from `partner_session`, never `work_card_note`, so a note there was accepted into a void: the session
   * carried on with the old brief. The note goes through the same door a reply on the thread does (`redirectSession`):
   * the live run is stopped and one new run is parked in the same working folder with the note above the brief.
   */
  const steered =
    isSession
      ? await (await import("./partnerSession")).redirectSession(ctx.env, card.id, text, ctx.identity!.email)
      : null;

  await appendEvent(ctx.env, {
    eventType: "work_card.note_left",
    actorType: "firm_user",
    actorId: ctx.identity!.id,
    objectType: "work_card",
    objectId: card.id,
    payload: { note_id: id },
  });

  return json({ id, waiting: true, ...(cc.ack ? { cc: cc.ack } : {}), ...(steered ? { session: { abandoned: steered.abandoned, run_id: steered.runId } } : {}) }, { status: 201 });
}

/** What has been said on this card, and what came back. */
export async function handleListWorkCardNotes(ctx: RouteContext): Promise<Response> {
  // Same fix as the write side above: visibility is checked, not assumed.
  const card = await getVisibleWorkCard(ctx.env, ctx.identity!, ctx.params.id!);
  if (!card) return json({ error: "not_found" }, { status: 404 });
  const rows = await ctx.env.WP_OS_DB.prepare(
    `SELECT n.id, n.body, n.response, n.acknowledged_at, n.created_at, fu.full_name AS author
       FROM work_card_note n
       LEFT JOIN firm_user fu ON fu.id = n.author_id
      WHERE n.work_card_id = ?1
      ORDER BY n.created_at ASC`,
  )
    .bind(ctx.params.id!)
    .all<Record<string, unknown>>();
  return json({ notes: rows.results ?? [] });
}
