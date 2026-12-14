// Copied from: seq23/boss-os src/worker/boss/agents/simoneAccounts.ts @ bcd6d75929056b65f89d42b55be8a44162b2cf3b
import { z } from "zod";
import { PARTNERS } from "../../shared/registry/partners";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { buildAuthUrl, isGoogleConfigured } from "../effects/googleClient";
import { boundedText, exchangeChiefConsent, refreshChiefConsent, revokeChiefConsent, verifyChiefAccount, type ChiefGoogleService } from "../effects/chiefGoogleWorkspace";
import type { Env } from "../env";
import { json, type RouteContext } from "../router";
import { chiefCoverageAllows, operatingStopped, OPERATIONS_ENABLED } from "./chiefControls";
import { decryptSecret, encryptSecret, secretDoorConfigured } from "./secretHandoff";

const CALLBACK = "/api/chief-google/callback";
const OS_ORIGIN = "https://os.joinwestpeek.com";
// Read and change, never send or delete: gmail.modify has no permanent delete without the full mail scope, and the
// write door (workspaceWriteRequest) refuses send, forwarding, sharing and DELETE before a token is read.
const SCOPES = ["openid", "email", ...["gmail.modify", "gmail.settings.basic", "calendar.readonly", "calendar.events", "calendar.acls.readonly", "drive"]
  .map((scope) => "https://www.googleapis.com/auth/" + scope)];
const EXPIRY_MS = 10 * 60_000;
const CONSENT_COOKIE = "__Host-chief-google";
const privateHeaders = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
const accountAddress = z.string().trim().email().max(254).transform((address) => address.toLowerCase());
const grantSchema = z.object({ address: accountAddress, principalId: z.string(), refresh: z.string().min(1) });
type Account = { address: string; token_ref: string; enabled: number; disconnecting: number };
const vaultKey = (ref: string) => `chief:google:${ref}`;

function oauthEnv(env: Env): Env {
  return { ...env, GOOGLE_OAUTH_CLIENT_ID: env.WP_OS_CHIEF_GOOGLE_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET: env.WP_OS_CHIEF_GOOGLE_CLIENT_SECRET };
}

function callbackUrl(ctx: RouteContext) {
  const origin = ctx.env.WP_OS_ENV === "local" ? new URL(ctx.request.url).origin : OS_ORIGIN;
  return origin + CALLBACK;
}

function principalFor(ctx: RouteContext, chiefId: string) {
  const chief = chiefSessionFor(chiefId);
  const identity = ctx.identity;
  return chief && identity?.id === chief.principal.firmUserId && identity.roles.includes("MANAGING_PARTNER")
    ? chief.principal : null;
}

/**
 * THE FIRM'S SHARED INBOX (her words 14 Dec 2026: "either cheif should be able to check info@westpeek inbox and retrieve
 * things and do things"). One partner connects it once, and both chiefs use that one connection; only the partner who
 * connected it can switch it off or disconnect it. Every other account stays its own partner's alone.
 */
export const SHARED_INBOX = "info@westpeek.ventures";

async function readAccount(env: Env, principalId: string, address: string) {
  return env.WP_OS_DB.prepare("SELECT address, token_ref, enabled, disconnecting FROM chief_google_account WHERE principal_id = ? AND address = ?")
    .bind(principalId, address).first<Account>();
}

/** This partner's accounts, plus the shared inbox whoever connected it. `mine` is false only for the other partner's connection of it. */
export async function chiefAccountList(env: Env, principalId: string) {
  const { results } = await env.WP_OS_DB.prepare(`SELECT principal_id, address, enabled, disconnecting FROM chief_google_account
    WHERE principal_id = ?1 OR address = ?2 ORDER BY address`)
    .bind(principalId, SHARED_INBOX).all<Omit<Account, "token_ref"> & { principal_id: string }>();
  return results.map((row) => ({ address: row.address, enabled: row.enabled === 1, disconnecting: row.disconnecting === 1, mine: row.principal_id === principalId }));
}

function excluded(address: string): boolean {
  return address.split("@")[1] === "spry.vc";
}

function belongsToOtherPartner(address: string, principalId: string): boolean {
  return PARTNERS.some((partner) => partner.firmUserId !== principalId && partner.email === address);
}

