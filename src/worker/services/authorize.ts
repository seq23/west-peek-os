import { DRIP_STEP_2_POLICY } from "../../shared/tlc/dripPolicy";
import { TLC_HANDS_OFF_POLICY } from "../../shared/tlc/handsOff";
import { CHIEF_GATE_POLICY } from "../../shared/chiefs/gatePolicy";
import type { Env } from "../env";
import type { FirmUserIdentity } from "../auth";
import { PRIVACY_LABELS, type PrivacyLabel } from "../../shared/privacy";

/**
 * authorize() — THE authorization choke point (governing law, P3).
 *
 * Every human-reserved action and every external effect passes through here.
 * Fail closed: unknown action keys, missing roles, cross-firm-scope access, and
 * invalid/absent receipts all resolve to DENY or REQUIRE_APPROVAL — never ALLOW.
 *
 * Decision vocabulary:
 * - ALLOW            — ordinary internal action by an actor inside firm scope,
 *                      or a reserved/external action backed by a valid approved receipt.
 * - REQUIRE_APPROVAL — the actor may perform this only after an approval_card is
 *                      approved by a human holding a required approver role.
 * - DENY             — the actor may never perform this (AI/SYSTEM on reserved
 *                      actions, missing approver role, unknown action, cross-scope).
 *
 * Receipt semantics: an authorization receipt is an approval_card in state
 * 'approved' whose action_key and object match the attempted action. Execution
 * consumes the card (approved → executed); a consumed card can never be replayed.
 */

export type ActorType = "HUMAN" | "AI" | "SYSTEM";

export interface Actor {
  type: ActorType;
  /** Firm user id — present for HUMAN actors. */
  firmUserId?: string;
  roles: string[];
  /** AI employee roster name — present for AI actors. */
  aiEmployeeId?: string;
  /**
   * Firm scopes this actor may touch (§11.7 isolation). HUMAN actors derive this
   * from authority_scope rows (scope_key='firm_scope'); absent rows default to
   * the home firm. AI/SYSTEM actors receive it from their construction context.
   */
  firmScopes: string[];
}

export interface ObjectRef {
  objectType: string;
  objectId?: string;
  firmScope?: string;
}

export interface AuthorizeContext {
  /** An approval_card id presented as an authorization receipt. */
  receiptId?: string;
}

export interface AuthorizationDecision {
  decision: "ALLOW" | "REQUIRE_APPROVAL" | "DENY";
  reason: string;
  requiredApproverRoles?: string[];
  /** The verified receipt card id when ALLOW was granted via receipt. */
  receiptId?: string;
  /** The standing grant spent, when ALLOW came from delegated authority (ADR-018). */
  standingAuthorityId?: string;
  /** Uses left on that grant after this one. Surfaced so a caller can say "3 left" rather than
   *  leaving a partner to discover the limit by hitting it. */
  standingUsesLeft?: number;
}

export const HOME_FIRM_SCOPE = "west-peek";

const DEFAULT_REQUIRED_APPROVER_ROLES = ["MANAGING_PARTNER"];

/** Build the actor for an authenticated firm user (HTTP layer). */
export function actorFromIdentity(identity: FirmUserIdentity): Actor {
  const firmScopes = identity.authorityScopes
    .filter((s) => s.scopeKey === "firm_scope")
    .map((s) => s.scopeValue);
  return {
    type: "HUMAN",
    firmUserId: identity.id,
    roles: identity.roles,
    firmScopes: firmScopes.length > 0 ? firmScopes : [HOME_FIRM_SCOPE],
  };
}

interface ActionTypeRow {
  key: string;
  is_external_effect: number;
  is_reserved: number;
}

interface ReservedActionRow {
  key: string;
  approver_roles_json: string;
}

export interface ApprovalCardRow {
  id: string;
  action_key: string;
  /**
   * Whether this card may be delegated ahead of time (ADR-018). Read from `action_type` on the way
   * out rather than worked out in the client: a page that derived it would be a second copy of the
   * rule, and the one place it must never be wrong is the control offering to stop asking.
   * Absent on queries that do not join `action_type`.
   */
  delegable?: number | boolean;
  is_reserved?: number;
  is_external_effect?: number;
  /** The work card this decision is about, when it is about one — what a "until this task is done"
   *  grant attaches to. Derived from `object_type = 'work_card'`, never stored twice. */
  work_card_id?: string | null;
  object_type: string;
  object_id: string;
  title: string;
  summary: string | null;
  payload_json: string;
  requested_by_type: string;
  requested_by_id: string;
  required_approver_roles_json: string;
  state: string;
  firm_scope: string;
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
}

