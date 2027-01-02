// Copied from: seq23/boss-os src/worker/boss/agents/simoneAccounts.ts @ bcd6d75929056b65f89d42b55be8a44162b2cf3b
import { z } from "zod";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { redactInputs } from "../ai/scrub";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../auth";
import type { Env } from "../env";
import { json, type RouteContext } from "../router";
import { UPLOAD_REQUEST_BYTES, driveUploadRequest } from "../effects/chiefDriveUpload";
import {
  boundedText,
  calendarFreeBusyRequest,
  confinedToFirm,
  queryCalendarFreeBusy,
  readChiefWorkspace,
  workspaceEvidence,
  workspaceRequest,
  workspaceWriteRequest,
} from "../effects/chiefGoogleWorkspace";
import { PARTNER_EMAILS, PARTNERS } from "../../shared/registry/partners";
import { LOCAL_ACTIONS, PARTNER_YES_TOOLS, WREN_ONLY_TOOLS, toolKindOf, type ToolKind } from "../../shared/chiefs/toolKinds";
import { recordDecision, recordFinish } from "./agentActions";
import { employeeSenderAddress } from "../../shared/registry/employeeMail";
import { goNoGoOf } from "../../shared/tlc/goNoGo";
import { isPilot } from "../../shared/tlc/pilot";
import { committedLpNamedIn } from "../../shared/ai/contentClass";
import { committedLps } from "../ai/committedLps";
import { appendEvent } from "../events";
import { chiefAbandonRun, chiefAnswerBlock, chiefCloseCard, chiefFileRepair, chiefReadEml, chiefReopenCard, chiefRetryCard, developers, type ChiefActor } from "./chiefCards";
import { chiefCorrespondence, correspondenceArgs } from "./chiefCorrespondence";
import { partnerAskedPr, partnerWrote } from "./chiefLand";
import { wordsAreForThisChange } from "./landWords";
import { askSimone, passedSecondRead, simoneAskArgs } from "./simoneAsk";
import { OS_REPO, WEB_PROPERTIES } from "@shared/intake/webPropertyChange";
import { handToChief, scheduleWork, tellPartner } from "./chiefWork";
import { asksToTurnBrandSendingOn, BRAND_ASK_REFUSED, brandOffLine, turnBrandSendingOff } from "./brandSendAsk";
import { asksTheOwner, ownerAskRefusal } from "./ownerAsk";
import { passStuckCard } from "./workSweep";
import { turnIsDataOnly } from "./alertMarks";
import { scanDailyMail } from "./chiefDailyMail";
import { saveSessionAsk } from "./partnerSession";
import { cardReading } from "./askReading";
import { HOME_FIRM_SCOPE } from "./authorize";
import { FACT_BRAINS, liveDataAdd, rememberFact } from "./chiefWrites";
import { FIRM_ACCOUNT_REF, chiefAccountGate, chiefAccountList, chiefGoogleAccess, firmSortToken } from "./chiefAccounts";
import { OPERATIONS_ENABLED } from "./chiefControls";
import { chiefSitesFor, markSiteUsed } from "./chiefSites";
import { approvalArgs, requestChiefApproval, useChiefApproval } from "./chiefApprovals";
import { browserOutward } from "./chiefBrowserGate";
import { chiefDailyBrief } from "./chiefBrief";
import { briefingStep, startBriefing } from "./briefings";
import { chiefAsksArgs, handleChiefAsksOp } from "./chiefAsks";
import { applyNoteReply } from "./chiefLookAhead";
import { chiefReply, chiefRsvp, chiefSwitches, isWatchTurn, replyArgs, rsvpArgs, setChiefSwitch } from "./chiefReplies";
import { executeChiefUpload, executeChiefWorkspaceWrite } from "../effects/executor";
import { BOTH_WHY, NEEDS_BOTH } from "./bothPartners";
import { SPONSOR_LANE_ONLY, WHY_SPONSOR_ONLY } from "./sponsorMailGate";

const SCOOTER_EMAIL = PARTNERS.find((partner) => partner.firstName === "Scooter")!.email.toLowerCase();
const scalar = z.union([z.string().max(2048), z.number().finite(), z.boolean()]);
const leaseSchema = z.object({
  run_id: z.string().min(1).max(200),
  device_id: z.string().min(1).max(200),
  attempt_count: z.number().int().positive(),
});
const workspaceSchema = leaseSchema.extend({
  tool: z.enum(["gmail", "calendar", "drive", "docs", "sheets"]),
  args: z.object({
    account: z.string().trim().email().max(254).transform((address) => address.toLowerCase()),
    path: z.string().min(1).max(512),
    query: z.record(z.union([scalar, z.array(scalar).max(15)])).optional(),
  }).strict(),
}).strict();
const teamSchema = leaseSchema.extend({
  tool: z.literal("read_team"),
  args: z.object({ employee: z.string().min(1).max(128).optional() }).strict(),
}).strict();
const writeSchema = leaseSchema.extend({
  tool: z.literal("write_workspace"),
  args: z.object({
    service: z.enum(["gmail", "calendar", "drive", "docs", "sheets"]),
    account: z.string().trim().email().max(254).transform((address) => address.toLowerCase()),
    method: z.enum(["POST", "PATCH", "PUT", "DELETE"]),
    path: z.string().min(1).max(512),
    query: z.record(z.union([scalar, z.array(scalar).max(15)])).optional(),
    body: z.record(z.unknown()).optional(),
    notify_guests: z.boolean().optional(),
  }).strict(),
}).strict();
const freeBusySchema = leaseSchema.extend({
  tool: z.literal("calendar_freebusy"),
  args: z.object({
    account: z.string().trim().email().max(254).transform((address) => address.toLowerCase()),
    timeMin: z.string().min(10).max(64),
    timeMax: z.string().min(10).max(64),
    timeZone: z.string().min(1).max(64).optional(),
    items: z.array(z.object({ id: z.string().min(1).max(254) }).strict()).min(1).max(25),
  }).strict(),
}).strict();
const dailyBriefSchema = leaseSchema.extend({
  tool: z.literal("daily_brief"),
  args: z.object({ rebuild: z.boolean().optional() }).strict(),
}).strict();
// On-demand briefings. `briefing` is the chief's one tool (it only starts the row); `briefing_pipeline` is the Mac pipeline's own door
// (params, context, progress, deliver, fail) and is NOT registered in workspace-mcp.mjs, so the chief's model has no name for it.
const briefingSchema = leaseSchema.extend({
  tool: z.literal("briefing"),
  args: z.object({ kind: z.enum(["weekly", "topic"]), topic: z.string().trim().min(3).max(200).optional() }).strict(),
}).strict();
const briefingPipelineSchema = leaseSchema.extend({
  tool: z.literal("briefing_pipeline"),
  args: z.object({
    op: z.enum(["params", "context", "progress", "deliver", "fail"]), id: z.string().regex(/^brf_[0-9a-f-]{36}$/),
    note: z.string().max(280).optional(), reason: z.string().max(300).optional(),
    headline: z.string().max(300).optional(), one_thing: z.string().max(400).optional(), body_md: z.string().max(70_000).optional(),
    faults: z.array(z.object({ q: z.number().int().min(0).max(40), fault: z.string().max(240) }).strict()).max(12).optional(),
    repairs: z.number().int().min(0).max(3).optional(),
  }).strict(),
}).strict();
const chiefAsksSchema = leaseSchema.extend({
  tool: z.literal("chief_asks"),
  args: chiefAsksArgs,
}).strict();
const workSchema = leaseSchema.extend({ tool: z.enum(["schedule_work", "hand_to_chief", "tell_partner"]), args: z.record(z.unknown()) }).strict();
const githubSchema = leaseSchema.extend({ tool: z.literal("github"),
  args: z.object({ title: z.string().max(300).optional(), patch: z.string().max(220_000).optional(),
    limits_approval: z.string().regex(/^cap_[0-9a-f-]{36}$/).optional() }).strict().optional() }).strict();
const bindSchema = leaseSchema.extend({ tool: z.literal("browser_bind"), args: z.object({ action: z.record(z.unknown()) }).strict() }).strict();
const approvalToolSchema = leaseSchema.extend({ tool: z.enum(["request_approval", "use_approval"]), args: approvalArgs }).strict();
/** A press on a web page that sends, publishes or accepts terms, with the page's own words for the outgoing gate. */
const outwardSchema = leaseSchema.extend({ tool: z.literal("browser_outward"), args: z.object({
  kind: z.enum(["send", "post", "accept_terms"]), action: z.object({ origin: z.string(), path: z.string() }).passthrough(), what: z.string().max(300),
  words: z.string().max(60_000), unread: z.boolean(),
}).strict() }).strict();
const limitsSchema = leaseSchema.extend({ tool: z.literal("change_agent_limits"),
  args: z.object({ agent: z.string().regex(/^aie_[a-z0-9_]{1,60}$/), change: z.string().trim().min(3).max(1000), patch: z.string().min(1).max(220_000) }).strict() }).strict();
const approveSchema = leaseSchema.extend({ tool: z.literal("approve"), args: z.object({ agent: z.string().regex(/^aie_[a-z0-9_]{1,60}$/) }).strict() }).strict();
const browserSitesSchema = leaseSchema.extend({ tool: z.literal("browser_sites"), args: z.object({}).strict().optional() }).strict();
const browserUsedSchema = leaseSchema.extend({ tool: z.literal("browser_used"), args: z.object({ origin: z.string().url().max(300) }).strict() }).strict();
const workerSchema = leaseSchema.extend({ tool: z.literal("hand_to_worker"), args: z.object({ task: z.string().trim().min(3).max(8000) }).strict() }).strict();
const LAND_REPOS = [OS_REPO, ...WEB_PROPERTIES.map((site) => site.repo)] as [string, ...string[]];
// A chief lands a green pull request with the partner's own words (F7). The Worker decides whether they may; the Mac's
// scripts/chiefs/land.mjs runs ~/bin/land, which still holds every one of its own stops.
// own_repair (owner, 26 Dec 2026) is Wren landing a fix she opened herself: no partner's words, and never both.
const landSchema = leaseSchema.extend({ tool: z.literal("land_pr"), args: z.object({ pr: z.number().int().positive().max(1_000_000), words: z.string().trim().min(3).max(600).optional(), own_repair: z.literal(true).optional(), repo: z.enum(LAND_REPOS).optional() }).strict()
  .refine((a) => (a.words === undefined) === (a.own_repair === true), "words or own_repair, one of them") }).strict();
