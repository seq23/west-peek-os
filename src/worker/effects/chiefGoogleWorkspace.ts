// Copied from: seq23/boss-os src/worker/boss/agents/simoneAccounts.ts @ bcd6d75929056b65f89d42b55be8a44162b2cf3b
import type { Env } from "../env";
import { exchangeCode, refreshTokens } from "./googleClient";
import { bytesOfBase64, readMail } from "./mail";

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

const TEXT_TYPES = ["text/plain", "text/csv", "text/tab-separated-values"];
const FILE_PATH = /^files\/[A-Za-z0-9_-]+$/;

export function workspaceRequest(tool: ChiefGoogleService, { path, query }: WorkspaceResource) {
  // Tool callers supply resource paths, never full URLs, authorities, or user impersonation.
  if (/[\x00-\x20\x7F#?%\\]/.test(path) || path.split("/").some((part) => !part || part === "." || part === "..")) return null;
  if ((tool === "gmail" && !/^(?:profile|labels|messages|threads|history|drafts)(?:\/|$)/.test(path)) ||
      (tool === "calendar" && !/^(?:calendars\/[A-Za-z0-9._+@-]+|users\/me\/(?:calendarList|settings))(?:\/|$)/.test(path)) ||
      (tool === "drive" && !/^(?:about|files|changes|drives)(?:\/|$)/.test(path))) return null;
  const [origin, prefix] = WORKSPACE_APIS[tool];
  const url = new URL(origin + prefix + path);
  if (tool === "gmail" && query?.format !== undefined &&
      !["minimal", "metadata", "full", "raw"].some((format) => format === query.format)) return null;
  const rawMessage = tool === "gmail" && query?.format === "raw";
  if (rawMessage && !/^messages\/[A-Za-z0-9_-]+$/.test(path)) return null;
  let mediaTypes = ["application/json"];
  const exportFile = tool === "drive" && path.endsWith("/export") && FILE_PATH.test(path.slice(0, -"/export".length));
  const downloadFile = tool === "drive" && FILE_PATH.test(path) && query?.alt === "media";
  if (exportFile) {
    const mimeType = query?.mimeType;
    if (typeof mimeType !== "string" || !TEXT_TYPES.includes(mimeType)) return null;
    mediaTypes = [mimeType];
  }
  if (downloadFile) mediaTypes = TEXT_TYPES;
  for (const [name, value] of Object.entries(query ?? {})) {
    if (name === "alt" && downloadFile) {
      url.searchParams.set("alt", "media");
      continue;
    }
    if (!/^[\w.]+$/.test(name) || /^(?:access_token|oauth_token|key|quotauser|alt|callback|uploadtype)$/i.test(name)) return null;
    for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(name, String(item));
  }
  return { url, mediaTypes, rawMessage };
}

export async function workspaceEvidence(content: string, mediaType: string, rawMessage: boolean): Promise<string> {
  if (mediaType !== "application/json") return content;
  const data = JSON.parse(content);
  if (!rawMessage) return JSON.stringify(data);
  if (typeof data?.raw !== "string" || !data.raw) throw new Error("Google returned no message to decode.");
  const raw = new TextDecoder().decode(bytesOfBase64(data.raw.replaceAll("-", "+").replaceAll("_", "/")));
  const mail = await readMail(raw);
  if (!mail.isMime || mail.problem) throw new Error("The message could not be read.");
  return JSON.stringify({
    id: data.id,
    threadId: data.threadId,
    labelIds: data.labelIds,
    subject: mail.subject,
    headers: mail.headerLines.filter((line) => /^(?:from|to|date|list-id):/i.test(line)),
    text: mail.text,
    attachments: mail.files.map(({ filename, mediaType, content }) => ({ filename, mediaType, bytes: content.byteLength })),
  });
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

export function readChiefWorkspace({ url, mediaTypes }: NonNullable<ReturnType<typeof workspaceRequest>>, access: string) {
  if (url.username || url.password || !Object.values(WORKSPACE_APIS).some(([origin, prefix]) => url.origin === origin && url.pathname.startsWith(prefix))) {
    throw new Error("The Workspace resource is outside the Google API boundary.");
  }
  return googleFetch(url, { method: "GET", headers: { authorization: `Bearer ${access}`, accept: mediaTypes.join(", ") } });
}