export async function chiefAccountGate(env: Env, chiefId: string, address: string, service: ChiefGoogleService) {
  const chief = chiefSessionFor(chiefId);
  if (!chief || excluded(address) || belongsToOtherPartner(address, chief.principal.firmUserId) || await operatingStopped(env)) return null;
  if (!await chiefCoverageAllows(env, chiefId, service === "gmail" ? "mail" : service, address)) return null;
  if (address === SHARED_INBOX) {
    const held = await env.WP_OS_DB.prepare("SELECT principal_id, token_ref, enabled, disconnecting FROM chief_google_account WHERE address = ?")
      .bind(address).first<{ principal_id: string; token_ref: string; enabled: number; disconnecting: number }>();
    return held?.enabled && !held.disconnecting ? { principalId: held.principal_id, ref: held.token_ref } : null;
  }
  const domain = address.split("@")[1];
  const firmMail = service === "gmail" && (PARTNERS.some((partner) => partner.email.split("@")[1] === domain) || domain === "joinwestpeek.com");
  if (chiefId === "aie_wren" && firmMail && address !== chief.principal.email) return null;
  const row = await readAccount(env, chief.principal.firmUserId, address);
  return row?.enabled && !row.disconnecting ? { principalId: chief.principal.firmUserId, ref: row.token_ref } : null;
}

async function grantFor(env: Env, principalId: string, row: Pick<Account, "address" | "token_ref">) {
  const blob = await env.WP_OS_KV?.get<{ ciphertext: string; iv: string }>(vaultKey(row.token_ref), "json");
  const decoded = blob ? await decryptSecret(env, blob) : null;
  const grant = decoded ? grantSchema.safeParse(JSON.parse(decoded)) : null;
  return grant?.success && grant.data.principalId === principalId && grant.data.address === row.address ? grant.data : null;
}

export async function chiefGoogleAccess(env: Env, principalId: string, address: string, tokenRef: string) {
  const grant = await grantFor(env, principalId, { address, token_ref: tokenRef });
  if (!grant || !isGoogleConfigured(oauthEnv(env))) return null;
  const tokens = await refreshChiefConsent(oauthEnv(env), grant.refresh);
  return tokens.access_token ? { access: tokens.access_token, refresh: grant.refresh } : null;
}

const fail = (status: number, detail: string) => json({ detail }, { status, headers: privateHeaders });
// `consent` is accepted and ignored: a page opened before 14 Dec 2026 still sends it. The typed yes is gone (her words
// 14 Dec 2026: "scooter doesnt need a yes"); signed in as himself and pressing the button is his yes.
const accountAction = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("connect"), consent: z.literal("yes").optional() }).strict(),
  z.object({ operation: z.literal("switch"), address: accountAddress, enabled: z.boolean(), consent: z.literal("yes").optional() }).strict(),
  z.object({ operation: z.literal("disconnect"), address: accountAddress, confirm: z.literal(true), consent: z.literal("yes").optional() }).strict(),
]);

export async function handleChiefAccounts(ctx: RouteContext): Promise<Response> {
  const chiefId = ctx.params.id!;
  const principal = principalFor(ctx, chiefId);
  if (!principal) return fail(404, "Google accounts were not found.");
  const { env, request } = ctx;
  if (request.method === "GET") {
    return json({ accounts: await chiefAccountList(env, principal.firmUserId) }, { headers: privateHeaders });
  }
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(callbackUrl(ctx)).origin) return fail(403, "Open West Peek OS to change access.");
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return fail(415, "Choose an account action.");
  const text = await boundedText(request.body, 2048);
  let value: unknown;
  try { value = JSON.parse(text || "null"); } catch { return fail(400, "Choose an account action."); }
  const action = accountAction.safeParse(value);
  if (!action.success) return fail(400, "Choose an account action.");
  const input = action.data;
  const isGrant = input.operation === "connect" || (input.operation === "switch" && input.enabled);
  if (isGrant && await operatingStopped(env)) return fail(409, "Resume West Peek OS before granting access.");

  if (input.operation === "connect") {
    if (!env.WP_OS_KV || !isGoogleConfigured(oauthEnv(env)) || env.WP_OS_CHIEF_GOOGLE_CLIENT_ID === env.GOOGLE_OAUTH_CLIENT_ID ||
        !await secretDoorConfigured(env)) return fail(503, "Google account connection is unavailable.");
    const state = crypto.randomUUID();
    const browserKey = crypto.randomUUID();
    const verifier = crypto.randomUUID() + crypto.randomUUID();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
    const now = Date.now();
    await env.WP_OS_DB.batch([
      env.WP_OS_DB.prepare("DELETE FROM chief_google_consent WHERE expires_at_ms <= ?").bind(now),
      env.WP_OS_DB.prepare("INSERT INTO chief_google_consent (principal_id, state, browser_key, verifier, expires_at_ms) VALUES (?, ?, ?, ?, ?)")
        .bind(principal.firmUserId, state, browserKey, verifier, now + EXPIRY_MS),
    ]);
    const url = new URL(buildAuthUrl(oauthEnv(env), callbackUrl(ctx), state, SCOPES));
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("prompt", "consent select_account");
    url.searchParams.delete("include_granted_scopes");
    return json({ url: url.href }, { headers: { ...privateHeaders,
      "set-cookie": `${CONSENT_COOKIE}=${browserKey}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600`,
    } });
  }

  const key = principal.firmUserId;
  if (input.operation === "switch") {
    const result = await env.WP_OS_DB.prepare(`UPDATE chief_google_account SET enabled = ?1
      WHERE principal_id = ?2 AND address = ?3 AND disconnecting = 0 AND (?1 = 0 OR ${OPERATIONS_ENABLED})`)
      .bind(input.enabled ? 1 : 0, key, input.address).run();
    return result.meta.changes ? json({ ok: true }, { headers: privateHeaders }) : fail(409, "This account is unavailable.");
  }

  // Disable first. A failed revoke remains visible and cannot be switched back on during retry.
  const row = await env.WP_OS_DB.prepare(`UPDATE chief_google_account SET enabled = 0, disconnecting = 1
    WHERE principal_id = ? AND address = ? RETURNING address, token_ref`)
    .bind(key, input.address).first<Account>();
  if (!row) return fail(409, "This account is unavailable.");
  const grant = await grantFor(env, key, row);
  if (!grant) return fail(503, "Access is off. Google revocation could not be verified.");
  if (!await revokeChiefConsent(grant.refresh)) return fail(502, "Access is off. Retry disconnect to revoke it at Google.");
  await env.WP_OS_DB.prepare("DELETE FROM chief_google_account WHERE principal_id = ? AND address = ? AND token_ref = ?")
    .bind(key, input.address, row.token_ref).run();
  await env.WP_OS_KV?.delete(vaultKey(row.token_ref));
  return json({ ok: true }, { headers: privateHeaders });
}

