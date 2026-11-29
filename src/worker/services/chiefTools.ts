// Copied from: seq23/boss-os src/worker/boss/agents/simoneAccounts.ts @ bcd6d75929056b65f89d42b55be8a44162b2cf3b
import { z } from "zod";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { redactInputs } from "../ai/scrub";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../auth";
import type { Env } from "../env";
import { json, type RouteContext } from "../router";
import { boundedText, confinedToFirm, readChiefWorkspace, workspaceEvidence, workspaceRequest, workspaceWriteRequest, writeChiefWorkspace } from "../effects/chiefGoogleWorkspace";
import { PARTNER_EMAILS } from "../../shared/registry/partners";
import { employeeSenderAddress } from "../../shared/registry/employeeMail";
import { committedLpNamedIn } from "../../shared/ai/contentClass";
import { committedLps } from "../ai/committedLps";
import { appendEvent } from "../events";
import { handToChief, scheduleWork, tellPartner } from "./chiefWork";
import { HOME_FIRM_SCOPE } from "./authorize";
import { chiefAccountGate, chiefAccountList, chiefGoogleAccess } from "./chiefAccounts";
import { OPERATIONS_ENABLED } from "./chiefControls";
import { chiefSitesFor, markSiteUsed } from "./chiefSites";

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
    method: z.enum(["POST", "PATCH", "PUT"]),
    path: z.string().min(1).max(512),
    query: z.record(z.union([scalar, z.array(scalar).max(15)])).optional(),
    body: z.record(z.unknown()).optional(),
  }).strict(),
}).strict();
const workSchema = leaseSchema.extend({ tool: z.enum(["schedule_work", "hand_to_chief", "tell_partner"]), args: z.record(z.unknown()) }).strict();
const githubSchema = leaseSchema.extend({ tool: z.literal("github"),
  args: z.object({ title: z.string().max(300).optional(), patch: z.string().max(220_000).optional() }).strict().optional() }).strict();
