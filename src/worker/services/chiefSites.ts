/*
 * THE SITES A CHIEF MAY USE (her yes, 28 Nov 2026: "u need to set up some way for me to add and remove sites at my
 * leisure"). Team → a chief → Sites. The list is the whole of the chief's web: the browser on the Mac blocks every
 * page, frame, redirect and request whose exact origin is not on it (scripts/chiefs/browser.mjs). Empty by default.
 *
 *   · The owner adds, removes and sets the mode of sites for BOTH chiefs; Scooter may also edit Walker's list, with
 *     his typed yes (as for his Google accounts).
 *   · "Sign in" asks the Mac to open that chief's own Chrome profile at the site so the chief's partner signs in by
 *     hand: Sequoia for Wren, Scooter for Walker (his own login, never someone else's).
 *   · Every change is one event_record row.
 */
import { z } from "zod";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { PARTNERS } from "../../shared/registry/partners";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../auth";
import type { Env } from "../env";
import { appendEvent } from "../events";
import { json, type RouteContext } from "../router";
import { boundedText } from "../effects/chiefGoogleWorkspace";
import { operatingStopped } from "./chiefControls";

export const SITE_MODES = ["READ", "ACT", "ASK"] as const;
export type SiteMode = (typeof SITE_MODES)[number];
export interface ChiefSite { origin: string; mode: SiteMode; private: boolean; last_used_at: string | null }

/** The owner: she runs West Peek OS and holds every one-tap approval (her rulings, 28 Nov 2026). */
const OWNER = PARTNERS.find((partner) => partner.firstName === "Sequoia")!;
/** The OS itself (and its approval doors) is never a chief's site: a chief must never reach a page that approves. */
const OS_HOSTS = new Set(["os.joinwestpeek.com"]);
export const MAX_SITES = 50;
const privateHeaders = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
const fail = (status: number, detail: string) => json({ detail }, { status, headers: privateHeaders });

/** An exact https origin, or null. A path, query, credentials or the OS's own host is refused. Pure. */
export function siteOrigin(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw.trim().includes("://") ? raw.trim() : `https://${raw.trim()}`); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".")) return null;
  if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) return null;
  if (OS_HOSTS.has(url.hostname)) return null;
  return url.origin;
}

const origin = z.string().trim().min(3).max(300);
const consent = z.string().optional();
const action = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("add"), origin, mode: z.enum(SITE_MODES).default("READ"), private: z.boolean().default(false), consent }).strict(),
  z.object({ operation: z.literal("mode"), origin, mode: z.enum(SITE_MODES), consent }).strict(),
  z.object({ operation: z.literal("private"), origin, private: z.boolean(), consent }).strict(),
  z.object({ operation: z.literal("remove"), origin, consent }).strict(),
  z.object({ operation: z.literal("sign_in"), origin, consent }).strict(),
]);

/** Who may edit a chief's list: the owner for both; the chief's own partner too (Scooter for Walker). */
export function siteEditor(chiefId: string, identity: { id: string; roles: readonly string[] } | null | undefined) {
  const chief = chiefSessionFor(chiefId);
  if (!chief || !identity || !identity.roles.includes("MANAGING_PARTNER")) return null;
  if (identity.id !== OWNER.firmUserId && identity.id !== chief.principal.firmUserId) return null;
  return { chief, isPrincipal: identity.id === chief.principal.firmUserId };
}

export async function chiefSitesFor(env: Env, chiefId: string): Promise<ChiefSite[]> {
  const { results } = await env.WP_OS_DB.prepare(
    "SELECT origin, mode, private, last_used_at FROM chief_site WHERE chief_id = ?1 ORDER BY origin LIMIT ?2",
  ).bind(chiefId, MAX_SITES).all<{ origin: string; mode: SiteMode; private: number; last_used_at: string | null }>();
  return results.map((row) => ({ origin: row.origin, mode: row.mode, private: row.private === 1, last_used_at: row.last_used_at }));
}