const simoneSchema = leaseSchema.extend({ tool: z.literal("ask_simone"), args: simoneAskArgs }).strict();
// The file's bytes ride in as base64; the type and size are decided on those bytes (effects/chiefDriveUpload.ts).
const uploadSchema = leaseSchema.extend({ tool: z.literal("upload_file"), args: z.object({
  account: z.string().trim().email().max(254).transform((address) => address.toLowerCase()),
  parent: z.string().min(1).max(200), name: z.string().min(1).max(200), mime_type: z.string().min(1).max(100),
  content_base64: z.string().min(1).max(UPLOAD_REQUEST_BYTES),
}).strict() }).strict();
// Each ask as it finishes (services/partnerSession.ts saveSessionAsk): a limit or a crash later never loses it.
const saveAskSchema = leaseSchema.extend({ tool: z.literal("save_ask"), args: z.object({
  words: z.string().trim().min(1).max(600),
  status: z.enum(["DONE", "IN_PROGRESS", "QUESTION", "NOT_DONE", "WAITING"]),
  wait: z.object({ who: z.string().max(300), until: z.string().max(24), card_id: z.string().max(100).optional(),
    on: z.enum(["our_work", "usage"]).optional() }).strict().optional(),
  why: z.string().max(900).optional(),
  options: z.array(z.string().max(300)).max(3).optional(),
}).strict() }).strict();
const correspondenceSchema = leaseSchema.extend({ tool: z.literal("correspondence"), args: correspondenceArgs }).strict();
// The laptop always sends `args` (workspace-mcp.mjs), empty for this tool: refusing it kept every daily read from happening.
const dailyMailSchema = leaseSchema.extend({ tool: z.literal("daily_mail"), args: z.object({}).strict().optional() }).strict();
// On-demand mail and calendar (17 Dec 2026, chiefReplies.ts): a reply on an existing thread, an answer to an invite,
// and stopping (or, for the chief's own partner, restarting) reminders.
const sendReplySchema = leaseSchema.extend({ tool: z.literal("send_reply"), args: replyArgs }).strict();
const rsvpSchema = leaseSchema.extend({ tool: z.literal("calendar_rsvp"), args: rsvpArgs }).strict();
const remindersSchema = leaseSchema.extend({ tool: z.literal("reminders"), args: z.object({ op: z.enum(["stop", "restart", "status"]) }).strict() }).strict();
// A Mac-only tool (browser, worker result) asks for its check here and reports how it ended; the Worker logs both.
const localActionSchema = leaseSchema.extend({
  tool: z.literal("local_action"),
  args: z.object({
    action: z.enum(LOCAL_ACTIONS),
    phase: z.enum(["check", "finish"]),
    call_id: z.string().uuid().optional(),
    outcome: z.enum(["OK", "REFUSED", "FAILED"]).optional(),
    code: z.string().regex(/^[A-Z0-9_]{1,60}$/).optional(),
  }).strict().refine((a) => a.phase === "check" || (a.call_id !== undefined && a.outcome !== undefined), "finish needs call_id and outcome"),
}).strict();
// TLC brand emails: a chief may read the switch and turn it OFF for a partner who says so (owner ruling 25 Dec 2026).
// There is no "on": turning brand emails on stays the partner's own switch on the Learning Club page.
const brandEmailsSchema = leaseSchema.extend({ tool: z.literal("brand_emails"), args: z.object({ op: z.enum(["off", "status"]) }).strict() }).strict();
// Add-only writes (chiefWrites.ts): a dated company fact, and one row of a short list of live data.
const rememberFactSchema = leaseSchema.extend({ tool: z.literal("remember_fact"), args: z.object({ brain: z.enum(FACT_BRAINS), fact: z.string().trim().min(3).max(500) }).strict() }).strict();
const liveDataSchema = leaseSchema.extend({ tool: z.literal("live_data_add"), args: z.object({ kind: z.enum(["sponsor_lead"]), name: z.string().trim().min(2).max(160),
  category: z.enum(["CLOUD", "FINTECH_SPEND", "EQUITY_CAPTABLE", "LEGAL", "PAYROLL_HR", "BANKING", "HOSPITALITY", "RECRUITING", "OTHER"]).optional(),
  contact_name: z.string().trim().max(160).optional(), contact_email: z.string().trim().max(200).optional(),
  source_url: z.string().trim().max(500).optional(), note: z.string().trim().max(1000).optional() }).strict() }).strict();
// The card changes a developer makes by hand, as the chief's own tools (stuck-cards plan F2, her yes 25 Dec 2026).
const cardId = z.string().trim().min(1).max(90);
const cardReason = z.string().trim().min(10).max(500);
const retryCardSchema = leaseSchema.extend({ tool: z.literal("retry_card"), args: z.object({ card_id: cardId, what_changed: cardReason }).strict() }).strict();
const reopenCardSchema = leaseSchema.extend({ tool: z.literal("reopen_card"), args: z.object({ card_id: cardId, reason: cardReason }).strict() }).strict();
const closeCardSchema = leaseSchema.extend({ tool: z.literal("close_card"), args: z.object({ card_id: cardId, reason: cardReason, proof: z.string().trim().min(10).max(1500), duplicate_of: cardId.optional() }).strict() }).strict();
const answerBlockSchema = leaseSchema.extend({ tool: z.literal("answer_block"), args: z.object({ card_id: cardId,
  answer: z.string().trim().min(1).max(1000), ruling_card_id: cardId, quote: z.string().trim().min(12).max(500) }).strict() }).strict();
const abandonRunSchema = leaseSchema.extend({ tool: z.literal("abandon_run"), args: z.object({ card_id: cardId,
  run_id: z.string().trim().min(1).max(200), reason: cardReason }).strict() }).strict();
const repairText = z.string().trim().min(10).max(600);
// repair_key is the Mac's (night-repair's own id for the note it took); workspace-mcp never offers it to the model.
const fileRepairSchema = leaseSchema.extend({ tool: z.literal("file_repair"), args: z.object({ card_id: cardId,
  component: z.string().trim().min(5).max(200), observed: repairText, expected: repairText, proof: repairText,
  repair_key: z.string().regex(/^[0-9a-f]{24}$/).optional() }).strict() }).strict();
const readEmlSchema = leaseSchema.extend({ tool: z.literal("read_eml"), args: z.object({ card_id: cardId }).strict() }).strict();

const requestSchema = z.union([retryCardSchema, reopenCardSchema, closeCardSchema, answerBlockSchema, abandonRunSchema, fileRepairSchema, readEmlSchema, localActionSchema,sendReplySchema, rsvpSchema, remindersSchema, brandEmailsSchema, rememberFactSchema, liveDataSchema, correspondenceSchema, dailyMailSchema, saveAskSchema, freeBusySchema, dailyBriefSchema, briefingSchema, briefingPipelineSchema, chiefAsksSchema, workspaceSchema, workerSchema, landSchema, simoneSchema, uploadSchema, teamSchema, writeSchema, workSchema, githubSchema, approveSchema, browserSitesSchema, browserUsedSchema, bindSchema, approvalToolSchema, outwardSchema, limitsSchema,
  leaseSchema.extend({ tool: z.literal("list_accounts") }).strict()]);
type Lease = z.infer<typeof leaseSchema>;

async function chiefOnLease(env: Env, input: Lease) {
  const row = await env.WP_OS_DB.prepare(
    `SELECT r.ai_employee_id AS chief_id, s.requested_by, s.source
       FROM subscription_seat_run r
       JOIN partner_session s ON s.current_run_id = r.id AND s.work_card_id = r.work_card_id AND s.firm_scope = r.firm_scope
       JOIN work_card c ON c.id = r.work_card_id AND c.owner_id = r.ai_employee_id AND c.firm_scope = r.firm_scope
       JOIN ai_employee e ON e.id = r.ai_employee_id AND e.status = 'ACTIVE'
       WHERE r.id = ? AND r.claimed_by = ? AND r.attempt_count = ? AND r.firm_scope = ? AND e.firm_scope = r.firm_scope
         AND r.status = 'CLAIMED' AND r.run_kind = 'LOCAL_JOB' AND r.task_class = 'partner-session'
         AND c.kind = 'PARTNER_SESSION' AND c.state = 'IN_PROGRESS'
         AND unixepoch(r.claimed_at) + r.max_seconds >= unixepoch()
         AND ${OPERATIONS_ENABLED}`,
  ).bind(input.run_id, input.device_id, input.attempt_count, HOME_FIRM_SCOPE).first<{ chief_id: string; requested_by: string; source: string }>();
  return row && chiefSessionFor(row.chief_id)?.principal.email === row.requested_by ? row.chief_id : null;
}

/**
 * THE OTHER PARTNER'S TURN (10 Dec 2026). A hand-off from the other partner's email is answered to THAT partner (the
 * card's requester; the session itself stays filed under the chief's own partner, so its lease is unchanged), so
 * nothing of this chief's own partner may reach the answer: the turn keeps only its own progress record (save_ask) and
 * the firm-only note to the partners (tell_partner). Every account, mail, calendar, Drive, browser, team and worker
 * tool is refused, so Walker answering Sequoia can never read Scooter's mail into her reply. Landing a pull request
 * reads nothing of anyone's (the repo is public), so a partner who asks Wren to ship gets it shipped (F7). Walker's
 * `land_pr` still refuses Sequoia's turn in its own case below.
 */
export const OTHER_PARTNER_TOOLS: readonly string[] = ["save_ask", "tell_partner", "reminders", "brand_emails", "remember_fact", "live_data_add", "land_pr", "land_status", "ask_simone"];
async function forOtherPartner(env: Env, chief: string, input: Lease): Promise<boolean> {
  const row = await env.WP_OS_DB.prepare("SELECT c.requested_by_email FROM subscription_seat_run r JOIN work_card c ON c.id = r.work_card_id WHERE r.id = ?1")
    .bind(input.run_id).first<{ requested_by_email: string | null }>();
  if (!row) return true;
  const asker = (row.requested_by_email ?? "").trim().toLowerCase();
  // A card with no requester (a page message, a wake) is the chief's own partner's; any other partner's is not.
  return asker !== "" && asker !== chiefSessionFor(chief)?.principal.email.toLowerCase();
}

/** The browser tools: a press on an outside page can accept terms or post. */
const BROWSER_CHANGE_TOOLS = ["browser_bind", "browser_act", "browser_outward", "request_approval", "use_approval"];

/**
 * Walker's browser: a turn from Scooter's own email or page only, never the schedule, and each action is bound to that
 * one yes (browser_bind). A press that sends, publishes or accepts terms is read by the outgoing gate first, the same
 * read as mail, so money, a lock-in or the fund deck goes to BOTH partners (browser_outward, chiefBrowserGate.ts).
 */
export function chiefMayActInBrowser(chief: string, source: string): boolean {
  return chiefMayChange(chief, source) && !(chief === "aie_walker" && source === "SCHEDULE");
}

/**
 * WHO MAY CHANGE SOMETHING THIS TURN (audit F5, her ruling 25 Dec 2026: Wren is Walker's boss). A chief works on the
 * ask it was given: the partner's own words, a page message or the schedule. No second yes is asked per act; the gates
 * stand, and what needs both partners is stopped where it goes out (bothPartners.ts). A hand-off is never enough.
 */
export function chiefMayChange(chief: string, source: string): boolean {
  // A hand-off is the other chief's words: information, never a partner's direction (review 3, finding 4).
  if (source === "HANDOFF") return false;
  return chief === "aie_wren" || (chief === "aie_walker" && (source === "EMAIL" || source === "PAGE" || source === "SCHEDULE"));
}

/** The turn's source; a session the other chief opened with hand_to_chief (its chief.handoff event) is HANDOFF. */
/**
 * WHAT HE ASKED TO KEEP PRIVATE, as the chief reads the words on this turn's card. `privacy: null` is a reading that
 * found no such ask; a null answer is no reading at all, which is never "nothing private".
 */
async function draftReading(env: Env, runId: string): Promise<{ privacy: string | null; carried?: true } | null> {
  const card = await env.WP_OS_DB.prepare(
    `SELECT c.id, c.firm_scope, c.owner_id, s.request_text, s.corrections_json, s.answers_json
       FROM subscription_seat_run r JOIN work_card c ON c.id = r.work_card_id JOIN partner_session s ON s.work_card_id = c.id WHERE r.id = ?1`,
  ).bind(runId).first<{ id: string; firm_scope: string; owner_id: string | null; request_text: string; corrections_json: string | null; answers_json: string | null }>()
    .catch(() => null);
  if (!card) return null;
  const said = (json: string | null): string[] => {
    try { return (JSON.parse(json ?? "[]") as unknown[]).map(String); } catch { return [String(json)]; }
  };
  const reading = await cardReading(env, card, [card.request_text, ...said(card.corrections_json), ...said(card.answers_json)], undefined, { typedToo: true });
  return reading.ok ? { privacy: reading.privacy, ...(reading.carried ? { carried: true as const } : {}) } : null;
}