export async function getActionType(env: Env, key: string): Promise<ActionTypeRow | null> {
  return env.WP_OS_DB.prepare("SELECT key, is_external_effect, is_reserved FROM action_type WHERE key = ?1")
    .bind(key)
    .first<ActionTypeRow>();
}

export async function getReservedAction(env: Env, key: string): Promise<ReservedActionRow | null> {
  return env.WP_OS_DB.prepare("SELECT key, approver_roles_json FROM human_reserved_action WHERE key = ?1")
    .bind(key)
    .first<ReservedActionRow>();
}

export async function getApprovalCard(env: Env, id: string): Promise<ApprovalCardRow | null> {
  return env.WP_OS_DB.prepare("SELECT * FROM approval_card WHERE id = ?1").bind(id).first<ApprovalCardRow>();
}

/**
 * Who may take a RESTRICTED action directly. Absent row means the action is not restricted.
 *
 * Fails CLOSED on a malformed row: an unparseable `allowed_json` yields nobody, so a corrupted
 * restriction locks the action rather than opening it. The opposite default would turn a typo into
 * a silent grant, which is the failure this whole file exists to prevent.
 */
async function restrictionFor(env: Env, actionKey: string): Promise<{ roles: string[]; employees: string[] } | null> {
  const row = await env.WP_OS_DB.prepare("SELECT allowed_json FROM restricted_action WHERE key = ?1")
    .bind(actionKey)
    .first<{ allowed_json: string }>();
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.allowed_json) as { roles?: string[]; employees?: string[] };
    /*
     * NAMES ARE CANONICALISED TO SEAT IDS HERE, at the one place that reads the row.
     *
     * `0125` wrote `{"employees":["Wyatt"]}` and an Actor carries `aie_wyatt`, so the named-employee
     * half of this check could never match anybody. It failed silently and in the safe direction,
     * which is why nothing noticed: Wyatt — the host employee the operator explicitly named as
     * someone who should be able to edit a company — was denied by a rule written to permit him,
     * and the denial looked exactly like a rule working.
     *
     * This is the same name-versus-id divergence that has now surfaced six times in this codebase.
     * Canonicalising on the way IN rather than comparing loosely at the call site means a row may
     * be written either way and the comparison stays an exact one — a fuzzy match inside an
     * authorization check is how a near-miss becomes a grant.
     */
    return {
      roles: parsed.roles ?? [],
      employees: (parsed.employees ?? []).map((e) => (e.startsWith("aie_") ? e : `aie_${e.toLowerCase()}`)),
    };
  } catch {
    return { roles: [], employees: [] };
  }
}

/** Required approver roles for an action key (reserved register, else MP default). */
export async function requiredApproverRolesFor(env: Env, actionKey: string): Promise<string[]> {
  const reserved = await getReservedAction(env, actionKey);
  if (reserved) return JSON.parse(reserved.approver_roles_json) as string[];
  return DEFAULT_REQUIRED_APPROVER_ROLES;
}

/**
 * A HUMAN actor for a firm user, built from the database rather than from a session.
 *
 * Exported for the ONE path that has a person but no session: a partner replying to Parker's email
 * (`services/packetReplyDecision.ts`). The receiving resolver authenticated the address, so who it
 * is is known — but their roles and firm scopes are not on the message, and inventing an actor with
 * no roles would silently fail every authority check for a partner who is entitled to decide.
 *
 * It grants NOTHING the UI does not: the roles and scopes are exactly the rows this user holds, and
 * an unknown user returns null rather than a role-less actor that would be refused later with a
 * confusing reason.
 */
export async function actorForFirmUser(env: Env, firmUserId: string): Promise<Actor | null> {
  const user = await env.WP_OS_DB.prepare("SELECT id FROM firm_user WHERE id = ?1 AND status = 'ACTIVE'")
    .bind(firmUserId)
    .first<{ id: string }>();
  if (!user) return null;
  const scopes = await env.WP_OS_DB.prepare(
    "SELECT scope_value FROM authority_scope WHERE firm_user_id = ?1 AND scope_key = 'firm_scope'",
  ).bind(firmUserId).all<{ scope_value: string }>();
  const firmScopes = (scopes.results ?? []).map((r) => r.scope_value);
  return {
    type: "HUMAN",
    firmUserId,
    roles: await rolesOfFirmUser(env, firmUserId),
    firmScopes: firmScopes.length > 0 ? firmScopes : [HOME_FIRM_SCOPE],
  };
}

