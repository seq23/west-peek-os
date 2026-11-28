// Copied from: seq23/boss-os src/worker/boss/agents/simoneAccounts.ts @ bcd6d75929056b65f89d42b55be8a44162b2cf3b
import type { Env } from "../env";
import { exchangeCode, refreshTokens } from "./googleClient";

const googleFetch: typeof fetch = (url, init = {}) =>
  fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) });

export type ChiefGoogleService = "gmail" | "calendar" | "drive" | "docs" | "sheets";
type Scalar = string | number | boolean;
type WorkspaceResource = { path: string; query?: Record<string, Scalar | Scalar[]> };

const WORKSPACE_APIS = {
  gmail: ["https://gmail.googleapis.com", "/gmail/v1/users/me/"],
  calendar: ["https://www.googleapis.com", "/calendar/v3/"],
  drive: ["https://www.googleapis.com", "/drive/v3/"],
  docs: ["https://docs.googleapis.com", "/v1/documents/"],
  sheets: ["https://sheets.googleapis.com", "/v4/spreadsheets/"],
} as const satisfies Record<ChiefGoogleService, readonly [string, string]>;

export function workspaceUrl(tool: ChiefGoogleService, { path, query }: WorkspaceResource): URL | null {
  // Tool callers supply resource paths, never full URLs, authorities, or user impersonation.
  if (/[\x00-\x20\x7F#?%\\]/.test(path) || path.split("/").some((part) => !part || part === "." || part === "..")) return null;
  if ((tool === "gmail" && !/^(?:profile|labels|messages|threads|history|drafts)(?:\/|$)/.test(path)) ||
      (tool === "calendar" && !/^(?:calendars\/primary|users\/me\/(?:calendarList|settings))(?:\/|$)/.test(path)) ||
      (tool === "drive" && !/^(?:about|files|changes|drives)(?:\/|$)/.test(path))) return null;
  const [origin, prefix] = WORKSPACE_APIS[tool];
  const url = new URL(origin + prefix + path);
  for (const [name, value] of Object.entries(query ?? {})) {
    if (!/^[\w.]+$/.test(name) || /^(?:access_token|oauth_token|key|quotauser|alt|callback|uploadtype)$/i.test(name)) return null;
    for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(name, String(item));
  }
  return url;
}

export async function boundedText(body: ReadableStream<Uint8Array> | null, limit: number): Promise<string | null> {
  if (!body) return null;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export function exchangeChiefConsent(env: Env, code: string, callback: string, verifier: string) {
  return exchangeCode(env, code, callback, googleFetch, verifier);
}

export function refreshChiefConsent(env: Env, refresh: string) {
  return refreshTokens(env, refresh, googleFetch);
}

export async function verifyChiefAccount(access: string) {
  const response = await googleFetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { authorization: `Bearer ${access}` },
  });
  const text = response.ok ? await boundedText(response.body, 8192) : null;
  const profile = text ? JSON.parse(text) as { email?: string; email_verified?: boolean } : null;
  return profile?.email_verified === true ? profile.email : null;
}

export async function revokeChiefConsent(refresh: string) {
  const response = await googleFetch("https://oauth2.googleapis.com/revoke", {
    method: "POST", body: new URLSearchParams({ token: refresh }),
  }).catch(() => null);
  if (response?.ok) return true;
  if (response?.status !== 400) return false;
  const text = await boundedText(response.body, 8192);
  try {
    return JSON.parse(text || "null")?.error === "invalid_token";
  } catch {
    return false;
  }
}

export function readChiefWorkspace(url: URL, access: string) {
  if (url.username || url.password || !Object.values(WORKSPACE_APIS).some(([origin, prefix]) => url.origin === origin && url.pathname.startsWith(prefix))) {
    throw new Error("The Workspace resource is outside the Google API boundary.");
  }
  return googleFetch(url, { method: "GET", headers: { authorization: `Bearer ${access}`, accept: "application/json" } });
}