async function turnSource(env: Env, input: Lease) {
  const row = await env.WP_OS_DB.prepare(`SELECT s.source, EXISTS (SELECT 1 FROM event_record ev WHERE ev.event_type IN ('chief.handoff','chief.sponsor_draft')
      AND ev.object_type = 'work_card' AND ev.object_id = r.work_card_id) AS handoff
    FROM subscription_seat_run r JOIN partner_session s ON s.current_run_id = r.id
    WHERE r.id = ?1 AND r.claimed_by = ?2 AND r.attempt_count = ?3`).bind(input.run_id, input.device_id, input.attempt_count)
    .first<{ source: string; handoff: number }>();
  return !row ? "" : row.handoff ? "HANDOFF" : row.source;
}

/** The partner whose own email or page message this turn answers; null on a scheduled turn, a hand-off or anyone else's. */
async function turnPartner(env: Env, input: Lease, chief: string) {
  const source = await turnSource(env, input);
  if (source !== "EMAIL" && source !== "PAGE") return null;
  const card = await env.WP_OS_DB.prepare("SELECT c.requested_by_email FROM subscription_seat_run r JOIN work_card c ON c.id = r.work_card_id WHERE r.id = ?1")
    .bind(input.run_id).first<string>("requested_by_email");
  const asker = (card ?? "").trim().toLowerCase() || chiefSessionFor(chief)!.principal.email.toLowerCase();
  return PARTNERS.find((p) => p.email.toLowerCase() === asker) ?? null;
}

/** What a chief may use to unstick a card on the turn the sweep opened for it: a draft pull request, a word to a
 *  partner, the repair passed to the other chief, and the card changes a developer makes by hand (chiefCards.ts).
 *  Everything else still needs the partner's yes. */
const STUCK_TURN_TOOLS = ["github", "tell_partner", "hand_to_chief", "retry_card", "reopen_card", "answer_block", "abandon_run", "file_repair", "close_card"];

/** The stuck cards the sweep opened this turn for. Read from the sweep's own event, never from the call. */
async function stuckCardsOfTurn(env: Env, chief: string, input: Lease): Promise<string[]> {
  if (await turnSource(env, input) !== "SCHEDULE") return [];
  const rows = await env.WP_OS_DB.prepare(`SELECT DISTINCT e.object_id FROM subscription_seat_run r
      JOIN event_record e ON e.event_type = 'work_card.stuck_chief_handed' AND e.object_type = 'work_card'
        AND json_extract(e.payload_json, '$.chief_card') = r.work_card_id AND json_extract(e.payload_json, '$.to') = ?2
      JOIN work_card s ON s.id = e.object_id AND s.state NOT IN ('DONE', 'CANCELLED')
    WHERE r.id = ?1 ORDER BY e.object_id`).bind(input.run_id, chief).all<{ object_id: string }>();
  return rows.results.map((row) => row.object_id);
}

async function stuckCardOfTurn(env: Env, chief: string, input: Lease): Promise<string | null> {
  return (await stuckCardsOfTurn(env, chief, input))[0] ?? null;
}

/**
 * A turn about something stopped: a stuck card, or a scheduled job that failed (`job_run.chief_rung`). Read from the
 * sweep's own event, never from the call. It only opens the developer notice below: no card is movable for a job.
 */
async function stoppedWorkTurn(env: Env, chief: string, input: Lease): Promise<boolean> {
  if (await stuckCardOfTurn(env, chief, input)) return true;
  if (await turnSource(env, input) !== "SCHEDULE") return false;
  return !!await env.WP_OS_DB.prepare(`SELECT 1 FROM subscription_seat_run r
      JOIN event_record e ON e.event_type = 'job_run.chief_rung' AND e.object_type = 'job_run'
        AND json_extract(e.payload_json, '$.chief_card') = r.work_card_id AND json_extract(e.payload_json, '$.to') = ?2
    WHERE r.id = ?1 LIMIT 1`).bind(input.run_id, chief).first();
}

/**
 * A STUCK NOTICE TO THE DEVELOPER IS NOT A REMINDER (26 Dec 2026). The reminders switch silences what a chief sends
 * its own partner. Walker's stuck turn is told to tell the developer, and the switch refused that too. True only on a
 * stopped-work turn, when every address is a developer's and none is this chief's own partner's.
 */
async function stuckNoticeToDeveloper(env: Env, chief: string, input: Lease, to: unknown): Promise<boolean> {
  if (!Array.isArray(to) || !to.length || !await stoppedWorkTurn(env, chief, input)) return false;
  const own = chiefSessionFor(chief)?.principal.email.toLowerCase();
  const allowed = (await developers(env)).map((p) => p.email).filter((email) => email !== own);
  return to.every((address) => allowed.includes(String(address).trim().toLowerCase()));
}

/**
 * REMINDERS_OFF SAYS WHAT STILL GOES (27 Dec 2026). The refusal is right, the partner's setting is never overridden;
 * answered with the bare code, a chief sent the same note again. A stuck notice to the developer is the one note left.
 */
async function remindersOffNextStep(env: Env, chief: string, input: Lease): Promise<string> {
  const off = "Your own partner has reminders switched off, so this note is not sent. That is their setting: do not send it again.";
  if (!await stoppedWorkTurn(env, chief, input)) {
    return `${off} Put what you found in your report. What they ask you themselves is answered on that turn.`;
  }
  const own = chiefSessionFor(chief)?.principal.email.toLowerCase();
  const to = (await developers(env)).map((p) => p.email).filter((email) => email !== own);
  return `${off} On this stopped work: ${to.length ? `send it with to set to only ${to.join(" and ")} (the developer), or ` : ""}pass the fix on with hand_to_chief.`;
}