/** Roles currently held by a firm user. */
async function rolesOfFirmUser(env: Env, firmUserId: string): Promise<string[]> {
  const rows = await env.WP_OS_DB.prepare(
    `SELECT r.key AS key
       FROM firm_user_role fur
       JOIN role r ON r.id = fur.role_id
      WHERE fur.firm_user_id = ?1`,
  )
    .bind(firmUserId)
    .all<{ key: string }>();
  return (rows.results ?? []).map((r) => r.key);
}

export interface ReceiptVerification {
  ok: boolean;
  reason: string;
  card?: ApprovalCardRow;
}

/**
 * Verify an authorization receipt: an approval_card that is
 * - in state 'approved' (a consumed card has moved to 'executed' → replay refused),
 * - for the exact action_key being attempted,
 * - for the exact object (object_type + object_id) being acted on,
 * - decided by a HUMAN firm user who holds a required approver role (re-checked
 *   at verification time, so a later role revocation invalidates the receipt).
 */
export async function verifyAuthorizationReceipt(
  env: Env,
  receiptId: string,
  actionKey: string,
  objectRef: ObjectRef,
): Promise<ReceiptVerification> {
  const card = await getApprovalCard(env, receiptId);
  if (!card) return { ok: false, reason: "receipt_not_found" };
  if (card.state !== "approved") {
    return { ok: false, reason: card.state === "executed" ? "receipt_already_consumed" : `receipt_not_approved:${card.state}` };
  }
  if (card.action_key !== actionKey) {
    return { ok: false, reason: `receipt_action_mismatch:${card.action_key}` };
  }
  if (card.object_type !== objectRef.objectType || (objectRef.objectId !== undefined && card.object_id !== objectRef.objectId)) {
    return { ok: false, reason: "receipt_object_mismatch" };
  }
  if (!card.decided_by) return { ok: false, reason: "receipt_missing_decider" };
  /*
   * SILENT DRIP AUTO-APPROVAL DISABLED (TLC Clean Rebuild, PR 1).
   * Every outbound TLC email — 1st touch and all follow-ups — requires explicit human approval
   * in the Drafts Queue. `DRIP_STEP_2_POLICY` is no longer accepted as an authorization receipt.
   */
  if (card.decided_by === DRIP_STEP_2_POLICY) {
    return { ok: false, reason: "receipt_policy_not_applicable" };
  }
  /*
   * HANDS OFF UNTIL MONEY OR BOOKING (owner, 15 Dec 2026; shared/tlc/handsOff.ts). The one policy decider accepted:
   * only for an `email.send` request, and only while `handsOffCovers` holds for that request when it would send (the
   * mode on, the switch on, no spam pause, a drip email, or an answer `replyWaitsForHer` lets through: a plain answer,
   * the free samples with their own PDF, or times offered for a call; never a price or a booked time).
   */
  if (card.decided_by === TLC_HANDS_OFF_POLICY) {
    if (actionKey !== "effect.email.send" || card.object_type !== "external_effect_request") return { ok: false, reason: "receipt_policy_not_applicable" };
    const { handsOffCovers } = await import("./tlcHandsOff");
    const covered = await handsOffCovers(env, card.object_id);
    return covered.ok ? { ok: true, reason: "receipt_valid_hands_off", card } : { ok: false, reason: `receipt_policy_not_applicable:${covered.reason}` };
  }
  // A chief's NEW email that passed the outgoing gate: only while every one of the gate's conditions still holds.
  if (card.decided_by === CHIEF_GATE_POLICY) {
    if (actionKey !== "effect.email.send" || card.object_type !== "external_effect_request") return { ok: false, reason: "receipt_policy_not_applicable" };
    const { chiefGateCovers } = await import("./chiefNewMail");
    return (await chiefGateCovers(env, card.object_id)) ? { ok: true, reason: "receipt_valid_chief_gate", card } : { ok: false, reason: "receipt_policy_not_applicable" };
  }
  const required = JSON.parse(card.required_approver_roles_json) as string[];
  const approverRoles = await rolesOfFirmUser(env, card.decided_by);
  if (!required.some((r) => approverRoles.includes(r))) {
    return { ok: false, reason: "receipt_approver_lacks_required_role" };
  }
  return { ok: true, reason: "receipt_valid", card };
}