export async function handleChiefGoogleCallback(ctx: RouteContext): Promise<Response> {
  const chiefId = ctx.identity?.id === chiefSessionFor("aie_walker")?.principal.firmUserId ? "aie_walker" : "aie_wren";
  const principal = principalFor(ctx, chiefId);
  if (!principal) return fail(404, "Google accounts were not found.");
  const back = (result: "connected" | "failed") => new Response(null, {
    status: 303, headers: { ...privateHeaders, location: `/?chief=${chiefId}&chief-google=${result}#/employees` },
  });
  const env = ctx.env;
  const store = env.WP_OS_KV;
  const oauth = oauthEnv(env);
  const params = new URL(ctx.request.url).searchParams;
  const state = z.string().uuid().safeParse(params.get("state"));
  const code = params.get("code");
  const cookie = ctx.request.headers.get("cookie")?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${CONSENT_COOKIE}=`))?.slice(CONSENT_COOKIE.length + 1);
  const browserKey = z.string().uuid().safeParse(cookie);
  if (!state.success || !browserKey.success || !code || code.length > 2048 || !store || !isGoogleConfigured(oauth) || await operatingStopped(env)) return back("failed");
  const pending = await env.WP_OS_DB.prepare(`DELETE FROM chief_google_consent
    WHERE principal_id = ? AND state = ? AND browser_key = ? AND expires_at_ms > ? RETURNING verifier`)
    .bind(principal.firmUserId, state.data, browserKey.data, Date.now()).first<{ verifier: string }>();
  if (!pending) return back("failed");

  try {
    const tokens = await exchangeChiefConsent(oauth, code, callbackUrl(ctx), pending.verifier);
    const address = accountAddress.safeParse(await verifyChiefAccount(tokens.access_token));
    const granted = new Set(tokens.scope.split(" "));
    if (!address.success || excluded(address.data) ||
        belongsToOtherPartner(address.data, principal.firmUserId) ||
        !SCOPES.slice(2).every((scope) => granted.has(scope)) || await operatingStopped(env)) return back("failed");
    const ref = crypto.randomUUID();
    const credential = await encryptSecret(env, JSON.stringify({ address: address.data, principalId: principal.firmUserId, refresh: tokens.refresh_token }));
    if (!credential) return back("failed");
    await store.put(vaultKey(ref), JSON.stringify(credential));
    let changes: number;
    try {
      const inserted = await env.WP_OS_DB.prepare(`INSERT OR IGNORE INTO chief_google_account (principal_id, address, token_ref)
        SELECT ?, ?, ? WHERE ${OPERATIONS_ENABLED}`).bind(principal.firmUserId, address.data, ref).run();
      changes = inserted.meta.changes;
    } catch (error) {
      await store.delete(vaultKey(ref));
      throw error;
    }
    if (!changes) {
      await store.delete(vaultKey(ref));
      return back("failed");
    }
    return back("connected");
  } catch (error) {
    console.error("NAMED STOP [CHIEF_GOOGLE_CONNECT_FAILED]", error instanceof Error ? `${error.name}: ${error.message.slice(0, 200)}` : "unknown");
    return back("failed");
  }
}