const approveSchema = leaseSchema.extend({ tool: z.literal("approve"), args: z.object({ agent: z.string().regex(/^aie_[a-z0-9_]{1,60}$/) }).strict() }).strict();
const browserSitesSchema = leaseSchema.extend({ tool: z.literal("browser_sites"), args: z.object({}).strict().optional() }).strict();
const browserUsedSchema = leaseSchema.extend({ tool: z.literal("browser_used"), args: z.object({ origin: z.string().url().max(300) }).strict() }).strict();
const requestSchema = z.union([workspaceSchema, teamSchema, writeSchema, workSchema, githubSchema, approveSchema, browserSitesSchema, browserUsedSchema,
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
 * WHO MAY CHANGE SOMETHING THIS TURN. Wren works for the owner: her own words, a page message or the schedule the
 * owner set. Walker works for Scooter and changes nothing of Scooter's without Scooter's typed yes in that thread
 * (hard stop 7): only a turn Scooter wrote himself (his checked email or his page message), never a daily wake, a
 * hand-off or anything another agent filed.
 */
export function chiefMayChange(chief: string, source: string): boolean {
  // A hand-off is the other chief's words: information, never a partner's direction (review 3, finding 4).
  if (source === "HANDOFF") return false;
  if (chief === "aie_wren") return true;
  return chief === "aie_walker" && (source === "EMAIL" || source === "PAGE");
}

/** The turn's source; a session the other chief opened with hand_to_chief (its chief.handoff event) is HANDOFF. */
async function turnSource(env: Env, input: Lease) {
  const row = await env.WP_OS_DB.prepare(`SELECT s.source, EXISTS (SELECT 1 FROM event_record ev WHERE ev.event_type = 'chief.handoff'
      AND ev.object_type = 'work_card' AND ev.object_id = r.work_card_id) AS handoff
    FROM subscription_seat_run r JOIN partner_session s ON s.current_run_id = r.id
    WHERE r.id = ?1 AND r.claimed_by = ?2 AND r.attempt_count = ?3`).bind(input.run_id, input.device_id, input.attempt_count)
    .first<{ source: string; handoff: number }>();
  return !row ? "" : row.handoff ? "HANDOFF" : row.source;
}

const reply = (body: unknown, status = 200) => json(body, { status, headers: { "cache-control": "no-store" } });
const refused = (code: string, status: number) => reply({ ok: false, code }, status);

async function readTeam(env: Env, manager: string, employeeId?: string) {
  const db = env.WP_OS_DB;
  if (employeeId !== undefined) {
    const directReport = await db.prepare(
      `SELECT e.id, e.name, e.status, e.purpose
         FROM ai_employee e JOIN ai_employee_profile p ON p.ai_employee_id = e.id
        WHERE p.manager_employee_id = ?1 AND e.firm_scope = ?2 AND e.id = ?3 AND e.id <> ?1`,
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
          WHERE p.manager_employee_id = ?1 AND r.firm_scope = ?2 AND e.id = ?3 AND e.id <> ?1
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
          WHERE p.manager_employee_id = ?1 AND r.firm_scope = ?2 AND e.id = ?3 AND e.id <> ?1
          ORDER BY r.started_at DESC, r.id DESC LIMIT 5`,
      ).bind(manager, HOME_FIRM_SCOPE, employeeId),
    ]);
    return { employee: directReport, recentRuns: runs!.results, recentJobs: jobs!.results };
  }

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
        WHERE p.manager_employee_id = ?1 AND e.firm_scope = ?2 AND e.id <> ?1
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
  return { employees: team!.results, activeJobsWithoutEmployee: jobs!.results };
}

export async function handleChiefTool(ctx: RouteContext): Promise<Response> {
  if (ctx.identity?.email !== SUBSCRIPTION_CLAIMER_EMAIL) return refused("CLAIMER_REQUIRED", 403);
  if (ctx.request.headers.get("content-type")?.split(";")[0] !== "application/json") return refused("TOOL_REQUEST_REQUIRED", 415);
  // One Docs or Sheets change fits, and a draft's title and patch come here to be checked for committed LP names.
  const text = await boundedText(ctx.request.body, 262_144);
  let value: unknown;
  try { value = JSON.parse(text || "null"); } catch { return refused("TOOL_REQUEST_REQUIRED", 400); }
  const parsed = requestSchema.safeParse(value);
  if (!parsed.success) return refused("TOOL_REQUEST_REQUIRED", 400);
  const input = parsed.data;
  try {
    const chief = await chiefOnLease(ctx.env, input);
    if (!chief) return refused("CHIEF_LEASE_ENDED", 409);
    if (input.tool === "list_accounts") {
      const accounts = await chiefAccountList(ctx.env, chiefSessionFor(chief)!.principal.firmUserId);
      if ((await chiefOnLease(ctx.env, input)) !== chief) return refused("CHIEF_ACCESS_ENDED", 409);
      return reply({ ok: true, accounts: accounts.filter((account) => account.enabled).map((account) => account.address) });
    }
    if (input.tool === "browser_sites") {
      // The chief's list as it stands NOW: the Mac's browser asks before each page and every few seconds while one
      // loads, so a site removed mid-session is blocked at its next request. may_change says whether this turn may act.
      const sites = await chiefSitesFor(ctx.env, chief);
      return reply({ ok: true, sites, may_change: chiefMayChange(chief, await turnSource(ctx.env, input)) });
    }
    if (input.tool === "browser_used") {
      return reply({ ok: await markSiteUsed(ctx.env, chief, (input.args as { origin: string }).origin) });
    }
    if (input.tool === "approve") {
      // Wren approves the work of an agent she manages; the Mac dispatcher (scripts/chiefs/approve.mjs) refuses her own
      // or Walker's work, protected paths and a first PR, and signs the record chief-signoff verifies.
      // The agent must be one she manages here, and the Mac only signs a PR that carries that agent's own stamp: its
      // branch prefix and its trailer on every commit (review 3, finding 2: a typed agent name proved nothing).
      if (chief !== "aie_wren") return refused("TEAM_MANAGER_REQUIRED", 403);
      if (!chiefMayChange(chief, await turnSource(ctx.env, input))) return refused("PARTNER_YES_REQUIRED", 403);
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
      if (!chiefMayChange(chief, await turnSource(ctx.env, input))) return refused("PARTNER_YES_REQUIRED", 403);
      // A draft goes to a public fork: a title or patch naming a committed LP never leaves (review 3, beyond the list).
      // An unreadable LP list is a no, never a pass.
      const draft = input.args as { title?: string; patch?: string } | undefined;
      if (draft?.title !== undefined) {
        const lps = await committedLps(ctx.env, HOME_FIRM_SCOPE);
        if (!lps.readable || committedLpNamedIn([draft.title, draft.patch ?? ""], lps.names)) return refused("PRIVATE_DRAFT", 403);
      }
      return reply({ ok: true, chief: chief.replace(/^aie_/, "") });
    }
    if (input.tool === "tell_partner") {
      // Telling a partner is how a hand-off is acted on: the partner decides.
      const source = await turnSource(ctx.env, input);
      if (source !== "HANDOFF" && !chiefMayChange(chief, source)) return refused("PARTNER_YES_REQUIRED", 403);
      const card = await ctx.env.WP_OS_DB.prepare("SELECT work_card_id FROM subscription_seat_run WHERE id = ?1").bind(input.run_id).first<string>("work_card_id");
      const result = await tellPartner(ctx.env, chief, card ?? input.run_id, input.args);
      return reply(result, result.ok ? 200 : 400);
    }
    if (input.tool === "schedule_work" || input.tool === "hand_to_chief") {
      const changing = input.tool === "hand_to_chief" || input.args.op !== "list";
      if (changing && !chiefMayChange(chief, await turnSource(ctx.env, input))) return refused("PARTNER_YES_REQUIRED", 403);
      const result = input.tool === "schedule_work" ? await scheduleWork(ctx.env, chief, input.args) : await handToChief(ctx.env, chief, input.args);
      return reply(result, result.ok ? 200 : 400);
    }
    if (input.tool === "write_workspace") {
      const { service, account: address, ...change } = input.args;
      const accounts = await chiefAccountList(ctx.env, chiefSessionFor(chief)!.principal.firmUserId);
      const firm = [...PARTNER_EMAILS, ...accounts.map((a) => a.address)].map((a) => a.toLowerCase());
      const write = workspaceWriteRequest(service, change, firm);
      if (!write) return refused("WORKSPACE_CHANGE_NOT_ALLOWED", 400);
      if (!chiefMayChange(chief, await turnSource(ctx.env, input))) return refused("PARTNER_YES_REQUIRED", 403);
      const account = await chiefAccountGate(ctx.env, chief, address, service);
      if (!account) return refused("GOOGLE_ACCOUNT_OFF", 403);
      const tokens = await chiefGoogleAccess(ctx.env, account.principalId, address, account.ref);
      if (!tokens) return refused("GOOGLE_SIGN_IN_UNAVAILABLE", 503);
      if ((await chiefOnLease(ctx.env, input)) !== chief || (await chiefAccountGate(ctx.env, chief, address, service))?.ref !== account.ref) {
        return refused("CHIEF_ACCESS_ENDED", 409);
      }
      if (!(await confinedToFirm(write.targets, tokens.access, firm, write.events))) {
        await appendEvent(ctx.env, { eventType: "chief.workspace_refused", actorType: "ai_employee", actorId: chief, objectType: "chief_google_account",
          objectId: account.ref, payload: { service, method: change.method, path: change.path, code: "OUTSIDE_THE_FIRM" } });
        return refused("OUTSIDE_THE_FIRM", 403);
      }
      const response = await writeChiefWorkspace(write, tokens.access);
      const content = await boundedText(response.body, 240_000);
      await appendEvent(ctx.env, { eventType: "chief.workspace_changed", actorType: "ai_employee", actorId: chief, objectType: "chief_google_account",
        objectId: account.ref, payload: { service, method: change.method, path: change.path, ok: response.ok, status: response.status } });
      if (!response.ok || content === null) return refused("GOOGLE_COULD_NOT_CHANGE", 502);
      if (content.includes(tokens.access) || content.includes(tokens.refresh)) return refused("SECRET_OUTPUT", 502);
      return reply({ ok: true, source: service, evidence: redactInputs([content]).inputs[0] });
    }
    if (input.tool === "read_team") {
      if (chief !== "aie_wren") return refused("TEAM_MANAGER_REQUIRED", 403);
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

    const tokens = await chiefGoogleAccess(ctx.env, account.principalId, address, account.ref);
    if (!tokens) return refused("GOOGLE_SIGN_IN_UNAVAILABLE", 503);
    if (!await stillAllowed()) return refused("CHIEF_ACCESS_ENDED", 409);
    const response = await readChiefWorkspace(resource, tokens.access);
    const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (!response.ok || !mediaType || !resource.mediaTypes.includes(mediaType)) {
      await response.body?.cancel();
      return refused("GOOGLE_COULD_NOT_CHECK", 502);
    }
    const content = await boundedText(response.body, 240_000);
    if (content === null) return refused("GOOGLE_NARROW_THE_READ", 502);
    const evidence = await workspaceEvidence(content, mediaType, resource.rawMessage);
    if (!await stillAllowed()) return refused("CHIEF_ACCESS_ENDED", 409);
    if (evidence.includes(tokens.access) || evidence.includes(tokens.refresh)) return refused("SECRET_OUTPUT", 502);
    return reply({ ok: true, source: input.tool, evidence: redactInputs([evidence]).inputs[0] });
  } catch {
    return refused(input.tool === "read_team" ? "TEAM_COULD_NOT_CHECK" : "GOOGLE_COULD_NOT_CHECK", 502);
  }
}