/**
 * The choke point. See module docstring for the decision vocabulary.
 */
/**
 * A live standing grant covering this action on this object, if there is one.
 *
 * CONSULTED WHERE AN APPROVAL CARD WOULD ENTER THE QUEUE, not here. That placement was wrong twice
 * over and the mistake is worth recording: inside `authorize()` the tier was INERT where it was safe
 * (nothing but reserved and external returns REQUIRE_APPROVAL, and neither is delegable) and
 * DANGEROUS where it was not — a grant would have satisfied a RESTRICTED action for any identity at
 * all, including the read-only service account, which is exactly the role gate it was meant to
 * respect. Delegating an approval is about the queue, so it belongs at the queue.
 *
 * "Live" means: not revoked, not expired, uses remaining, and — when the grant was tied to a work
 * card — that card still open. Every one of those is checked in SQL rather than in TypeScript so a
 * caller cannot forget one.
 *
 * MATCHES THE NARROWEST GRANT FIRST. A grant scoped to one object is more considered than a
 * blanket one for the action, so it should be spent before the general grant is touched — otherwise
 * a broad grant silently absorbs uses that a specific one was created to cover.
 */
export async function liveStandingGrant(
  env: Env,
  actionKey: string,
  ref: ObjectRef,
): Promise<{ id: string; uses: number; max_uses: number } | null> {
  const row = await env.WP_OS_DB.prepare(
    `SELECT sa.id, sa.uses, sa.max_uses
       FROM standing_authority sa
       JOIN action_type at ON at.key = sa.action_key
       LEFT JOIN work_card wc ON wc.id = sa.work_card_id
      WHERE sa.action_key = ?1
        /*
         * THE FLAGS ARE READ NOW, NOT AT GRANT TIME — and this join was missing.
         *
         * grantStandingAuthority refuses to record a grant over a reserved action or an external
         * effect, which is necessary and not sufficient: the flags live on action_type and CAN
         * change. A key that becomes reserved next month must immediately stop being coverable by a
         * grant written last month, without anybody remembering to revoke it. Migration 0130 says
         * exactly that; the enforcement moved to the queue and the flag check did not move with it,
         * so the only thing standing between a reserved action and a stale grant was the moment it
         * was written.
         */
        AND at.is_reserved = 0
        AND at.is_external_effect = 0
        AND sa.revoked_at IS NULL
        AND sa.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
        AND sa.uses < sa.max_uses
        /*
         * SCOPE IS HONOURED AT BOTH LEVELS, and the type half was inert.
         *
         * object_type was only consulted INSIDE the branch requiring a non-null object_id, so a
         * row carrying a type and no id matched every object of every type — and that is precisely
         * the shape the delegate control sends on every grant made through the product. So every
         * real grant was a BLANKET grant while the row read as a narrowing, which is worse than an
         * honest blanket grant: the operator could see a scope she did not have.
         *
         * Read as three cases in decreasing breadth: no scope at all, this type, or this exact
         * object. Migration 0130 requires all three bounds; this is the one that was decorative.
         */
        AND (
          (sa.object_type IS NULL AND sa.object_id IS NULL)
          OR (sa.object_id IS NULL AND sa.object_type = ?2)
          OR (sa.object_type = ?2 AND sa.object_id = ?3)
        )
        -- A grant that lives until a task is done dies with the task, whether it was finished,
        -- cancelled or reopened into something else.
        AND (sa.work_card_id IS NULL OR wc.state IN ('OPEN','IN_PROGRESS','BLOCKED'))
      ORDER BY CASE WHEN sa.object_id IS NULL THEN 1 ELSE 0 END, sa.created_at ASC
      LIMIT 1`,
  )
    .bind(actionKey, ref.objectType, ref.objectId ?? null)
    .first<{ id: string; uses: number; max_uses: number }>();
  return row ?? null;
}

