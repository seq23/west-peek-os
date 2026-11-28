// Copied from: seq23/boss-os src/worker/boss/agents/simoneAccounts.ts @ bcd6d75929056b65f89d42b55be8a44162b2cf3b
import { z } from "zod";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { redactInputs } from "../ai/scrub";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../auth";
import type { Env } from "../env";
import { json, type RouteContext } from "../router";
import { boundedText, chiefAccountGate, chiefAccountList, chiefGoogleAccess, type ChiefGoogleService } from "./chiefAccounts";
import { OPERATIONS_ENABLED } from "./chiefControls";

const WORKSPACE_APIS = {
  gmail: ["https://gmail.googleapis.com", "/gmail/v1/users/me/"],
  calendar: ["https://www.googleapis.com", "/calendar/v3/"],
  drive: ["https://www.googleapis.com", "/drive/v3/"],
  docs: ["https://docs.googleapis.com", "/v1/documents/"],
  sheets: ["https://sheets.googleapis.com", "/v4/spreadsheets/"],
} as const satisfies Record<ChiefGoogleService, readonly [string, string]>;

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
const requestSchema = z.union([workspaceSchema, leaseSchema.extend({ tool: z.literal("list_accounts") }).strict()]);
type Lease = z.infer<typeof leaseSchema>;
type WorkspaceRequest = z.infer<typeof workspaceSchema>;

function workspaceUrl(tool: ChiefGoogleService, { path, query }: WorkspaceRequest["args"]): URL | null {
  // Tool callers supply resource paths, never full URLs, authorities, or user impersonation.
  if (/[\x00-\x20\x7F#?%\\]/.test(path) || path.split("/").some((part) => !part || part === "." || part === "..")) return null;
  if ((tool === "gmail" && !/^(?:profile|labels|messages|threads|history|drafts)(?:\/|$)/.test(path)) ||
      (tool === "calendar" && !/^(?:calendars|users\/me\/(?:calendarList|settings))(?:\/|$)/.test(path)) ||
      (tool === "drive" && !/^(?:about|files|changes|drives)(?:\/|$)/.test(path))) return null;
  if (tool === "calendar" && !/^(?:calendars\/primary(?:\/|$)|users\/me\/(?:calendarList|settings)(?:\/|$))/.test(path)) return null;
  const [origin, prefix] = WORKSPACE_APIS[tool];
  const url = new URL(origin + prefix + path);
  for (const [name, value] of Object.entries(query ?? {})) {
    if (!/^[\w.]+$/.test(name) || /^(?:access_token|oauth_token|key|quotauser|alt|callback|uploadtype)$/i.test(name)) return null;
    for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(name, String(item));
  }
  return url;
}

async function chiefOnLease(env: Env, input: Lease) {
  const row = await env.WP_OS_DB.prepare(
    `SELECT r.ai_employee_id AS chief_id, s.requested_by
       FROM subscription_seat_run r
       JOIN partner_session s ON s.current_run_id = r.id AND s.work_card_id = r.work_card_id AND s.firm_scope = r.firm_scope
       JOIN work_card c ON c.id = r.work_card_id AND c.owner_id = r.ai_employee_id AND c.firm_scope = r.firm_scope
       JOIN ai_employee e ON e.id = r.ai_employee_id AND e.status = 'ACTIVE'
       WHERE r.id = ? AND r.claimed_by = ? AND r.attempt_count = ?
         AND r.status = 'CLAIMED' AND r.run_kind = 'LOCAL_JOB' AND r.task_class = 'partner-session'
         AND c.kind = 'PARTNER_SESSION' AND c.state = 'IN_PROGRESS'
         AND unixepoch(r.claimed_at) + r.max_seconds >= unixepoch()
         AND ${OPERATIONS_ENABLED}`,
  ).bind(input.run_id, input.device_id, input.attempt_count).first<{ chief_id: string; requested_by: string }>();
  return row && chiefSessionFor(row.chief_id)?.principal.email === row.requested_by ? row.chief_id : null;
}

const reply = (body: unknown, status = 200) => json(body, { status, headers: { "cache-control": "no-store" } });
const refused = (code: string, status: number) => reply({ ok: false, code }, status);

export async function handleChiefTool(ctx: RouteContext): Promise<Response> {
  if (ctx.identity?.email !== SUBSCRIPTION_CLAIMER_EMAIL) return refused("CLAIMER_REQUIRED", 403);
  if (ctx.request.headers.get("content-type")?.split(";")[0] !== "application/json") return refused("TOOL_REQUEST_REQUIRED", 415);
  const text = await boundedText(ctx.request.body, 8192);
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
    const url = workspaceUrl(input.tool, input.args);
    if (!url) return refused("WORKSPACE_RESOURCE_REQUIRED", 400);
    const address = input.args.account;
    const account = await chiefAccountGate(ctx.env, chief, address, input.tool);
    if (!account) return refused("GOOGLE_ACCOUNT_OFF", 403);
    const stillAllowed = async () => (await chiefOnLease(ctx.env, input)) === chief &&
      (await chiefAccountGate(ctx.env, chief, address, input.tool))?.ref === account.ref;

    const tokens = await chiefGoogleAccess(ctx.env, account.principalId, address, account.ref);
    if (!tokens) return refused("GOOGLE_SIGN_IN_UNAVAILABLE", 503);
    if (!await stillAllowed()) return refused("CHIEF_ACCESS_ENDED", 409);
    const response = await fetch(url, {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${tokens.access}`, accept: "application/json" },
    });
    if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== "application/json") {
      await response.body?.cancel();
      return refused("GOOGLE_COULD_NOT_CHECK", 502);
    }
    const evidence = await boundedText(response.body, 240_000);
    if (!evidence) return refused("GOOGLE_NARROW_THE_READ", 502);
    if (!await stillAllowed()) return refused("CHIEF_ACCESS_ENDED", 409);
    if (evidence.includes(tokens.access) || evidence.includes(tokens.refresh)) return refused("SECRET_OUTPUT", 502);
    return reply({ ok: true, source: input.tool, evidence: redactInputs([evidence]).inputs[0] });
  } catch {
    return refused("GOOGLE_COULD_NOT_CHECK", 502);
  }
}