export async function markSiteUsed(env: Env, chiefId: string, siteOriginValue: string): Promise<boolean> {
  const out = await env.WP_OS_DB.prepare(
    "UPDATE chief_site SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE chief_id = ?1 AND origin = ?2",
  ).bind(chiefId, siteOriginValue).run();
  return out.meta.changes > 0;
}

export async function handleChiefSites(ctx: RouteContext): Promise<Response> {
  const chiefId = ctx.params.id!;
  const editor = siteEditor(chiefId, ctx.identity);
  if (!editor) return fail(404, "Sites were not found.");
  const { env, request } = ctx;
  if (request.method === "GET") {
    const { results } = await env.WP_OS_DB.prepare(
      `SELECT origin, status, detail, created_at FROM chief_site_sign_in WHERE chief_id = ?1 ORDER BY created_at DESC LIMIT 10`,
    ).bind(chiefId).all();
    return json({ sites: await chiefSitesFor(env, chiefId), sign_ins: results, may_sign_in: editor.isPrincipal,
      typed_yes: chiefId === "aie_walker" && editor.isPrincipal }, { headers: privateHeaders });
  }
  const from = request.headers.get("origin");
  if (from && from !== new URL(request.url).origin) return fail(403, "Open West Peek OS to change sites.");
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return fail(415, "Choose a site action.");
  let value: unknown;
  try { value = JSON.parse((await boundedText(request.body, 2048)) || "null"); } catch { return fail(400, "Choose a site action."); }
  const parsed = action.safeParse(value);
  if (!parsed.success) return fail(400, "Choose a site action.");
  const input = parsed.data;
  // Scooter's own changes to Walker's list carry his typed yes, as his Google accounts do.
  if (chiefId === "aie_walker" && editor.isPrincipal && input.consent !== "yes") return fail(403, "Type yes to authorize this change.");
  const site = siteOrigin(input.origin);
  if (!site) return fail(400, "Give the site's address, like https://example.com (no page path).");
  const actor = ctx.identity!.id;
  const event = (eventType: string, payload: Record<string, unknown>) => appendEvent(env, {
    eventType, actorType: "firm_user", actorId: actor, objectType: "ai_employee", objectId: chiefId, payload: { origin: site, ...payload },
  });
  const db = env.WP_OS_DB;
  if (input.operation === "add") {
    if (await operatingStopped(env)) return fail(409, "Resume West Peek OS before adding a site.");
    const count = await db.prepare("SELECT COUNT(*) AS n FROM chief_site WHERE chief_id = ?1").bind(chiefId).first<number>("n");
    if ((count ?? 0) >= MAX_SITES) return fail(409, `A chief can have at most ${MAX_SITES} sites. Remove one first.`);
    const out = await db.prepare(
      `INSERT INTO chief_site (id, chief_id, origin, mode, private, created_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(chief_id, origin) DO NOTHING`,
    ).bind(`cst_${crypto.randomUUID()}`, chiefId, site, input.mode, input.private ? 1 : 0, actor).run();
    if (!out.meta.changes) return fail(409, "That site is already on the list.");
    await event("chief.site_added", { mode: input.mode, private: input.private });
  } else if (input.operation === "mode" || input.operation === "private") {
    const widening = input.operation === "mode" && input.mode !== "READ";
    if (widening && await operatingStopped(env)) return fail(409, "Resume West Peek OS before widening a site.");
    const out = input.operation === "mode"
      ? await db.prepare("UPDATE chief_site SET mode = ?3 WHERE chief_id = ?1 AND origin = ?2").bind(chiefId, site, input.mode).run()
      : await db.prepare("UPDATE chief_site SET private = ?3 WHERE chief_id = ?1 AND origin = ?2").bind(chiefId, site, input.private ? 1 : 0).run();
    if (!out.meta.changes) return fail(404, "That site is not on the list.");
    await event(input.operation === "mode" ? "chief.site_mode_changed" : "chief.site_private_changed",
      input.operation === "mode" ? { mode: input.mode } : { private: input.private });
  } else if (input.operation === "remove") {
    const out = await db.prepare("DELETE FROM chief_site WHERE chief_id = ?1 AND origin = ?2").bind(chiefId, site).run();
    if (!out.meta.changes) return fail(404, "That site is not on the list.");
    await event("chief.site_removed", {});
  } else {
    // The chief's own partner signs in, in person: Sequoia for Wren, Scooter for Walker (his own login).
    if (!editor.isPrincipal) return fail(403, `${chiefSessionFor(chiefId)!.principal.firstName ?? "Their partner"} signs ${editor.chief.employee.name} in.`);
    const listed = await db.prepare("SELECT 1 FROM chief_site WHERE chief_id = ?1 AND origin = ?2").bind(chiefId, site).first();
    if (!listed) return fail(404, "Add the site before signing in.");
    await db.prepare("INSERT INTO chief_site_sign_in (id, chief_id, origin, requested_by) VALUES (?1, ?2, ?3, ?4)")
      .bind(`csi_${crypto.randomUUID()}`, chiefId, site, actor).run();
    await event("chief.site_sign_in_requested", {});
    return json({ ok: true, detail: `The Mac opens ${editor.chief.employee.name}’s browser at ${site} within a minute. Sign in there, then close the window.` },
      { headers: privateHeaders });
  }
  return json({ ok: true, sites: await chiefSitesFor(env, chiefId) }, { headers: privateHeaders });
}