export async function authorize(
  env: Env,
  actor: Actor,
  actionKey: string,
  objectRef: ObjectRef,
  context: AuthorizeContext = {},
): Promise<AuthorizationDecision> {
  // Unknown action → DENY (fail closed).
  const action = await getActionType(env, actionKey);
  if (!action) return { decision: "DENY", reason: "unknown_action" };

  // Firm isolation (§11.7): enforced here, never by UI hiding.
  const objectScope = objectRef.firmScope ?? HOME_FIRM_SCOPE;
  if (!actor.firmScopes.includes(objectScope)) {
    return { decision: "DENY", reason: "cross_firm_scope" };
  }

  // These two narrowly scoped effects use the chief's single-use owner tap. The only standing
  // grant is the mailbox owner's live auto-send setting for replies which passed the send holds.
  if (objectRef.objectType === "chief_reply" && actionKey === "effect.email.send" && objectRef.objectId && actor.aiEmployeeId) {
    const row = await env.WP_OS_DB.prepare(`SELECT r.why_tap, r.watch, a.status AS approval_status,
        a.expires_at, a.effect_kind, s.value AS auto_send, w.value AS watch_on, g.both, g.passed,
        (SELECT COUNT(DISTINCT COALESCE(y.approver_email, 'owner')) FROM chief_action_approval y
          WHERE y.effect_kind = 'chief_reply' AND y.status = 'APPROVED' AND y.chief_id = r.chief_id
            AND json_extract(y.action_json, '$.reply') = r.id AND y.expires_at > ?3) AS yeses
      FROM chief_reply r LEFT JOIN chief_action_approval a ON a.id = r.approval_id AND a.chief_id = r.chief_id
      LEFT JOIN chief_gate g ON g.id = r.id
      LEFT JOIN chief_setting s ON s.chief_id = r.chief_id AND s.key = 'auto_send'
      LEFT JOIN chief_setting w ON w.chief_id = r.chief_id AND w.key = 'watch'
      WHERE r.id = ?1 AND r.chief_id = ?2 AND r.state = 'SENDING'`)
      .bind(objectRef.objectId, actor.aiEmployeeId, new Date().toISOString()).first<{ why_tap: string | null; watch: number;
        approval_status: string | null; expires_at: string | null; effect_kind: string | null; auto_send: string | null;
        watch_on: string | null; both: number | null; passed: number | null; yeses: number }>();
    // Money, a lock-in or the fund deck: both partners' standing yes, and never the auto-send grant.
    if (row?.both && row.yeses < 2) return { decision: "REQUIRE_APPROVAL", reason: "mailbox_reply_needs_both_partners" };
    if (row?.effect_kind === "chief_reply" && row.approval_status === "APPROVED" && row.expires_at &&
        row.expires_at > new Date().toISOString()) return { decision: "ALLOW", reason: "mailbox_effect_approved" };
    if (row && !row.why_tap && !row.both && row.passed === 1 && row.auto_send === "1" && (!row.watch || row.watch_on === "1")) {
      return { decision: "ALLOW", reason: "mailbox_owner_auto_send" };
    }
    return { decision: "REQUIRE_APPROVAL", reason: "mailbox_reply_needs_owner_consent" };
  }
  if (objectRef.objectType === "chief_calendar_rsvp" && actionKey === "effect.message.send" && objectRef.objectId && actor.aiEmployeeId) {
    const approved = await env.WP_OS_DB.prepare(`SELECT 1 FROM chief_action_approval
      WHERE id = ?1 AND chief_id = ?2 AND kind = 'send' AND effect_kind = 'chief_calendar_rsvp'
        AND status = 'APPROVED' AND expires_at > ?3`).bind(objectRef.objectId, actor.aiEmployeeId, new Date().toISOString()).first();
    return approved ? { decision: "ALLOW", reason: "calendar_response_approved" }
      : { decision: "REQUIRE_APPROVAL", reason: "calendar_response_needs_owner_consent" };
  }

  const requiredRoles = await requiredApproverRolesFor(env, actionKey);

  // Receipts authorize both reserved actions and external effects.
  if (action.is_reserved === 1 || action.is_external_effect === 1) {
    if (context.receiptId) {
      const receipt = await verifyAuthorizationReceipt(env, context.receiptId, actionKey, objectRef);
      if (receipt.ok) return { decision: "ALLOW", reason: "approved_receipt", receiptId: context.receiptId };
      // An invalid receipt on a reserved action for a role-less actor is still DENY;
      // otherwise the actor is told (again) that approval is required.
      if (action.is_reserved === 1 && actor.type !== "HUMAN") {
        return { decision: "DENY", reason: `reserved_action_ai_actor (receipt invalid: ${receipt.reason})` };
      }
      if (action.is_reserved === 1 && !requiredRoles.some((r) => actor.roles.includes(r))) {
        return { decision: "DENY", reason: `missing_required_role (receipt invalid: ${receipt.reason})` };
      }
      return {
        decision: "REQUIRE_APPROVAL",
        reason: `invalid_receipt:${receipt.reason}`,
        requiredApproverRoles: requiredRoles,
      };
    }
  }

  // Human-reserved actions: never for AI/SYSTEM; humans need the approver role,
  // and even then the action executes only behind an approved approval card.
  if (action.is_reserved === 1) {
    if (actor.type !== "HUMAN") return { decision: "DENY", reason: "reserved_action_ai_actor" };
    if (!requiredRoles.some((r) => actor.roles.includes(r))) {
      return { decision: "DENY", reason: "missing_required_role", requiredApproverRoles: requiredRoles };
    }
    return { decision: "REQUIRE_APPROVAL", reason: "reserved_action_requires_approval", requiredApproverRoles: requiredRoles };
  }

  // External effects: approval for EVERY actor; AI/SYSTEM can never self-approve
  // (decisions are human-only — enforced in services/approvals.ts).
  if (action.is_external_effect === 1) {
    return { decision: "REQUIRE_APPROVAL", reason: "external_effect_requires_approval", requiredApproverRoles: requiredRoles };
  }

  /*
   * RESTRICTED: role-gated, not approval-gated. The tier that was missing.
   *
   * Operator, 21 Aug 2026, on who may edit a company: "the MPs should be able to edit and the host
   * employee and maybe investment lead?" Reserved could not express that — reserved raises an
   * approval card per action, and a card for every spelling correction is how an approval queue
   * becomes unreadable and then ignored. Ordinary could not express it either: its last line hands
   * the action to any authenticated identity in firm scope, service accounts included.
   *
   * Named roles and named employees act immediately; everyone else is refused with the list, so the
   * refusal tells you who to ask rather than only that you may not. Checked BEFORE the ordinary
   * fallthrough and after reserved, which is exactly where it sits in strictness.
   */
  const restricted = await restrictionFor(env, actionKey);
  if (restricted) {
    const byRole = restricted.roles.some((r) => actor.roles.includes(r));
    const byName = actor.aiEmployeeId ? restricted.employees.includes(actor.aiEmployeeId) : false;
    if (!byRole && !byName) {
      return {
        decision: "DENY",
        reason: "not_permitted_to_act",
        requiredApproverRoles: restricted.roles,
      };
    }
    return { decision: "ALLOW", reason: "restricted_action_permitted" };
  }

  // Ordinary internal action: allowed for any actor inside firm scope.
  return { decision: "ALLOW", reason: "ordinary_internal_action" };
}