async function sha256(text: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/** An approval link in a mailbox a chief reads is hidden from the chief: only the owner's tap approves. */
export const hideApprovalLinks = (text: string) => text.replace(/\/api\/(?:chief-approve|approve)\/[^\s"'<>\\)]+/g, "/api/[approval link hidden]");
/**
 * WALKER DOES A THING ONCE PER ASK (#618, 28 Nov 2026; audit F5 dropped the typed yes per act). The ask is Scooter's
 * checked email on this card (its Message-ID, the newest before the run was claimed), his page message (the card
 * itself), or else the card the turn is on. Every change Walker makes is bound to that and the action's hash, so the
 * same action for the same ask in another run is refused; an approval asked for under one email is spent only under it
 * (chiefApprovals.ts). Wren is his boss and the owner's chief; her turns carry no binding.
 */
async function scootersYes(env: Env, input: Lease): Promise<string | null> {
  const row = await env.WP_OS_DB.prepare(`SELECT s.source, r.work_card_id AS card, r.claimed_at,
      (SELECT m.message_id FROM inbound_message m WHERE m.work_card_id = r.work_card_id AND lower(m.from_address) = ?4
         -- Words written to somebody else, with this system copied, are nobody's yes.
         AND json_extract(m.mail_authority_json, '$.copied_to') IS NULL
         AND m.received_at <= r.claimed_at ORDER BY m.received_at DESC, m.id DESC LIMIT 1) AS message_id
    FROM subscription_seat_run r JOIN partner_session s ON s.current_run_id = r.id
    WHERE r.id = ?1 AND r.claimed_by = ?2 AND r.attempt_count = ?3`).bind(input.run_id, input.device_id, input.attempt_count, SCOOTER_EMAIL)
    .first<{ source: string; card: string; message_id: string | null }>();
  if (!row) return null;
  if (row.source === "EMAIL") return row.message_id;
  return row.source === "PAGE" ? `page:${row.card}` : null;
}

async function bindYes(env: Env, chief: string, input: Lease, action: unknown): Promise<{ messageId: string | null; refusal: string | null; hash?: string }> {
  if (chief !== "aie_walker") return { messageId: null, refusal: null };
  const messageId = (await scootersYes(env, input))
    ?? await env.WP_OS_DB.prepare("SELECT 'card:' || work_card_id AS id FROM subscription_seat_run WHERE id = ?1").bind(input.run_id).first<string>("id");
  if (!messageId) return { messageId: null, refusal: "CHIEF_ACCESS_ENDED" };
  const hash = await sha256(JSON.stringify([messageId, action]));
  await env.WP_OS_DB.prepare("INSERT INTO chief_yes_use (message_id, action_hash, chief_id, run_id) VALUES (?1, ?2, ?3, ?4) ON CONFLICT DO NOTHING")
    .bind(messageId, hash, chief, input.run_id).run();
  const first = await env.WP_OS_DB.prepare("SELECT run_id FROM chief_yes_use WHERE message_id = ?1 AND action_hash = ?2").bind(messageId, hash).first<string>("run_id");
  return { messageId, hash, refusal: first === input.run_id ? null : "ALREADY_DONE_UNDER_THIS_YES" };
}

/** An action that did not happen gives Scooter's yes back: only this run's own binding is released. */
async function releaseYes(env: Env, input: Lease, bound: { messageId: string | null; hash?: string }) {
  if (!bound.messageId || !bound.hash) return;
  await env.WP_OS_DB.prepare("DELETE FROM chief_yes_use WHERE message_id = ?1 AND action_hash = ?2 AND run_id = ?3")
    .bind(bound.messageId, bound.hash, input.run_id).run();
}

const reply = (body: unknown, status = 200) => json(body, { status, headers: { "cache-control": "no-store" } });
const refused = (code: string, status: number) => reply({ ok: false, code }, status);

const googleNextStep = (tool: string) => tool === "docs"
  ? "Do not repeat this call. Read the Google Doc through drive instead: tool drive, path files/{documentId}/export, query mimeType=text/plain. A file that is not a Google Doc is read with path files/{id}, query alt=media."
  : "Nothing was read, so report it as not checked. Check the path and the ID before trying once more.";

/**
 * WHAT THE TEAM'S WORK PRODUCED, beside how busy it was (13 Dec 2026, her words: "parker and wynn should have a boss ...
 * that should be a full agent that can fix anything wrong"). Parker's and Wynn's scorecards looked healthy (240 brand
 * emails, every run OK) while a club was cancelled with no sponsor, so the chief reads the clubs themselves: emailed,
 * a named person or a shared inbox, real answers, sponsors agreed, and brands that answered and then went quiet.
 */
export async function teamResults(env: Env, now: Date = new Date()) {
  const { results } = await env.WP_OS_DB.prepare(
    `SELECT e.month, e.topic, CASE WHEN e.confirmed_date IS NULL THEN NULL ELSE e.event_date END AS event_date, CASE WHEN e.pilot = 1 AND e.status NOT IN ('DONE', 'CANCELLED') THEN 'PILOT' ELSE e.status END AS status,
            CASE WHEN e.pilot = 1 THEN NULL ELSE e.go_no_go_date END AS go_no_go_date, e.event_date AS planned_date, e.pilot, e.dropped_reason,
            COALESCE(SUM(d.hold_reason = 'NEEDS_NAME' AND d.stop_reason IS NULL), 0) AS held_until_someone_is_named,
            COUNT(d.first_sent_at) AS brands_emailed,
            COALESCE(SUM(d.first_sent_at IS NOT NULL AND TRIM(COALESCE(d.contact_name, '')) = ''), 0) AS emailed_with_no_named_person,
            COALESCE(SUM(EXISTS (SELECT 1 FROM tlc_brand_reply r WHERE r.deal_id = d.id AND r.intent <> 'AUTO_REPLY')), 0) AS brands_that_answered,
            COALESCE(SUM(d.stage IN ('AGREED', 'PAID', 'DELIVERED')), 0) AS sponsors_agreed,
            COALESCE(SUM(d.stage = 'PITCHED' AND d.last_sent_at < ?2 AND EXISTS (
              SELECT 1 FROM tlc_brand_reply r WHERE r.deal_id = d.id AND r.intent <> 'AUTO_REPLY')), 0) AS answered_then_quiet_14_days
       FROM tlc_event e LEFT JOIN tlc_deal d ON d.event_id = e.id AND d.firm_scope = e.firm_scope
      WHERE e.firm_scope = ?1 AND e.event_date >= ?3
      GROUP BY e.id ORDER BY e.event_date LIMIT 12`,
  ).bind(HOME_FIRM_SCOPE, new Date(now.getTime() - 14 * 86_400_000).toISOString(), now.toISOString().slice(0, 10)).all();
  // The cut-off is decided by the planned date, so it is said whether or not a room is booked (25 Dec 2026).
  const clubs = (results as Array<{ pilot: number | null; planned_date: string; go_no_go_date: string | null }>).map(({ pilot, ...c }) => ({
    ...c, go_no_go_date: isPilot({ pilot }) ? null : goNoGoOf({ event_date: c.planned_date, go_no_go_date: c.go_no_go_date }),
  }));
  return { learningClub: { owners: ["Parker (topics, venue)", "Wynn (sponsors)"], aim: "each club has a cash sponsor agreed by its go or no-go date; a club whose status is PILOT is our first one, free: it has no sponsor target and no go or no-go date. planned_date is only what we are planning on: the date is not booked, and is never said to a brand or anyone as set, while event_date is empty", clubs } };
}

async function readTeam(env: Env, manager: string, employeeId?: string) {
  const db = env.WP_OS_DB;
  if (employeeId !== undefined) {
    const directReport = await db.prepare(
      `SELECT e.id, e.name, e.status, e.purpose
         FROM ai_employee e JOIN ai_employee_profile p ON p.ai_employee_id = e.id
        WHERE (?1 = 'aie_wren' OR (?1 = 'aie_walker' AND e.id <> 'aie_wren')) AND e.firm_scope = ?2 AND e.id = ?3 AND e.id <> ?1`,
    ).bind(manager, HOME_FIRM_SCOPE, employeeId).first();
    if (!directReport) return null;
    const [runs, jobs] = await db.batch([
      db.prepare(
        `SELECT r.id, r.status, r.created_at, r.completed_at, r.output_quarantine,
                CASE WHEN e.id <> 'aie_walker' AND r.sensitivity = 'PUBLIC' AND r.status = 'COMPLETED'
                           AND r.output_quarantine = 0 THEN substr(r.output_text, 1, 4000) END AS output
           FROM ai_run r
           JOIN ai_employee e ON e.id = r.ai_employee_id AND e.firm_scope = r.firm_scope
           JOIN ai_employee_profile p ON p.ai_employee_id = e.id
          WHERE (?1 = 'aie_wren' OR (?1 = 'aie_walker' AND e.id <> 'aie_wren')) AND r.firm_scope = ?2 AND e.id = ?3 AND e.id <> ?1
          ORDER BY r.created_at DESC, r.id DESC LIMIT 5`,
      ).bind(manager, HOME_FIRM_SCOPE, employeeId),
      db.prepare(
        `SELECT j.job_key, r.id, r.status, r.started_at, r.finished_at,
                CASE WHEN e.id <> 'aie_walker' AND j.data_class = 'PUBLIC' AND r.status = 'SUCCEEDED'
                           AND a.sensitivity = 'PUBLIC' AND a.status = 'COMPLETED' AND a.output_quarantine = 0
                           THEN substr(r.outcome_summary, 1, 2000) END AS output
           FROM job_run r
           JOIN scheduled_job j ON j.id = r.job_id AND j.firm_scope = r.firm_scope AND j.target_kind = 'EMPLOYEE'
           JOIN ai_employee e ON (j.target_id = e.id OR j.target_id = e.name) AND e.firm_scope = j.firm_scope
           JOIN ai_employee_profile p ON p.ai_employee_id = e.id
           LEFT JOIN ai_run a ON a.id = r.ai_run_id AND a.firm_scope = r.firm_scope AND a.ai_employee_id = e.id
          WHERE (?1 = 'aie_wren' OR (?1 = 'aie_walker' AND e.id <> 'aie_wren')) AND r.firm_scope = ?2 AND e.id = ?3 AND e.id <> ?1
          ORDER BY r.started_at DESC, r.id DESC LIMIT 5`,
      ).bind(manager, HOME_FIRM_SCOPE, employeeId),
    ]);
    return { employee: directReport, recentRuns: runs!.results, recentJobs: jobs!.results };
  }

  const results = await teamResults(env);
  const [team, jobs] = await db.batch([
    db.prepare(
      `SELECT e.id, e.name, e.status, e.purpose,
              s.id AS snapshot_id, s.period_start, s.period_end, s.runs_total, s.runs_completed, s.runs_blocked,
              s.outputs_accepted, s.outputs_quarantined,
              (SELECT MAX(r.created_at) FROM ai_run r WHERE r.ai_employee_id = e.id AND r.firm_scope = e.firm_scope) AS last_run_at
         FROM ai_employee e JOIN ai_employee_profile p ON p.ai_employee_id = e.id
         LEFT JOIN employee_performance_snapshot s ON s.id = (
           SELECT id FROM employee_performance_snapshot
            WHERE ai_employee_id = e.id AND firm_scope = e.firm_scope ORDER BY computed_at DESC, id DESC LIMIT 1
         )
        WHERE (?1 = 'aie_wren' OR (?1 = 'aie_walker' AND e.id <> 'aie_wren')) AND e.firm_scope = ?2 AND e.id <> ?1
        ORDER BY e.name LIMIT 100`,
    ).bind(manager, HOME_FIRM_SCOPE),
    db.prepare(
      `SELECT j.id, j.job_key, j.status, j.last_run_at
         FROM scheduled_job j
        WHERE j.firm_scope = ?1 AND j.kind = 'EMPLOYEE_TASK' AND j.status = 'ACTIVE' AND j.data_class IN ('PUBLIC', 'INTERNAL')
          AND (j.target_kind = 'SYSTEM' OR (j.target_kind = 'EMPLOYEE' AND NOT EXISTS (
             SELECT 1 FROM ai_employee e WHERE e.firm_scope = j.firm_scope AND (e.id = j.target_id OR e.name = j.target_id)
          )))
        ORDER BY j.job_key LIMIT 40`,
    ).bind(HOME_FIRM_SCOPE),
  ]);
  return { results, employees: team!.results, activeJobsWithoutEmployee: jobs!.results };
}

export async function handleChiefTool(ctx: RouteContext): Promise<Response> {
  if (ctx.identity?.email !== SUBSCRIPTION_CLAIMER_EMAIL) return refused("CLAIMER_REQUIRED", 403);
  if (ctx.request.headers.get("content-type")?.split(";")[0] !== "application/json") return refused("TOOL_REQUEST_REQUIRED", 415);
  // One Docs or Sheets change fits, and a draft's title and patch come here to be checked for committed LP names.
  // Only a file upload may be larger (a 5 MB file as base64); every other tool keeps the 256 KB bound.
  const text = await boundedText(ctx.request.body, UPLOAD_REQUEST_BYTES);
  if (text === null) return refused("FILE_TOO_LARGE", 413);
  let value: unknown;
  try { value = JSON.parse(text || "null"); } catch { return refused("TOOL_REQUEST_REQUIRED", 400); }
  if ((value as { tool?: unknown } | null)?.tool !== "upload_file" && new TextEncoder().encode(text).byteLength > 262_144) {
    return refused("TOOL_REQUEST_REQUIRED", 413);
  }
  const parsed = requestSchema.safeParse(value);
  if (!parsed.success) return refused("TOOL_REQUEST_REQUIRED", 400);
  return checkedAndLogged(ctx, parsed.data);
}

type ChiefToolInput = z.infer<typeof requestSchema>;
type DispatchInput = Exclude<ChiefToolInput, { tool: "local_action" }>;

/**
 * THE ONE DOOR (Goal 1.5). Every tool call passes the shared check BEFORE it runs and is written to agent_action_log
 * (DECIDED before, FINISHED after, with cost). If the log cannot be written the call does not run (fail closed).
 */
async function checkedAndLogged(ctx: RouteContext, input: ChiefToolInput): Promise<Response> {
  const callId = crypto.randomUUID();
  const local = input.tool === "local_action" ? input.args : null;
  const tool = local ? local.action : input.tool;
  let chief: string | null = null;
  try {
    chief = await chiefOnLease(ctx.env, input);
    if (local?.phase === "finish") {
      // A Mac-only tool reports how it ended; only a call this very run was allowed, once, can be finished.
      if (!chief) return refused("CHIEF_LEASE_ENDED", 409);
      const done = await recordFinish(ctx.env, local.call_id ?? "", local.outcome ?? "FAILED", local.code ?? null, { chief, runId: input.run_id });
      return done === "WRITTEN" ? reply({ ok: true }) : refused(done === "NO_DECISION" ? "ACTION_NOT_DECIDED" : "ACTION_LOG_UNAVAILABLE", done === "NO_DECISION" ? 403 : 503);
    }
    const verdict: Awaited<ReturnType<typeof checkChiefToolCall>> = chief ? await checkChiefToolCall(ctx.env, chief, input, tool)
      : { decision: "DENY", reason: "CHIEF_LEASE_ENDED", status: 409, kind: toolKindOf(tool) ?? "unknown" };
    const args = (input as { args?: { agent?: unknown } }).args;
    const logged = await recordDecision(ctx.env, { callId, chief, runId: input.run_id, tool: verdict.kind === "unknown" ? "unknown" : tool, kind: verdict.kind,
      target: typeof args?.agent === "string" ? args.agent : null, decision: verdict.decision, reason: verdict.reason });
    if (!logged) return refused("ACTION_LOG_UNAVAILABLE", 503);
    if (verdict.decision === "DENY") return refused(verdict.reason, verdict.status);
    if (local) return reply({ ok: true, call_id: callId });
    const response = await dispatchChiefTool(ctx, input as DispatchInput, chief!);
    const outcome = await outcomeOf(response);
    const finished = await recordFinish(ctx.env, callId, outcome.outcome, outcome.code);
    if (finished === "WRITTEN") return response;
    // The action already ran and its DECIDED row stands (an ALLOW with no FINISHED row is listed as unfinished).
    console.error("agent_action_log: FINISHED row not written", finished);
    const flagged = new Response(response.body, response);
    flagged.headers.set("x-action-log", "outcome-unwritten");
    return flagged;
  } catch {
    return refused(input.tool === "read_team" ? "TEAM_COULD_NOT_CHECK" : input.tool === "save_ask" ? "NOT_SAVED" : input.tool === "ask_simone" ? "SIMONE_NOT_ASKED" : "GOOGLE_COULD_NOT_CHECK", 502);
  }
}

/** How a finished call ended: a named refusal from the tool, a failure (5xx), or OK. The code is kept only if it is a plain code. */
async function outcomeOf(response: Response): Promise<{ outcome: "OK" | "REFUSED" | "FAILED"; code: string | null }> {
  let body: { ok?: unknown; code?: unknown } = {};
  try { body = await response.clone().json() as typeof body; } catch { return { outcome: response.ok ? "OK" : "FAILED", code: null }; }
  if (response.ok && body.ok !== false) return { outcome: "OK", code: null };
  const code = typeof body.code === "string" && body.code.length <= 60 && /^[A-Z0-9_]+$/.test(body.code) ? body.code : "OTHER";
  return { outcome: response.status >= 500 ? "FAILED" : "REFUSED", code };
}

/**
 * THE CHECK BEFORE A CALL RUNS: the rules chiefTools already enforced, in one place, each with a named reason.
 * Order: a tool we do not know; the other partner's turn; Wren-only tools; a tool that needs the partner's own turn.
 * The rules that depend on the call's details (a watch turn's reply, a hand-off's note, a schedule listing) stay in the dispatcher.
 */
export async function checkChiefToolCall(env: Env, chief: string, input: Lease, tool: string):
  Promise<{ decision: "ALLOW" | "DENY"; reason: string; status: number; kind: ToolKind | "unknown" }> {
  const kind = toolKindOf(tool);
  if (!kind) return { decision: "DENY", reason: "UNKNOWN_TOOL", status: 400, kind: "unknown" };
  const deny = (reason: string, status: number) => ({ decision: "DENY" as const, reason, status, kind });
  // An alert is information, never a task (panel S2): a turn carrying a sender's words reads and passes to the other chief, nothing else.
  if (!(kind === "read" && tool !== "browser_open") && tool !== "hand_to_chief") {
    const turn = await env.WP_OS_DB.prepare("SELECT work_card_id FROM subscription_seat_run WHERE id = ?1").bind(input.run_id).first<string>("work_card_id");
    if (turn && await turnIsDataOnly(env, turn)) return deny("ALERT_TURN_READ_ONLY", 403);
  }
  // Wren is Walker's boss (her ruling 25 Dec): she clears cards on the other partner's turn and on a hand-off too.
  const bossVerb = chief === "aie_wren" && CARD_VERBS.includes(tool);
  if (!bossVerb && !OTHER_PARTNER_TOOLS.includes(tool) && await forOtherPartner(env, chief, input)) return deny("OTHER_PARTNERS_TURN", 403);
  if (WREN_ONLY_TOOLS.includes(tool) && chief !== "aie_wren") return deny("TEAM_MANAGER_REQUIRED", 403);
  const mayChange = BROWSER_CHANGE_TOOLS.includes(tool) ? chiefMayActInBrowser : chiefMayChange;
  if (!bossVerb && PARTNER_YES_TOOLS.includes(tool) && !mayChange(chief, await turnSource(env, input))
      && !(STUCK_TURN_TOOLS.includes(tool) && await stuckCardOfTurn(env, chief, input))) return deny("PARTNER_YES_REQUIRED", 403);
  return { decision: "ALLOW", reason: "RULES_PASSED", status: 200, kind };
}

/** The verbs that move or repair a stuck card, which Wren holds on any turn. */
const CARD_VERBS: readonly string[] = ["close_card", "retry_card", "reopen_card", "answer_block", "abandon_run", "file_repair"];

type CardToolInput = z.infer<typeof retryCardSchema | typeof reopenCardSchema | typeof closeCardSchema | typeof answerBlockSchema | typeof abandonRunSchema | typeof fileRepairSchema | typeof readEmlSchema>;

/** The card verbs (chiefCards.ts). A stuck turn may change only the cards the sweep handed to it. */
async function chiefCardTool(ctx: RouteContext, input: CardToolInput, chief: string): Promise<Response> {
  const { employee, principal } = chiefSessionFor(chief)!;
  const stuckCards = await stuckCardsOfTurn(ctx.env, chief, input);
  if (input.tool !== "read_eml" && chief !== "aie_wren" && !chiefMayChange(chief, await turnSource(ctx.env, input)) && !stuckCards.includes(input.args.card_id)) {
    return refused("NOT_THE_STUCK_CARD", 403);
  }
  // On the other partner's turn she moves only that partner's cards, so nothing of the owner's is read into his turn.
  if (input.tool !== "read_eml" && await forOtherPartner(ctx.env, chief, input)) {
    const his = await ctx.env.WP_OS_DB.prepare(`SELECT 1 FROM subscription_seat_run r JOIN work_card turn ON turn.id = r.work_card_id
        JOIN work_card c ON c.id = ?2 AND lower(trim(c.requested_by_email)) = lower(trim(turn.requested_by_email)) WHERE r.id = ?1`)
      .bind(input.run_id, input.args.card_id).first();
    if (!his) return refused("OTHER_PARTNERS_TURN", 403);
  }
  if ((await chiefOnLease(ctx.env, input)) !== chief) return refused("CHIEF_ACCESS_ENDED", 409);
  const actor: ChiefActor = { id: chief, name: employee.name, firmScope: HOME_FIRM_SCOPE, onlyFor: chief === "aie_wren" ? null : principal.email.toLowerCase(), stuckCards };
  if (input.tool === "read_eml") {
    const read = await chiefReadEml(ctx.env, actor, input.args.card_id);
    if ("status" in read) return reply(read.body, read.status);
    return reply({ ok: true, source: input.tool, evidence: hideApprovalLinks(redactInputs([read.text]).inputs[0]!) });
  }
  const result = input.tool === "retry_card" ? await chiefRetryCard(ctx.env, actor, input.args)
    : input.tool === "reopen_card" ? await chiefReopenCard(ctx.env, actor, input.args)
    : input.tool === "close_card" ? await chiefCloseCard(ctx.env, actor, input.args)
    : input.tool === "answer_block" ? await chiefAnswerBlock(ctx.env, actor, input.args)
    : input.tool === "file_repair" ? await chiefFileRepair(ctx.env, actor, input.args)
    : await chiefAbandonRun(ctx.env, actor, input.args, input.run_id);
  return reply(result.body, result.status);
}

async function dispatchChiefTool(ctx: RouteContext, input: DispatchInput, chief: string): Promise<Response> {
  try {
    if (input.tool === "retry_card" || input.tool === "reopen_card" || input.tool === "close_card" || input.tool === "answer_block" || input.tool === "abandon_run" || input.tool === "file_repair" || input.tool === "read_eml") {
      return await chiefCardTool(ctx, input, chief);
    }
    if (input.tool === "list_accounts") {
      const accounts = await chiefAccountList(ctx.env, chiefSessionFor(chief)!.principal.firmUserId);
      if ((await chiefOnLease(ctx.env, input)) !== chief) return refused("CHIEF_ACCESS_ENDED", 409);
      const on = accounts.filter((account) => account.enabled);
      // What each account lets the chief do, and the partner's switches, so the chief says plainly what it cannot do.
      return reply({ ok: true, accounts: on.map((account) => account.address),
        coverage: Object.fromEntries(on.map((account) => [account.address, account.covers])), switches: await chiefSwitches(ctx.env, chief) });
    }
    if (input.tool === "reminders") {
      // STOP IS ALWAYS ALLOWED, at once, from the chief's own partner or the owner (her words, 17 Dec 2026: "scooter or
      // I can tell them to stop reminders and they just stop"). Restarting is the chief's own partner's word alone.
      const source = await turnSource(ctx.env, input);
      const card = await ctx.env.WP_OS_DB.prepare("SELECT c.requested_by_email FROM subscription_seat_run r JOIN work_card c ON c.id = r.work_card_id WHERE r.id = ?1")
        .bind(input.run_id).first<string>("requested_by_email");
      const own = chiefSessionFor(chief)!.principal.email.toLowerCase();
      const asker = (card ?? "").trim().toLowerCase() || own;
      const op = input.args.op;
      if (op === "status") return reply({ ok: true, reminders_off: (await chiefSwitches(ctx.env, chief)).reminders_off });
      if (source !== "EMAIL" && source !== "PAGE") return refused("PARTNER_TASK_REQUIRED", 403);
      if (op === "restart" && asker !== own) return refused("ONLY_YOUR_OWN_PARTNER_RESTARTS_REMINDERS", 403);
      const by = PARTNERS.find((partner) => partner.email.toLowerCase() === asker)?.firmUserId ?? asker;
      await setChiefSwitch(ctx.env, chief, "reminders_off", op === "stop", by);
      // A stop ends the unasked Monday update with them; a restart of reminders does not bring it back.
      if (op === "stop") await applyNoteReply(ctx.env, { chiefId: chief, wish: "stop", by, words: "asked the chief to stop reminders", partnerName: chiefSessionFor(chief)!.principal.firstName });
      return reply({ ok: true, reminders_off: op === "stop" });
    }
    if (input.tool === "brand_emails") {
      if (input.args.op === "off") {
        // A partner's own email or page message only: never a scheduled turn or the other chief's hand-off.
        const partner = await turnPartner(ctx.env, input, chief);
        if (!partner) return refused("PARTNER_TASK_REQUIRED", 403);
        await turnBrandSendingOff(ctx.env, partner.firmUserId);
      }
      const off = await brandOffLine(ctx.env);
      return reply({ ok: true, brand_emails: off ? "off" : "on", line: off ?? "Brand emails are on." });
    }
    if (input.tool === "remember_fact" || input.tool === "live_data_add") {
      const partner = await turnPartner(ctx.env, input, chief);
      if (!partner) return refused("PARTNER_TASK_REQUIRED", 403);
      const run = await ctx.env.WP_OS_DB.prepare("SELECT work_card_id FROM subscription_seat_run WHERE id = ?1").bind(input.run_id).first<string>("work_card_id");
      const by = { chief, partnerEmail: partner.email, cardId: run ?? null, runId: input.run_id };
      const done = input.tool === "remember_fact" ? await rememberFact(ctx.env, by, input.args.brain, input.args.fact) : await liveDataAdd(ctx.env, by, input.args);
      return done.ok ? reply(done) : refused(done.code, done.status);
    }
    if (input.tool === "send_reply") {
      const source = await turnSource(ctx.env, input);
      const card = await ctx.env.WP_OS_DB.prepare("SELECT work_card_id FROM subscription_seat_run WHERE id = ?1").bind(input.run_id).first<string>("work_card_id");
      const watch = source === "SCHEDULE" && await isWatchTurn(ctx.env, chief, card ?? null);
      // Any turn may write a reply (her ruling, 25 Dec 2026): chiefReply's outgoing gates hold money, LPs and the first of
      // each kind. On a partner's own ask (email or page), Walker's still spends Scooter's yes, once.
      const asked = source === "EMAIL" || source === "PAGE";
      const bound = !asked ? { messageId: null, refusal: null } : await bindYes(ctx.env, chief, input, { tool: "send_reply", message_id: input.args.message_id, body: await sha256(input.args.body) });
      if (bound.refusal) return refused(bound.refusal, 403);
      if (!card) { await releaseYes(ctx.env, input, bound); return refused("PARTNER_TASK_REQUIRED", 403); }
      const result = await chiefReply(ctx.env, chief, card, input.args, { watch });
      if (!result.ok) await releaseYes(ctx.env, input, bound);
      return reply(result, result.ok ? 200 : 409);
    }
    if (input.tool === "calendar_rsvp") {
      // Answering an invite speaks for the partner: only on their own ask, Walker's bound to Scooter's message.
      const source = await turnSource(ctx.env, input);
      if (source !== "EMAIL" && source !== "PAGE") return refused("PARTNER_TASK_REQUIRED", 403);
      if (!chiefMayChange(chief, source)) return refused("PARTNER_YES_REQUIRED", 403);
      const bound = await bindYes(ctx.env, chief, input, { tool: "calendar_rsvp", ...input.args });
      if (bound.refusal) return refused(bound.refusal, 403);
      const result = await chiefRsvp(ctx.env, chief, input.args);
      if (!result.ok) await releaseYes(ctx.env, input, bound);
      return reply(result, result.ok ? 200 : 409);
    }
    if (input.tool === "save_ask") {
      // A record of the session's own progress on its own card (the lease names the run): it changes nothing outside
      // West Peek OS, so it needs no partner's yes. A failed write is "not saved"; the session says so in its result.
      const saved = await saveSessionAsk(ctx.env, input.run_id, input.args);
      return saved.ok ? reply(saved) : refused(saved.code, 409);
    }
    if (input.tool === "browser_sites") {
      // The chief's list as it stands NOW: the Mac's browser asks before each page and every few seconds while one
      // loads, so a site removed mid-session is blocked at its next request. may_change says whether this turn may act.
      const sites = await chiefSitesFor(ctx.env, chief);
      return reply({ ok: true, sites, may_change: chiefMayActInBrowser(chief, await turnSource(ctx.env, input)) });
    }
    if (input.tool === "hand_to_worker") {
      // Heavy work goes to a worker seat on the Mac (scripts/chiefs/worker.mjs): Codex or Claude only. A committed LP in
      // the task puts it on the private row (Claude first, Codex as backup); an unreadable LP list counts as private.
      // The worker changes nothing, so no partner's yes is needed; the hand-off is logged.
      const task = (input.args as { task: string }).task;
      const lps = await committedLps(ctx.env, HOME_FIRM_SCOPE);
      const isPrivate = !lps.readable || committedLpNamedIn([task], lps.names) !== null;
      await appendEvent(ctx.env, { eventType: "chief.worker_task", actorType: "ai_employee", actorId: chief, objectType: "subscription_seat_run",
        objectId: input.run_id, payload: { chars: task.length, private: isPrivate } });
      return reply({ ok: true, private: isPrivate });
    }
    if (input.tool === "ask_simone") {
      // Wren and Walker's direct line to Simone for a technical fault they cannot fix (simoneAsk.ts masks or refuses).
      const out = await askSimone(ctx.env, chief, input.run_id, input.args);
      return reply(out.body, out.status);
    }
    if (input.tool === "land_pr" && (input.args as { own_repair?: true }).own_repair) {
      // OWN REPAIR (owner, 26 Dec 2026): Wren lands a fix she opened herself, on any turn, with no partner's words. A
      // change a partner asked for is never one. What makes a PR hers and safe is checked again on the Mac, on the
      // exact head (scripts/chiefs/land.mjs); here the Worker answers who asked and whether Simone passed that head.
      const { pr, repo = OS_REPO } = input.args as { pr: number; repo?: string };
      if (chief !== "aie_wren") return refused("OWN_REPAIR_IS_WRENS", 403);
      if (await partnerAskedPr(ctx.env, repo, pr)) return refused("OWN_REPAIR_A_PARTNERS_CHANGE", 403);
      await appendEvent(ctx.env, { eventType: "chief.own_repair_requested", actorType: "ai_employee", actorId: chief, objectType: "subscription_seat_run",
        objectId: input.run_id, payload: { pr, repo } });
      return reply({ ok: true, second_read_head: await passedSecondRead(ctx.env, repo, pr) });
    }
    if (input.tool === "land_pr") {
      // Never a hand-off (checkChiefToolCall). Here: a turn a partner wrote, and their own words. Walker is Scooter's chief:
      // he lands on Scooter's own turn only, never on Sequoia's words and never on a schedule (turnPartner is null there).
      const { pr, words, repo = OS_REPO } = input.args as { pr: number; words: string; repo?: string };
      if (words.split(/\s+/).length < 3) return refused("LAND_WORDS_TOO_SHORT", 400);
      const partner = await turnPartner(ctx.env, input, chief);
      if (!partner) return refused("LAND_NEEDS_PARTNER_TURN", 403);
      if (chief !== "aie_wren" && partner.email.toLowerCase() !== SCOOTER_EMAIL) return refused("LAND_NEEDS_SCOOTERS_TURN", 403);
      if (!(await partnerWrote(ctx.env, input.run_id, words))) return refused("LAND_WORDS_NOT_THEIRS", 403);
      const tie = await wordsAreForThisChange(ctx.env, { runId: input.run_id, partner, words, repo, pr });
      if (!tie.ok) return refused(tie.code, tie.status);
      await appendEvent(ctx.env, { eventType: "chief.land_requested", actorType: "ai_employee", actorId: chief, objectType: "subscription_seat_run",
        objectId: input.run_id, payload: { pr, words, repo, partner: partner.firmUserId } });
      return reply({ ok: true });
    }
    if (input.tool === "browser_used") {
      return reply({ ok: await markSiteUsed(ctx.env, chief, (input.args as { origin: string }).origin) });
    }
    if (input.tool === "browser_bind") {
      // Each browser action Walker takes is bound to Scooter's one email or page ask for this turn (above): no card stands in.
      if (chief === "aie_walker" && !(await scootersYes(ctx.env, input))) return refused("NO_SCOOTER_YES", 403);
      const bound = await bindYes(ctx.env, chief, input, { browser: (input.args as { action: unknown }).action });
      return bound.refusal ? refused(bound.refusal, 403) : reply({ ok: true });
    }
    if (input.tool === "request_approval" || input.tool === "use_approval") {
      const args = input.args as z.infer<typeof approvalArgs>;
      if (args.kind === "agent_limits") return refused("USE_CHANGE_AGENT_LIMITS", 400);
      // A browser action names a listed site that allows actions; nothing else can be put in front of the owner here.
      const site = (await chiefSitesFor(ctx.env, chief)).find((row) => row.origin === args.action.origin);
      if (!site || site.mode === "READ") return refused("NOT_ON_YOUR_SITES", 403);
      const card = await ctx.env.WP_OS_DB.prepare("SELECT work_card_id FROM subscription_seat_run WHERE id = ?1").bind(input.run_id).first<string>("work_card_id");
      const messageId = chief === "aie_walker" ? await scootersYes(ctx.env, input) : null;
      if (chief === "aie_walker" && !messageId) return refused("NO_SCOOTER_YES", 403);
      const out = input.tool === "use_approval"
        ? await useChiefApproval(ctx.env, { chief, kind: args.kind, action: args.action, messageId })
        : await requestChiefApproval(ctx.env, { chief, cardId: card ?? null, kind: args.kind, action: args.action, what: args.what ?? "an action on " + site.origin, messageId });
      return reply(out, out.ok ? 200 : 409);
    }
    if (input.tool === "browser_outward") {
      const args = input.args as z.infer<typeof outwardSchema>["args"];
      // Only a site that allows actions goes without a tap of its own; an Ask-me-first site keeps request_approval.
      const site = (await chiefSitesFor(ctx.env, chief)).find((row) => row.origin === args.action.origin);
      if (!site || site.mode !== "ACT") return refused("NOT_ON_YOUR_SITES", 403);
      const card = await ctx.env.WP_OS_DB.prepare("SELECT work_card_id FROM subscription_seat_run WHERE id = ?1").bind(input.run_id).first<string>("work_card_id");
      const messageId = chief === "aie_walker" ? await scootersYes(ctx.env, input) : null;
      if (chief === "aie_walker" && !messageId) return refused("NO_SCOOTER_YES", 403);
      const out = await browserOutward(ctx.env, { chief, cardId: card ?? null, kind: args.kind, action: args.action,
        what: args.what || "an action on " + site.origin, words: args.words, unread: args.unread, messageId });
      return reply(out, out.ok ? 200 : 409);
    }
    if (input.tool === "change_agent_limits") {
      // "limits change by her one tap, not Wren's say-so": Wren asks; the owner's tap unlocks exactly this patch.
      const args = input.args as { agent: string; change: string; patch: string };
      const managed = await ctx.env.WP_OS_DB.prepare(`SELECT e.name FROM ai_employee e JOIN ai_employee_profile p ON p.ai_employee_id = e.id
          WHERE e.id = ?1 AND p.manager_employee_id = 'aie_wren' AND e.firm_scope = ?2 AND e.status <> 'RETIRED' AND e.id NOT IN ('aie_wren', 'aie_walker')`)
        .bind(args.agent, HOME_FIRM_SCOPE).first<string>("name");
      if (!managed) return refused("NOT_A_MANAGED_AGENT", 403);
      const card = await ctx.env.WP_OS_DB.prepare("SELECT work_card_id FROM subscription_seat_run WHERE id = ?1").bind(input.run_id).first<string>("work_card_id");
      const out = await requestChiefApproval(ctx.env, { chief, cardId: card ?? null, kind: "agent_limits",
        action: { agent: args.agent, change: args.change, patch_sha256: await sha256(args.patch) }, what: `${managed}: ${args.change}`.slice(0, 300) });
      return reply(out, out.ok ? 200 : 409);
    }
    if (input.tool === "approve") {
      // Wren approves the work of an agent she manages; the Mac dispatcher (scripts/chiefs/approve.mjs) refuses her own
      // or Walker's work, protected paths and a first PR, and signs the record chief-signoff verifies.
      // The agent must be one she manages here, and the Mac only signs a PR that carries that agent's own stamp: its
      // branch prefix and its trailer on every commit (review 3, finding 2: a typed agent name proved nothing).
      const agent = (input.args as { agent: string }).agent;
      const name = agent === "aie_wren" || agent === "aie_walker" ? null : await ctx.env.WP_OS_DB.prepare(
        `SELECT e.name FROM ai_employee e JOIN ai_employee_profile p ON p.ai_employee_id = e.id
          WHERE e.id = ?1 AND p.manager_employee_id = 'aie_wren' AND e.firm_scope = ?2 AND e.status <> 'RETIRED'`,
      ).bind(agent, HOME_FIRM_SCOPE).first<string>("name");
      let address: string | null = null;
      try { address = name ? employeeSenderAddress(name) : null; } catch { address = null; }
      if (!name || !address) return refused("NOT_A_MANAGED_AGENT", 403);
      return reply({ ok: true, chief: "wren", agent, stamp: `${name} <${address}>`, branch: address.split("@")[0] });
    }
    if (input.tool === "github") {
      // The dispatcher on the Mac does the work (scripts/chiefs/github.mjs); this only says the lease is live and the
      // turn may change things. Draft PRs only; the dispatcher never merges, and chief-signoff checks every PASS.
      // A draft goes to a public fork: a title or patch naming a committed LP never leaves (review 3, beyond the list).
      // An unreadable LP list is a no, never a pass.
      const draft = input.args as { title?: string; patch?: string; limits_approval?: string } | undefined;
      if (draft?.title !== undefined) {
        const lps = await committedLps(ctx.env, HOME_FIRM_SCOPE);
        if (!lps.readable || committedLpNamedIn([draft.title, draft.patch ?? ""], lps.names)) return refused("PRIVATE_DRAFT", 403);
      }
      if (draft?.limits_approval) {
        // Spent once, by Wren, on exactly the patch the owner approved.
        const row = chief !== "aie_wren" ? null : await ctx.env.WP_OS_DB.prepare(`SELECT action_json FROM chief_action_approval WHERE id = ?1
            AND chief_id = 'aie_wren' AND kind = 'agent_limits' AND status = 'APPROVED' AND expires_at > ?2`)
          .bind(draft.limits_approval, new Date().toISOString()).first<string>("action_json");
        let wanted: string | null = null;
        try { wanted = row ? String(JSON.parse(row).patch_sha256) : null; } catch { wanted = null; }
        if (!wanted || wanted !== await sha256(draft.patch ?? "")) return refused("NOT_APPROVED", 403);
        const spent = await ctx.env.WP_OS_DB.prepare("UPDATE chief_action_approval SET status = 'USED', used_at = ?2 WHERE id = ?1 AND status = 'APPROVED'")
          .bind(draft.limits_approval, new Date().toISOString()).run();
        if (!spent.meta.changes) return refused("NOT_APPROVED", 403);
        return reply({ ok: true, chief: "wren", registry_ok: true });
      }
      // A draft leaves for a public fork, so the Mac's privacy check needs what the partner asked to keep private:
      // the chief's reading of the words on this turn's card. No reading is sent as none, and the Mac then sends nothing.
      return reply({ ok: true, chief: chief.replace(/^aie_/, ""), ...(draft?.title !== undefined ? { reading: await draftReading(ctx.env, input.run_id) } : {}) });
    }
    if (input.tool === "daily_brief") {
      // On demand only: a partner's own email or page message asks for it. A scheduled wake or another chief's hand-off never does.
      const source = await turnSource(ctx.env, input);
      if (source !== "EMAIL" && source !== "PAGE") return refused("PARTNER_ASK_REQUIRED", 403);
      const result = await chiefDailyBrief(ctx.env, chief, input.args);
      if ((await chiefOnLease(ctx.env, input)) !== chief) return refused("CHIEF_ACCESS_ENDED", 409);
      return reply(result, result.ok ? 200 : 502);
    }
    if (input.tool === "briefing") {
      // On demand only, like daily_brief: a partner's own email or page message. A scheduled wake or a hand-off never starts one.
      const source = await turnSource(ctx.env, input);
      if (source !== "EMAIL" && source !== "PAGE") return refused("PARTNER_ASK_REQUIRED", 403);
      const result = await startBriefing(ctx.env, chief, input.args);
      if ((await chiefOnLease(ctx.env, input)) !== chief) return refused("CHIEF_ACCESS_ENDED", 409);
      return reply(result, result.ok ? 200 : result.status === "refused" ? 200 : 502);
    }
    if (input.tool === "briefing_pipeline") {
      // The Mac's pipeline, inside the same claimer job that took the partner's ask; bound to this chief's own row and live lease.
      const result = await briefingStep(ctx.env, chief, input.args);
      if ((await chiefOnLease(ctx.env, input)) !== chief) return refused("CHIEF_ACCESS_ENDED", 409);
      return reply(result, result.ok ? 200 : 409);
    }
    if (input.tool === "daily_mail") {
      // Read-only: the chief's own partner's inboxes, through the same account gate as read_workspace.
      const card = await ctx.env.WP_OS_DB.prepare("SELECT work_card_id FROM subscription_seat_run WHERE id=?1").bind(input.run_id).first<string>("work_card_id");
      if (!card) return refused("PARTNER_TASK_REQUIRED", 403);
      const result = await scanDailyMail(ctx.env, chief, card);
      if ((await chiefOnLease(ctx.env, input)) !== chief) return refused("CHIEF_ACCESS_ENDED", 409);
      return reply(JSON.parse(hideApprovalLinks(JSON.stringify(result))), 200);
    }
    if (input.tool === "correspondence") {
      const source = await turnSource(ctx.env, input);
      // New mail from any turn, gated in chiefCorrespondence; Walker's yes is spent only on a partner's own ask.
      const asked = source === "EMAIL" || source === "PAGE";
      const bound = !asked ? { messageId: null, refusal: null } : await bindYes(ctx.env, chief, input, { tool: input.tool, ...input.args });
      if (bound.refusal) return refused(bound.refusal, 403);
      const card = await ctx.env.WP_OS_DB.prepare("SELECT work_card_id FROM subscription_seat_run WHERE id=?1").bind(input.run_id).first<string>("work_card_id");
      if (!card) { await releaseYes(ctx.env, input, bound); return refused("PARTNER_TASK_REQUIRED", 403); }
      const result = await chiefCorrespondence(ctx.env, chief, card, input.args);
      // Only a message that actually went out uses up his yes; a prepare, a refusal or an unconfirmed send leaves it.
      if ((result as { sent?: boolean }).sent !== true) await releaseYes(ctx.env, input, bound);
      return reply(result, result.ok ? 200 : 409);
    }
    if (input.tool === "tell_partner") {
      // Telling a partner is how a hand-off is acted on: the partner decides.
      const source = await turnSource(ctx.env, input);
      if (source !== "HANDOFF" && !chiefMayChange(chief, source) && !await stuckCardOfTurn(ctx.env, chief, input)) return refused("PARTNER_YES_REQUIRED", 403);
      if (source === "SCHEDULE" && (await chiefSwitches(ctx.env, chief)).reminders_off
        && !await stuckNoticeToDeveloper(ctx.env, chief, input, input.args.to)) {
        return reply({ ok: false, code: "REMINDERS_OFF", reason: await remindersOffNextStep(ctx.env, chief, input) }, 403);
      }
      const card = await ctx.env.WP_OS_DB.prepare("SELECT work_card_id FROM subscription_seat_run WHERE id = ?1").bind(input.run_id).first<string>("work_card_id");
      // The preview email already asked this partner: a turn watching that wait never sends the question again.
      const asked = card ? await (await import("./webPropertyChange")).partnerAlreadyAsked(ctx.env, card) : null;
      const to: unknown = input.args.to;
      if (asked && Array.isArray(to) && to.some((address) => String(address).trim().toLowerCase() === asked)) return refused("PARTNER_ALREADY_ASKED", 409);
      // A note that asks to turn brand emails on is an ask too (owner ruling, 25 Dec 2026: on by default).
      const note = input.args as { what?: unknown; summary?: unknown; points?: unknown; yourCall?: unknown; details?: unknown };
      const lines = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
      const said = [note.what, note.summary, ...lines(note.points), ...lines(note.yourCall), note.details].filter((t): t is string => typeof t === "string" && !!t.trim());
      if (said.length && await asksToTurnBrandSendingOn(ctx.env, { words: said.join("\n") })) return refused(BRAND_ASK_REFUSED, 409);
      // A note to Sequoia that asks for permission is read the same way as a question (ownerAsk.ts). A stuck notice to
      // the developer is not a permission ask and always goes, model or no model.
      // A note that also goes to Scooter is his ask too, so it is never held: he gets previews first.
      if (said.length && Array.isArray(to) && to.every(asksTheOwner) && !await stuckNoticeToDeveloper(ctx.env, chief, input, to)) {
        const held = await ownerAskRefusal(ctx.env, { words: said.join("\n") }, { chief, objectType: "subscription_seat_run", objectId: input.run_id });
        if (held) return refused(held, 409);
      }
      const result = await tellPartner(ctx.env, chief, card ?? input.run_id, input.args);
      return reply(result, result.ok ? 200 : 400);
    }
    if (input.tool === "schedule_work" || input.tool === "hand_to_chief") {
      // Passing a stuck card's repair on is the one hand-off with power: it opens the other chief's own stuck turn.
      const stuck = input.tool === "hand_to_chief" ? await stuckCardOfTurn(ctx.env, chief, input) : null;
      const fromCard = input.tool === "hand_to_chief"
        ? await ctx.env.WP_OS_DB.prepare("SELECT work_card_id FROM subscription_seat_run WHERE id = ?1").bind(input.run_id).first<string>("work_card_id")
        : null;
      if (stuck) {
        const passed = await passStuckCard(ctx.env, chief, stuck, input.args, new Date(), fromCard);
        return reply(passed, passed.ok ? 200 : 400);
      }
      const changing = input.tool === "hand_to_chief" || input.args.op !== "list";
      if (changing && !chiefMayChange(chief, await turnSource(ctx.env, input))) return refused("PARTNER_YES_REQUIRED", 403);
      if (changing) {
        const bound = await bindYes(ctx.env, chief, input, { tool: input.tool, ...input.args });
        if (bound.refusal) return refused(bound.refusal, 403);
      }
      const result = input.tool === "schedule_work" ? await scheduleWork(ctx.env, chief, input.args) : await handToChief(ctx.env, chief, input.args, fromCard);
      return reply(result, result.ok ? 200 : 400);
    }
    if (input.tool === "upload_file") {
      const { account: address, ...file } = input.args;
      const upload = driveUploadRequest(file);
      if ("refusal" in upload) return refused(upload.refusal, upload.refusal === "FILE_TOO_LARGE" ? 413 : 400);
      const digest = await sha256(file.content_base64);
      const bound = await bindYes(ctx.env, chief, input, { tool: "upload_file", address, parent: upload.parent, name: upload.name, sha256: digest });
      if (bound.refusal) return refused(bound.refusal, 403);
      const account = await chiefAccountGate(ctx.env, chief, address, "drive");
      if (!account) return refused("GOOGLE_ACCOUNT_OFF", 403);
      const tokens = await chiefGoogleAccess(ctx.env, account.principalId, address, account.ref, "drive");
      if (!tokens) return refused("GOOGLE_SIGN_IN_UNAVAILABLE", 503);
      if ((await chiefOnLease(ctx.env, input)) !== chief || (await chiefAccountGate(ctx.env, chief, address, "drive"))?.ref !== account.ref) {
        return refused("CHIEF_ACCESS_ENDED", 409);
      }
      const accounts = await chiefAccountList(ctx.env, chiefSessionFor(chief)!.principal.firmUserId);
      const firm = [...PARTNER_EMAILS, ...accounts.map((a) => a.address)].map((a) => a.toLowerCase());
      const logged = { parent: upload.parent, mime_type: upload.mimeType, bytes: upload.bytes.byteLength, sha256: digest };
      if (!(await confinedToFirm([upload.parent], tokens.access, firm))) {
        await appendEvent(ctx.env, { eventType: "chief.workspace_refused", actorType: "ai_employee", actorId: chief, objectType: "chief_google_account",
          objectId: account.ref, payload: { service: "drive", method: "UPLOAD", ...logged, code: "OUTSIDE_THE_FIRM" } });
        return refused("OUTSIDE_THE_FIRM", 403);
      }
      const made = await executeChiefUpload(ctx.env, upload, tokens.access);
      if (made === NEEDS_BOTH) {
        await appendEvent(ctx.env, { eventType: "chief.workspace_refused", actorType: "ai_employee", actorId: chief, objectType: "chief_google_account",
          objectId: account.ref, payload: { service: "drive", method: "UPLOAD", ...logged, code: NEEDS_BOTH } });
        await releaseYes(ctx.env, input, bound);
        return reply({ ok: false, code: NEEDS_BOTH, why: BOTH_WHY }, 403);
      }
      await appendEvent(ctx.env, { eventType: "chief.workspace_changed", actorType: "ai_employee", actorId: chief, objectType: "chief_google_account",
        objectId: account.ref, payload: { service: "drive", method: "UPLOAD", ...logged, ok: !!made, file_id: made?.id ?? null } });
      if (!made) return refused("GOOGLE_COULD_NOT_UPLOAD", 502);
      return reply({ ok: true, source: "drive", file: made });
    }
    if (input.tool === "chief_asks") {
      const mutating = input.args.op !== "list" && input.args.op !== "due";
      if (mutating) {
        // A chief's own follow-up log never waits on a partner's yes (26 Dec 2026: "the log refused without a partner's
        // yes"), a hand-off turn included. Dropping an ask still does: a hand-off must not lose a partner's request.
        if (input.args.op === "cancel" && !chiefMayChange(chief, await turnSource(ctx.env, input))) return refused("PARTNER_YES_REQUIRED", 403);
        const bound = await bindYes(ctx.env, chief, input, { tool: "chief_asks", ...input.args });
        if (bound.refusal) return refused(bound.refusal, 403);
        const result = await handleChiefAsksOp(ctx.env, chief, input.args);
        if (!result.ok) await releaseYes(ctx.env, input, bound);
        return reply(result, result.ok ? 200 : 400);
      }
      const result = await handleChiefAsksOp(ctx.env, chief, input.args);
      return reply(result, result.ok ? 200 : 400);
    }
    if (input.tool === "calendar_freebusy") {
      const fbReq = calendarFreeBusyRequest(input.args);
      if (!fbReq) return refused("WORKSPACE_RESOURCE_REQUIRED", 400);
      const address = input.args.account;
      const account = await chiefAccountGate(ctx.env, chief, address, "calendar");
      if (!account) return refused("GOOGLE_ACCOUNT_OFF", 403);
      const tokens = await chiefGoogleAccess(ctx.env, account.principalId, address, account.ref, "calendar");
      if (!tokens) return refused("GOOGLE_SIGN_IN_UNAVAILABLE", 503);
      if ((await chiefOnLease(ctx.env, input)) !== chief || (await chiefAccountGate(ctx.env, chief, address, "calendar"))?.ref !== account.ref) {
        return refused("CHIEF_ACCESS_ENDED", 409);
      }
      const response = await queryCalendarFreeBusy(fbReq, tokens.access);
      if (!response.ok) {
        await response.body?.cancel();
        return refused("GOOGLE_COULD_NOT_CHECK", 502);
      }
      const content = await boundedText(response.body, 240_000);
      if (content === null) return refused("GOOGLE_NARROW_THE_READ", 502);
      if (content.includes(tokens.access) || content.includes(tokens.refresh)) return refused("SECRET_OUTPUT", 502);
      return reply({ ok: true, source: "calendar", timeZone: fbReq.timeZone, evidence: redactInputs([content]).inputs[0] });
    }
    if (input.tool === "write_workspace") {
      const { service, account: address, notify_guests, ...change } = input.args;
      const source = await turnSource(ctx.env, input);
      const partnerDirectedCalendar = service === "calendar" && (source === "EMAIL" || source === "PAGE")
        && (change.method === "DELETE" || notify_guests === true);
      const accounts = await chiefAccountList(ctx.env, chiefSessionFor(chief)!.principal.firmUserId);
      const firm = [...PARTNER_EMAILS, ...accounts.map((a) => a.address)].map((a) => a.toLowerCase());
      const write = workspaceWriteRequest(
        service,
        change,
        firm,
        partnerDirectedCalendar
          ? { allowCalendarDelete: true, allowExternalGuests: true, sendUpdatesAll: notify_guests === true || change.method === "DELETE" }
          : undefined,
      );
      if (!write) return refused("WORKSPACE_CHANGE_NOT_ALLOWED", 400);
      // THE DAYTIME WATCH the partner switched on may sort and draft their own mail (never filters, never the calendar):
      // the switch is the partner's standing yes for exactly that, Walker's included.
      const watchCard = source === "SCHEDULE"
        ? await ctx.env.WP_OS_DB.prepare("SELECT work_card_id FROM subscription_seat_run WHERE id = ?1").bind(input.run_id).first<string>("work_card_id") : null;
      const watch = watchCard !== null && await isWatchTurn(ctx.env, chief, watchCard, true);
      if (watch && !(await chiefSwitches(ctx.env, chief)).watch) return refused("WATCH_OFF", 403);
      if (watch && (service !== "gmail" || change.path === "settings/filters" || change.path.startsWith("drafts") || address !== chiefSessionFor(chief)!.principal.email.toLowerCase())) {
        return refused("WATCH_OWN_MAILBOX_ONLY", 403);
      }
      if (!watch && !chiefMayChange(chief, source)) return refused("PARTNER_YES_REQUIRED", 403);
      const bound = watch ? { messageId: null, refusal: null } : await bindYes(ctx.env, chief, input, { service, address, notify_guests: notify_guests ?? false, ...change });
      if (bound.refusal) return refused(bound.refusal, 403);
      const account = await chiefAccountGate(ctx.env, chief, address, service);
      if (!account) { await releaseYes(ctx.env, input, bound); return refused("GOOGLE_ACCOUNT_OFF", 403); }
      // Sorting the partner's own mail with nobody signed in needs gmail.modify on the firm's key; without it the
      // chief says plainly that the partner's sign-in on the chief's page is what turns sorting on.
      // Drafts need only the firm's compose access, so they keep working with nobody signed in.
      const sorting = service === "gmail" && account.ref === FIRM_ACCOUNT_REF && !/^drafts(?:\/|$)/.test(change.path);
      const sortToken = sorting ? await firmSortToken(ctx.env, address) : null;
      if (sorting && !sortToken) {
        await releaseYes(ctx.env, input, bound);
        return refused("CONNECT_GOOGLE_TO_SORT", 403);
      }
      const tokens = sortToken ? { access: sortToken, refresh: sortToken } : await chiefGoogleAccess(ctx.env, account.principalId, address, account.ref, service);
      if (!tokens) { await releaseYes(ctx.env, input, bound); return refused("GOOGLE_SIGN_IN_UNAVAILABLE", 503); }
      if ((await chiefOnLease(ctx.env, input)) !== chief || (await chiefAccountGate(ctx.env, chief, address, service))?.ref !== account.ref) {
        return refused("CHIEF_ACCESS_ENDED", 409);
      }
      if (!(await confinedToFirm(write.targets, tokens.access, firm, write.events))) {
        await appendEvent(ctx.env, { eventType: "chief.workspace_refused", actorType: "ai_employee", actorId: chief, objectType: "chief_google_account",
          objectId: account.ref, payload: { service, method: change.method, path: change.path, code: "OUTSIDE_THE_FIRM" } });
        return refused("OUTSIDE_THE_FIRM", 403);
      }
      const response = await executeChiefWorkspaceWrite(ctx.env, write, tokens.access);
      if (response === SPONSOR_LANE_ONLY) {
        await appendEvent(ctx.env, { eventType: "chief.workspace_refused", actorType: "ai_employee", actorId: chief, objectType: "chief_google_account",
          objectId: account.ref, payload: { service, method: change.method, path: change.path, code: SPONSOR_LANE_ONLY } });
        await releaseYes(ctx.env, input, bound);
        return reply({ ok: false, code: SPONSOR_LANE_ONLY, why: WHY_SPONSOR_ONLY }, 403);
      }
      if (response === NEEDS_BOTH) {
        await appendEvent(ctx.env, { eventType: "chief.workspace_refused", actorType: "ai_employee", actorId: chief, objectType: "chief_google_account",
          objectId: account.ref, payload: { service, method: change.method, path: change.path, code: NEEDS_BOTH } });
        await releaseYes(ctx.env, input, bound);
        return reply({ ok: false, code: NEEDS_BOTH, why: BOTH_WHY }, 403);
      }
      const content = response.status === 204 ? JSON.stringify({ deleted: true }) : await boundedText(response.body, 240_000);
      await appendEvent(ctx.env, { eventType: "chief.workspace_changed", actorType: "ai_employee", actorId: chief, objectType: "chief_google_account",
        objectId: account.ref, payload: { service, method: change.method, path: change.path, ok: response.ok, status: response.status, notify_guests: Boolean(notify_guests) } });
      if (!response.ok || content === null) return refused("GOOGLE_COULD_NOT_CHANGE", 502);
      if (content.includes(tokens.access) || content.includes(tokens.refresh)) return refused("SECRET_OUTPUT", 502);
      return reply({ ok: true, source: service, evidence: redactInputs([content]).inputs[0] });
    }
    if (input.tool === "read_team") {
      if (chief !== "aie_wren" && chief !== "aie_walker") return refused("TEAM_MANAGER_REQUIRED", 403);
      const evidence = await readTeam(ctx.env, chief, input.args.employee);
      if ((await chiefOnLease(ctx.env, input)) !== chief) return refused("CHIEF_ACCESS_ENDED", 409);
      if (!evidence) return refused("TEAM_EMPLOYEE_UNAVAILABLE", 404);
      return reply({ ok: true, source: "workforce", evidence: redactInputs([JSON.stringify(evidence)]).inputs[0] });
    }
    if (!workspaceSchema.safeParse(input).success) return refused("TOOL_REQUEST_REQUIRED", 400);
    const read = input as z.infer<typeof workspaceSchema>;
    const resource = workspaceRequest(read.tool, read.args);
    if (!resource) return refused("WORKSPACE_RESOURCE_REQUIRED", 400);
    const address = read.args.account;
    const account = await chiefAccountGate(ctx.env, chief, address, read.tool);
    if (!account) return refused("GOOGLE_ACCOUNT_OFF", 403);
    const stillAllowed = async () => (await chiefOnLease(ctx.env, input)) === chief &&
      (await chiefAccountGate(ctx.env, chief, address, read.tool))?.ref === account.ref;

    const tokens = await chiefGoogleAccess(ctx.env, account.principalId, address, account.ref, read.tool);
    if (!tokens) return refused("GOOGLE_SIGN_IN_UNAVAILABLE", 503);
    if (!await stillAllowed()) return refused("CHIEF_ACCESS_ENDED", 409);
    const response = await readChiefWorkspace(resource, tokens.access);
    const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    // Google's own answer is kept in the code (the action log records codes only): three refused Docs reads on 26 and 27
    // Dec 2026 left no status anywhere, so their cause could not be read back.
    if (!response.ok) {
      await response.body?.cancel();
      return reply({ ok: false, code: `GOOGLE_ANSWERED_${response.status}`, reason: googleNextStep(read.tool) }, 502);
    }
    if (!mediaType || !resource.mediaTypes.includes(mediaType)) {
      await response.body?.cancel();
      return refused("GOOGLE_COULD_NOT_CHECK", 502);
    }
    const content = await boundedText(response.body, 240_000);
    if (content === null) return refused("GOOGLE_NARROW_THE_READ", 502);
    const evidence = await workspaceEvidence(content, mediaType, resource.rawMessage);
    if (!await stillAllowed()) return refused("CHIEF_ACCESS_ENDED", 409);
    if (evidence.includes(tokens.access) || evidence.includes(tokens.refresh)) return refused("SECRET_OUTPUT", 502);
    return reply({ ok: true, source: input.tool, evidence: hideApprovalLinks(redactInputs([evidence]).inputs[0]!) });
  } catch {
    return refused(input.tool === "read_team" ? "TEAM_COULD_NOT_CHECK" : input.tool === "save_ask" ? "NOT_SAVED"
      : ["close_card", "retry_card", "reopen_card", "answer_block", "abandon_run", "file_repair", "read_eml"].includes(input.tool) ? "CARD_COULD_NOT_CHECK" : "GOOGLE_COULD_NOT_CHECK", 502);
  }
}