const isClaimer = (ctx: RouteContext) => ctx.identity?.email.toLowerCase() === SUBSCRIPTION_CLAIMER_EMAIL;

/** POST /api/subscription-seats/chief-sign-ins/pending — the Mac's claimer collects sign-in windows to open. */
export async function handlePendingChiefSignIns(ctx: RouteContext): Promise<Response> {
  if (!isClaimer(ctx)) return fail(403, "Only the Mac's claimer opens sign-in windows.");
  // A request older than an hour is stale: she has moved on, and a window opening later would surprise her.
  await ctx.env.WP_OS_DB.prepare(`UPDATE chief_site_sign_in SET status = 'FAILED', detail = 'The Mac did not open it within an hour.',
      finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE status = 'PENDING' AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')`).run();
  const { results } = await ctx.env.WP_OS_DB.prepare(
    `SELECT s.id, s.chief_id, s.origin FROM chief_site_sign_in s JOIN chief_site c ON c.chief_id = s.chief_id AND c.origin = s.origin
      WHERE s.status = 'PENDING' ORDER BY s.created_at LIMIT 5`,
  ).all<{ id: string; chief_id: string; origin: string }>();
  return json({ sign_ins: results.map((row) => ({ ...row, chief: row.chief_id.replace(/^aie_/, "") })) }, { headers: privateHeaders });
}

const doneSchema = z.object({ id: z.string().regex(/^csi_[0-9a-f-]{36}$/), ok: z.boolean(), detail: z.string().max(300).optional() }).strict();

/** POST /api/subscription-seats/chief-sign-ins/done — the claimer says the window opened, or why not. */
export async function handleChiefSignInDone(ctx: RouteContext): Promise<Response> {
  if (!isClaimer(ctx)) return fail(403, "Only the Mac's claimer opens sign-in windows.");
  let value: unknown;
  try { value = JSON.parse((await boundedText(ctx.request.body, 1024)) || "null"); } catch { return fail(400, "Say which window."); }
  const parsed = doneSchema.safeParse(value);
  if (!parsed.success) return fail(400, "Say which window.");
  const out = await ctx.env.WP_OS_DB.prepare(`UPDATE chief_site_sign_in SET status = ?2, detail = ?3, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?1 AND status = 'PENDING'`).bind(parsed.data.id, parsed.data.ok ? "OPENED" : "FAILED", parsed.data.detail ?? null).run();
  return json({ ok: out.meta.changes > 0 }, { headers: privateHeaders });
}