// ── Privacy-label visibility (captures, work cards) ──

/** Labels gated behind MP role or an explicit privacy_label authority scope. */
export const SENSITIVE_PRIVACY_LABELS: readonly PrivacyLabel[] = [
  "RESTRICTED",
  "LP_PRIVATE",
  "MNPI_SENSITIVE",
  "BANKING_RESTRICTED",
];

export function canAccessPrivacyLabel(identity: FirmUserIdentity, label: string): boolean {
  if (!(SENSITIVE_PRIVACY_LABELS as readonly string[]).includes(label)) return true;
  if (identity.roles.includes("MANAGING_PARTNER")) return true;
  return identity.authorityScopes.some((s) => s.scopeKey === "privacy_label" && s.scopeValue === label);
}

/**
 * SQL fragment restricting a query to rows the identity may see. Labels come from
 * the fixed PRIVACY_LABELS constant, so inlining them as quoted literals is safe.
 */
export function privacyVisibilityClause(identity: FirmUserIdentity, column = "privacy_label"): string {
  if (identity.roles.includes("MANAGING_PARTNER")) return "1=1";
  const visible = PRIVACY_LABELS.filter((label) => canAccessPrivacyLabel(identity, label));
  return `${column} IN (${visible.map((l) => `'${l}'`).join(", ")})`;
}
