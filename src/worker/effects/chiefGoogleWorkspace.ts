// Copied from: seq23/boss-os src/worker/boss/agents/simoneAccounts.ts @ bcd6d75929056b65f89d42b55be8a44162b2cf3b
import type { Env } from "../env";
import { exchangeCode, refreshTokens } from "./googleClient";
import { bytesOfBase64, readMail } from "./mail";
import { DRIVE_ID, type Upload } from "./chiefDriveUpload";

// "manual", never "error": Cloudflare's fetch throws on "error" before it calls anyone, so no account ever connected
// (14 Dec 2026). A redirect comes back as a 3xx, which every caller already treats as not ok, so a token never follows one.
const googleFetch: typeof fetch = (url, init = {}) =>
  fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(15_000) });

/** Owner-inbox operations with a fixed Workspace origin and the same no-redirect transport. */
export function chiefMailboxRequest(token: string, path: string, init: RequestInit = {}) {
  return googleFetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
    ...init, headers: { authorization: `Bearer ${token}` },
  });
}

export function chiefCalendarEventRequest(token: string, eventId: string, init: RequestInit = {}) {
  return googleFetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`, {
    ...init, headers: { ...init.headers, authorization: `Bearer ${token}`, ...(init.body ? { "content-type": "application/json" } : {}) },
  });
}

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

/*
 * THE WRITE DOOR (Step 4, 28 Nov 2026). The chiefs change a connected account only through these exact Google
 * operations; everything else is refused before a token is read. Taking access away, never spotting bad input:
 *   · no permanent delete (hard stop 2): no DELETE method, no messages/threads delete or batchDelete; Trash only.
 *   · nothing sent from the account (outsiders stay gated): no messages/send, drafts/send, forwarding, delegates or
 *     auto-forward; a filter may label, archive or trash but never forward; calendar changes notify no one.
 *   · nothing published (ask-first list): no Drive permissions or sharing.
 * A path's last segment is checked whole, so "messages/x/delete" can never match "messages/x/modify".
 */
type WriteMethod = "POST" | "PATCH" | "PUT" | "DELETE";
type WriteRule = readonly [WriteMethod, RegExp];
const ID = "[A-Za-z0-9_-]+";
const CAL = "[A-Za-z0-9._+@-]+";
const WRITE_RULES: Record<ChiefGoogleService, readonly WriteRule[]> = {
  gmail: [
    ["POST", new RegExp(`^(?:messages|threads)/${ID}/(?:modify|trash|untrash)$`)],
    ["POST", /^messages\/batchModify$/],
    ["POST", /^labels$/],
    ["PATCH", new RegExp(`^labels/${ID}$`)],
    ["POST", /^settings\/filters$/],
    ["POST", /^drafts$/],
    ["PUT", new RegExp(`^drafts/${ID}$`)],
  ],
  calendar: [
    ["POST", new RegExp(`^calendars/${CAL}/events$`)],
    ["PATCH", new RegExp(`^calendars/${CAL}/events/${ID}$`)],
    ["DELETE", new RegExp(`^calendars/${CAL}/events/${ID}$`)],
  ],
  drive: [
    ["POST", /^files$/],
    ["PATCH", new RegExp(`^files/${ID}$`)],
  ],
  docs: [
    ["POST", /^new$/],
    ["POST", new RegExp(`^${ID}:batchUpdate$`)],
  ],
  sheets: [
    ["POST", /^new$/],
    ["POST", new RegExp(`^${ID}:batchUpdate$`)],
    ["POST", new RegExp(`^${ID}/values:batchUpdate$`)],
    ["PUT", new RegExp(`^${ID}/values/[^/]{1,200}$`)],
    ["POST", new RegExp(`^${ID}/values/[^/]{1,200}:append$`)],
  ],
};
const DRIVE_FIELDS = new Set(["name", "description", "mimeType", "parents", "trashed", "starred"]);
const WRITE_QUERY: Partial<Record<ChiefGoogleService, readonly string[]>> = {
  drive: ["addParents", "removeParents", "fields"],
  sheets: ["valueInputOption", "insertDataOption"],
};
/*
 * WHERE A CHANGE MAY LAND (review 3, finding 1). A change stays inside the firm's own files: nothing that makes Google
 * fetch an address (a Docs image URI, a Sheets IMAGE/IMPORT formula), nothing written into a file, folder or calendar
 * an outsider owns or can see, and no guest from outside the firm. The shape is checked here before a token is read;
 * ownership and sharing of each named file are checked with Drive right before the write (confinedToFirm).
 */
const DOCS_REQUESTS = new Set(["insertText", "deleteContentRange", "replaceAllText", "updateTextStyle", "updateParagraphStyle",
  "createParagraphBullets", "deleteParagraphBullets", "insertTable", "insertTableRow", "insertTableColumn", "deleteTableRow",
  "deleteTableColumn", "insertPageBreak", "insertSectionBreak", "updateTableCellStyle", "mergeTableCells", "unmergeTableCells",
  "createNamedRange", "deleteNamedRange", "updateDocumentStyle", "createHeader", "createFooter"]);
const SHEETS_REQUESTS = new Set(["addSheet", "updateSheetProperties", "updateSpreadsheetProperties", "insertDimension",
  "appendDimension", "autoResizeDimensions", "updateDimensionProperties", "mergeCells", "unmergeCells", "updateBorders",
  "addBanding", "sortRange", "clearBasicFilter"]);
const EVENT_FIELDS = new Set(["summary", "description", "location", "start", "end", "attendees", "reminders", "colorId", "transparency", "status"]);
const NEVER_FILTER_TO = new Set(["TRASH", "SPAM"]);
export type WorkspaceWrite = { path: string; method: string; query?: Record<string, Scalar | Scalar[]>; body?: Record<string, unknown> };

const onlyRequests = (payload: Record<string, unknown>, allowed: Set<string>) => {
  const requests = payload.requests;
  return Array.isArray(requests) && requests.length > 0 && requests.every((r) =>
    r && typeof r === "object" && !Array.isArray(r) && Object.keys(r).length === 1 && allowed.has(Object.keys(r)[0] ?? ""));
};
const CALENDAR_SHARING = "\u0000acl";
const SHEET_SETTINGS = ["title", "locale", "timeZone", "autoRecalc"];
function sheetSettingsOnly(payload: Record<string, unknown>) {
  const requests = Array.isArray(payload.requests) ? payload.requests : [];
  return requests.every((r) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) return false;
    const update = (r as { updateSpreadsheetProperties?: { properties?: unknown; fields?: unknown } }).updateSpreadsheetProperties;
    if (!update) return true;
    const props = update.properties;
    return !!props && typeof props === "object" && !Array.isArray(props) && Object.keys(props).every((k) => SHEET_SETTINGS.includes(k)) &&
      typeof update.fields === "string" && update.fields.split(",").every((f) => SHEET_SETTINGS.includes(f.trim()));
  });
}
/** A draft's message is one plain-text part (RFC 822 in `raw`), with no HTML and no attachments. */
function plainTextDraft(payload: Record<string, unknown>) {
  const message = payload.message as { raw?: unknown; threadId?: unknown } | undefined;
  if (Object.keys(payload).some((k) => k !== "message" && k !== "id") || !message || typeof message !== "object" ||
    Object.keys(message).some((k) => k !== "raw" && k !== "threadId") || typeof message.raw !== "string" ||
    (message.threadId !== undefined && typeof message.threadId !== "string")) return false;
  let text: string;
  try { text = atob(message.raw.replace(/-/g, "+").replace(/_/g, "/")); } catch { return false; }
  // A bare CR, or text that does not open with a header name (a space, a byte-order mark), can hide a second header block.
  if (/\r(?!\n)/.test(text) || !/^[!-9;-~]/.test(text)) return false;
  const end = text.search(/\r?\n\r?\n/);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x85\u2028\u2029]/.test(end < 0 ? text : text.slice(0, end))) return false;
  const headers = (end < 0 ? text : text.slice(0, end)).replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/);
  const type = headers.filter((h) => /^content-type\s*:/i.test(h));
  if (type.length > 1) return false;
  return type.length === 0 || /^content-type\s*:\s*text\/plain\s*(;|$)/i.test(type[0]!);
}
const strings = (value: unknown) => (Array.isArray(value) ? value : value === undefined ? [] : [value]).map(String);

export type CalendarWriteOptions = {
  /** Partner explicitly asked to cancel a meeting (DELETE calendars/primary/events/{id}). */
  allowCalendarDelete?: boolean;
  /** Partner explicitly asked to add/move/cancel a meeting with external attendees. */
  allowExternalGuests?: boolean;
  /** Partner explicitly asked to notify attendees (sendUpdates=all). */
  sendUpdatesAll?: boolean;
};

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The one write a chief may make, or null. Pure: no token is touched before this says yes. `firm` is every address
 * inside the firm (the partners and the chief's connected accounts), lower case. `targets` are the Drive file ids
 * (files, docs, sheets, folders) the write touches, each checked by confinedToFirm before the write.
 */
export function workspaceWriteRequest(
  tool: ChiefGoogleService,
  { path, method, query, body }: WorkspaceWrite,
  firm: readonly string[],
  opts: CalendarWriteOptions = {},
) {
  if (/[\x00-\x20\x7F#?%\\]/.test(path) || path.split("/").some((part) => !part || part === "." || part === "..")) return null;
  if (!WRITE_RULES[tool].some(([m, rule]) => m === method && rule.test(path))) return null;
  if (tool === "calendar" && method === "DELETE" && !opts.allowCalendarDelete) return null;
  const payload = body ?? {};
  if (typeof payload !== "object" || Array.isArray(payload)) return null;
  const targets: string[] = [];
  const events: string[] = [];
  if (tool === "gmail" && path === "settings/filters") {
    const action = (payload as { action?: Record<string, unknown> }).action;
    if (!action || typeof action !== "object" || Object.keys(action).some((key) => key !== "addLabelIds" && key !== "removeLabelIds")) return null;
    // A filter that bins or spams mail loses it unseen (Gmail empties Trash after 30 days): never a filter's to do.
    if (strings(action.addLabelIds).some((label) => NEVER_FILTER_TO.has(label.toUpperCase()))) return null;
  }
  // A draft is plain text: an HTML draft can carry an image whose address holds data, fetched when it is opened.
  if (tool === "gmail" && (path === "drafts" || path.startsWith("drafts/")) && !plainTextDraft(payload)) return null;
  // Sheet settings: title, locale, time zone and recalculation only (never "let formulas fetch outside addresses").
  if (tool === "sheets" && path.endsWith(":batchUpdate") && !path.includes("/values") && !sheetSettingsOnly(payload)) return null;
  if (tool === "drive") {
    if (Object.keys(payload).some((key) => !DRIVE_FIELDS.has(key))) return null;
    if (method === "PATCH") targets.push(path.slice("files/".length));
    targets.push(...strings((payload as { parents?: unknown }).parents), ...strings(query?.addParents).flatMap((p) => p.split(",")));
  }
  if (tool === "calendar") {
    if (!path.startsWith("calendars/primary/")) return null;
    if (method !== "DELETE") {
      if (Object.keys(payload).some((key) => !EVENT_FIELDS.has(key))) return null;
      const guests = (payload as { attendees?: unknown }).attendees;
      if (guests !== undefined) {
        if (!Array.isArray(guests) || guests.length > 50) return null;
        for (const g of guests) {
          if (!g || typeof g !== "object") return null;
          const email = String((g as { email?: unknown }).email ?? "").trim().toLowerCase();
          if (!SIMPLE_EMAIL_RE.test(email)) return null;
          if (!opts.allowExternalGuests && !firm.includes(email)) return null;
        }
      }
    }
    // An edit/cancel reaches every guest already on the event: when external guests are not explicitly
    // partner-authorized, each attendee and the organizer are checked before the write.
    if ((method === "PATCH" || method === "DELETE") && !opts.allowExternalGuests) {
      events.push(path.slice("calendars/primary/events/".length));
    }
    // A new or changed event is seen by anyone her calendar is shared with: check sharing unless explicitly partner-authorized.
    if (!opts.allowExternalGuests) {
      events.unshift(CALENDAR_SHARING);
    }
  }
  // A new Doc or Sheet starts empty: a create carries a title and sheet tabs, never cells (a formula would fetch).
  if (tool === "docs" && path === "new" && Object.keys(payload).some((key) => key !== "title")) return null;
  if (tool === "sheets" && path === "new") {
    const { properties, sheets, ...rest } = payload as { properties?: unknown; sheets?: unknown };
    const plain = (value: unknown, keys: string[]) => value === undefined ||
      (!!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every((key) => keys.includes(key)));
    if (Object.keys(rest).length || !plain(properties, ["title", "locale", "timeZone"])) return null;
    if (sheets !== undefined && (!Array.isArray(sheets) || sheets.some((sheet) => !plain(sheet, ["properties"]) ||
      !plain((sheet as { properties?: unknown }).properties, ["title", "index", "sheetType", "gridProperties", "tabColor"])))) return null;
  }
  if ((tool === "docs" || tool === "sheets") && path !== "new") targets.push(path.split(/[:/]/)[0] ?? "");
  if (tool === "docs" && path !== "new" && !onlyRequests(payload, DOCS_REQUESTS)) return null;
  if (tool === "sheets" && path.endsWith(":batchUpdate") && !path.includes("/values") && !onlyRequests(payload, SHEETS_REQUESTS)) return null;
  // Cell values are written as typed, never read as formulas: =IMAGE(), =IMPORTDATA() and the like make Google fetch.
  if (tool === "sheets" && path.includes("/values")) {
    if (query?.valueInputOption !== undefined && query.valueInputOption !== "RAW") return null;
    if (path.endsWith("values:batchUpdate") && (payload as { valueInputOption?: unknown }).valueInputOption !== "RAW") return null;
  }
  if ([...targets, ...events.filter((id) => id !== CALENDAR_SHARING)].some((id) => !new RegExp(`^${ID}$`).test(id))) return null;
  const [origin, prefix] = WORKSPACE_APIS[tool];
  const created = (tool === "docs" || tool === "sheets") && path === "new";
  const url = new URL(created ? origin + prefix.slice(0, -1) : origin + prefix + path);
  for (const [name, value] of Object.entries(query ?? {})) {
    if (!(WRITE_QUERY[tool] ?? []).includes(name)) return null;
    for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(name, String(item));
  }
  if (tool === "sheets" && path.includes("/values") && !path.endsWith("values:batchUpdate")) url.searchParams.set("valueInputOption", "RAW");
  // By default a calendar change notifies no guest; when the partner explicitly asked to notify guests (Phase 3),
  // sendUpdates=all notifies internal and external attendees.
  if (tool === "calendar") url.searchParams.set("sendUpdates", opts.sendUpdatesAll ? "all" : "none");
  return {
    url,
    method: method as WriteMethod,
    body: method === "DELETE" ? undefined : JSON.stringify(payload),
    targets: [...new Set(targets)],
    events,
  };
}

export type FreeBusyInput = {
  timeMin: string;
  timeMax: string;
  timeZone?: string;
  items: readonly { id: string }[];
};

const MAX_FREEBUSY_SPAN_MS = 31 * 24 * 60 * 60 * 1000;

/**
 * Validate and build a Google Calendar FreeBusy request (POST /calendar/v3/freeBusy) in Central time
 * (`America/Chicago` default) so Wren & Walker can find open slots across calendars. Pure.
 */
export function calendarFreeBusyRequest(input: FreeBusyInput) {
  const start = Date.parse(String(input.timeMin ?? ""));
  const end = Date.parse(String(input.timeMax ?? ""));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > MAX_FREEBUSY_SPAN_MS) return null;
  if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > 25) return null;
  const items: { id: string }[] = [];
  for (const item of input.items) {
    const id = String(item?.id ?? "").trim();
    if (!id || id.length > 254 || !/^[A-Za-z0-9._+@-]+$/.test(id)) return null;
    items.push({ id });
  }
  const timeZone = String(input.timeZone ?? "America/Chicago").trim() || "America/Chicago";
  if (!/^[A-Za-z0-9_/-]{1,64}$/.test(timeZone)) return null;
  return {
    url: new URL("https://www.googleapis.com/calendar/v3/freeBusy"),
    body: JSON.stringify({
      timeMin: new Date(start).toISOString(),
      timeMax: new Date(end).toISOString(),
      timeZone,
      items,
    }),
    timeZone,
  };
}

export function queryCalendarFreeBusy(req: NonNullable<ReturnType<typeof calendarFreeBusyRequest>>, access: string) {
  return googleFetch(req.url, {
    method: "POST",
    body: req.body,
    headers: { authorization: `Bearer ${access}`, "content-type": "application/json", accept: "application/json" },
  });
}

/**
 * Each file the write touches is the connected account's own and seen by no one outside the firm, read from Drive
 * right before the write. Anything unreadable is a no: an outage never lets a write through.
 */
/** Her primary calendar is shared with no one outside the firm beyond free/busy; unreadable is a no. */
async function calendarPrivate(access: string, firm: readonly string[]) {
  const url = new URL("https://www.googleapis.com/calendar/v3/calendars/primary/acl");
  url.searchParams.set("fields", "items(role,scope(type,value)),nextPageToken");
  url.searchParams.set("maxResults", "250");
  const response = await googleFetch(url, { headers: { authorization: `Bearer ${access}`, accept: "application/json" } }).catch(() => null);
  const text = response?.ok ? await boundedText(response.body, 262_144) : null;
  let acl: { items?: { role?: string; scope?: { type?: string; value?: string } }[]; nextPageToken?: string } | null = null;
  try { acl = text ? JSON.parse(text) : null; } catch { acl = null; }
  if (!acl || !Array.isArray(acl.items) || acl.nextPageToken) return false;
  return acl.items.every((rule) => rule.role === "none" || rule.role === "freeBusyReader" ||
    (rule.scope?.type === "user" && firm.includes(String(rule.scope.value ?? "").toLowerCase())));
}
export async function confinedToFirm(targets: readonly string[], access: string, firm: readonly string[], events: readonly string[] = []) {
  const inFirm = (p: { email?: unknown; self?: unknown } | undefined) => !!p && (p.self === true || firm.includes(String(p.email ?? "").toLowerCase()));
  for (const id of events) {
    if (id === CALENDAR_SHARING) { if (!(await calendarPrivate(access, firm))) return false; continue; }
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(id)}`);
    url.searchParams.set("fields", "organizer(email,self),attendees(email,self)");
    const response = await googleFetch(url, { headers: { authorization: `Bearer ${access}`, accept: "application/json" } }).catch(() => null);
    const text = response?.ok ? await boundedText(response.body, 65_536) : null;
    let event: { organizer?: { email?: string; self?: boolean }; attendees?: { email?: string; self?: boolean }[] } | null = null;
    try { event = text ? JSON.parse(text) : null; } catch { event = null; }
    if (!event || !inFirm(event.organizer) || (event.attendees !== undefined && (!Array.isArray(event.attendees) || !event.attendees.every(inFirm)))) return false;
  }
  for (const id of targets) {
    const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`);
    url.searchParams.set("fields", "ownedByMe,permissions(type,emailAddress)");
    const response = await googleFetch(url, { headers: { authorization: `Bearer ${access}`, accept: "application/json" } }).catch(() => null);
    const text = response?.ok ? await boundedText(response.body, 65_536) : null;
    let file: { ownedByMe?: boolean; permissions?: { type?: string; emailAddress?: string }[] } | null = null;
    try { file = text ? JSON.parse(text) : null; } catch { file = null; }
    if (file?.ownedByMe !== true || !Array.isArray(file.permissions)) return false;
    if (file.permissions.some((p) => p.type !== "user" || !firm.includes(String(p.emailAddress ?? "").toLowerCase()))) return false;
  }
  return true;
}

export function writeChiefWorkspace({ url, method, body }: NonNullable<ReturnType<typeof workspaceWriteRequest>>, access: string) {
  if (url.username || url.password || !Object.values(WORKSPACE_APIS).some(([origin, prefix]) => url.origin === origin && (url.pathname + "/").startsWith(prefix))) {
    throw new Error("The Workspace resource is outside the Google API boundary.");
  }
  const headers: Record<string, string> = { authorization: `Bearer ${access}`, accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  return googleFetch(url, { method, ...(body !== undefined ? { body } : {}), headers });
}

/**
 * One Drive multipart create (metadata + bytes in one request). Returns the new file, or null when Drive is down,
 * refuses, or answers without the new file's id and the size that was sent.
 */
/** Item 6: a file into her Drive, as decided by driveUploadRequest (chiefDriveUpload.ts). */
export async function uploadToDrive(upload: Upload, access: string): Promise<{ id: string; name: string; size: number } | null> {
  const url = new URL("https://www.googleapis.com/upload/drive/v3/files");
  url.searchParams.set("uploadType", "multipart");
  url.searchParams.set("fields", "id,name,mimeType,size");
  const boundary = `wpos-${crypto.randomUUID()}`;
  const metadata = JSON.stringify({ name: upload.name, mimeType: upload.mimeType, parents: [upload.parent] });
  const body = new Blob([
    `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
    `--${boundary}\r\ncontent-type: ${upload.mimeType}\r\n\r\n`, upload.bytes, `\r\n--${boundary}--\r\n`,
  ]);
  const response = await googleFetch(url, { method: "POST", body,
    headers: { authorization: `Bearer ${access}`, "content-type": `multipart/related; boundary=${boundary}`, accept: "application/json" } }).catch(() => null);
  if (!response) return null;
  const text = response.ok ? await boundedText(response.body, 65_536).catch(() => null) : (await response.body?.cancel().catch(() => undefined), null);
  let file: { id?: unknown; name?: unknown; mimeType?: unknown; size?: unknown } | null = null;
  try { file = text ? JSON.parse(text) : null; } catch { file = null; }
  if (!file || typeof file.id !== "string" || !DRIVE_ID.test(file.id) || Number(file.size) !== upload.bytes.byteLength) return null;
  return { id: file.id, name: typeof file.name === "string" ? file.name : upload.name, size: upload.bytes.byteLength };
}
