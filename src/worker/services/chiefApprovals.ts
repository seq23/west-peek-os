/*
 * ONE-TAP APPROVALS FOR A CHIEF'S ACTIONS (her yes, 28 Nov 2026: "send/post/pay/delete/accept terms/account settings
 * need her one tap by email … never money"; "limits change by her one tap, not Wren's say-so").
 *
 *   request  the chief names the exact action; the owner gets one email with one Approve link.
 *   decide   the link opens a page (a GET changes nothing: mail scanners prefetch links); its button posts back.
 *   use      the chief repeats the exact action; it goes through once, only if this chief's identical action was
 *            approved and has not expired. A pay is refused here even when approved, and the owner is told.
 *
 * The link is `<id>.<token>.<signature>`: a random single-use token stored only as a hash (the preview lane's helpers),
 * signed with HMAC-SHA256 over the id, chief, action hash, expiry and token. The signing key is derived (HKDF) from
 * the Worker secret WP_OS_SECRET_HANDOFF_KEY under its own label; with no key nothing can be asked, so the action is
 * "couldn't ask", never done.
 */
import { z } from "zod";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { PARTNERS } from "../../shared/registry/partners";
import { approvalExpiry, hashApprovalToken, mintApprovalToken, readApprovalToken } from "../../shared/work/previewLane";
import type { Env } from "../env";
import { appendEvent } from "../events";
import type { RouteContext } from "../router";
import { formatExternalEmailApproval, sendPartnerEmail } from "./execEmail";
import { resolveFirmUser } from "../auth";
import { escapeHtml, htmlPage } from "./previewApproval";
import { BOTH_WHY, NEEDS_BOTH } from "./bothPartners";
import { SPONSOR_LANE_ONLY, WHY_SPONSOR_ONLY, WHY_SPONSOR_UNREADABLE } from "./sponsorMailGate";

export const APPROVAL_KINDS = ["send", "post", "pay", "delete", "accept_terms", "account_settings", "site_action", "agent_limits"] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
/** The owner: she runs West Peek OS and holds every one-tap approval (her rulings, 28 Nov 2026). */
const OWNER = PARTNERS.find((partner) => partner.firstName === "Sequoia")!;
const OS_BASE = "https://os.joinwestpeek.com";
const KIND_WORDS: Record<ApprovalKind, string> = {
  send: "send", post: "post", pay: "pay", delete: "delete", accept_terms: "accept terms", account_settings: "change an account setting",
  site_action: "act on an Ask-me-first site", agent_limits: "change a managed agent's limits",
};

/** JSON with every object's keys sorted, so the same action always hashes the same. Pure. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as object).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

async function hex(bytes: ArrayBuffer) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The action's identity: the chief, the kind, the exact action and (for Walker) the Scooter email that allowed it. */
export async function actionHash(chief: string, kind: string, action: unknown, messageId: string | null = null) {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical({ chief, kind, action, messageId }))));
}

async function signingKey(env: Env): Promise<CryptoKey | null> {
  const raw = (env as unknown as Record<string, unknown>).WP_OS_SECRET_HANDOFF_KEY;
  if (typeof raw !== "string" || !raw) return null;
  let secret: Uint8Array;
  try { secret = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)); } catch { return null; }
  if (secret.length < 32) return null;
  const base = await crypto.subtle.importKey("raw", secret as unknown as BufferSource, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: new TextEncoder().encode("wpos-chief-approval-link-v1") },
    base, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign", "verify"]);
}

const b64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const unb64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const signed = (row: { id: string; chief_id: string; action_hash: string; expires_at: string }, token: string) =>
  new TextEncoder().encode(`${row.id}|${row.chief_id}|${row.action_hash}|${row.expires_at}|${token}`);

interface Row { id: string; chief_id: string; work_card_id: string | null; kind: ApprovalKind; action_hash: string; action_json: string; what: string;
  token_hash: string; expires_at: string; status: string; refused_reason?: string | null; yes_message_id: string | null; approver_email?: string | null; effect_kind: "chief_reply" | "chief_calendar_rsvp" | null }

export interface ApprovalRequest { chief: string; cardId: string | null; kind: ApprovalKind; action: unknown; what: string; messageId?: string | null;
  /** Who taps: a partner's address (a reply from Scooter's mailbox asks Scooter). Absent: the owner, as before. */
  approver?: string;
  effect?: { kind: "chief_reply"; id: string; preview: { from: string; to: string; cc: string | null; subject: string; body: string } }
    | { kind: "chief_calendar_rsvp" } }

/** Ask the owner. Returns the approval id once the email is sent; an unsent email leaves nothing to tap. */
export async function requestChiefApproval(env: Env, input: ApprovalRequest, now = new Date()) {
  const chief = chiefSessionFor(input.chief);
  const key = await signingKey(env);
  if (!chief || !key) return { ok: false, code: "APPROVAL_COULD_NOT_ASK" } as const;
  const hash = await actionHash(input.chief, input.kind, input.action, input.messageId ?? null);
  const open = await env.WP_OS_DB.prepare(`SELECT id FROM chief_action_approval WHERE chief_id = ?1 AND action_hash = ?2 AND status = 'PENDING'
      AND expires_at > ?3 AND effect_kind IS ?4`).bind(input.chief, hash, now.toISOString(), input.effect?.kind ?? null).first<string>("id");
  // The same action asked twice is one email: the owner is never nagged by a chief retrying.
  if (open) return { ok: true, approval: open, already: true } as const;
  const id = `cap_${crypto.randomUUID()}`;
  const token = mintApprovalToken();
  const expires = approvalExpiry(now);
  const row = { id, chief_id: input.chief, action_hash: hash, expires_at: expires };
  const signature = b64url(await crypto.subtle.sign("HMAC", key, signed(row, token)));
  const actionJson = input.effect ? canonical(input.action) : canonical(input.action).slice(0, 12_000);
  const approver = PARTNERS.find((partner) => partner.email.toLowerCase() === input.approver?.toLowerCase()) ?? OWNER;
  const insert = env.WP_OS_DB.prepare(`INSERT INTO chief_action_approval (id, chief_id, work_card_id, kind, action_hash, action_json, what, yes_message_id, token_hash, expires_at, approver_email, effect_kind)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`).bind(id, input.chief, input.cardId, input.kind, hash, actionJson, input.what.slice(0, 300),
    input.messageId ?? null, await hashApprovalToken(token), expires, approver === OWNER ? null : approver.email.toLowerCase(), input.effect?.kind ?? null);
  if (input.effect?.kind === "chief_reply") {
    await env.WP_OS_DB.batch([insert, env.WP_OS_DB.prepare("UPDATE chief_reply SET approval_id = ?2 WHERE id = ?1 AND state = 'WAITING'")
      .bind(input.effect.id, id)]);
  } else {
    await insert.run();
  }
  const link = `${OS_BASE}/api/chief-approve/${id}.${token}.${signature}`;
  const name = chief.employee.name;
  const pay = input.kind === "pay";
  const preview = input.effect?.kind === "chief_reply" ? input.effect.preview : null;
  const laidOut = preview ? formatExternalEmailApproval(preview) : null;
  // A new email shares the reply's layout; its action names the correspondence row.
  const noun = (input.action as { correspondence?: unknown } | null)?.correspondence ? "new email" : "reply";
  const previewText = laidOut ? `${name} asks you to approve this exact ${noun}. Review and approve, or decline: ${link}\n\n${laidOut.block}` : "";
  const out = await sendPartnerEmail(env, {
    kind: "approval_request",
    to: approver.email, objectType: "chief_action_approval", objectId: id, firmScope: "west-peek", actorId: input.chief,
    ...(preview ? { externalEmailApproval: preview } : {}),
    events: { sent: "chief.approval_emailed", notSent: "chief.approval_not_emailed" },
    email: {
      employee: name, what: `${name} asks to ${KIND_WORDS[input.kind]}`,
      tldr: pay ? `${name} wanted to pay. Agents never pay, even if you approve; pay it yourself if it is right.` : `${name} wants to ${KIND_WORDS[input.kind]}: ${input.what}`,
      ask: pay ? null : { reply: `Tap Approve to let ${name} do exactly this, once`, ifSilent: `${name} does not do it, and the link stops working in 72 hours` },
      sections: [
        { label: "What I want to do", bullets: [input.what, `Kind: ${KIND_WORDS[input.kind]}. The exact action is below the line.`] },
        { label: "Your call", bullets: pay ? ["Agents never pay. Tapping Approve only records your answer.", `The link: ${link}`]
          : [`Approve, once: ${link}`, "Opening the link changes nothing; the button on the page does. It works once and for 72 hours."] },
      ],
      details: actionJson,
      ...(laidOut ? { laidOut: { subject: laidOut.subject.slice(0, 140), text: previewText, html: `<pre>${escapeHtml(previewText)}</pre><p><a href="${escapeHtml(link)}">Review ${noun}</a></p>` } } : {}),
    },
  });
  if (!out.sent) {
    await env.WP_OS_DB.prepare("UPDATE chief_action_approval SET status = 'REFUSED', refused_reason = 'NOT_EMAILED' WHERE id = ?1").bind(id).run();
    return { ok: false, code: "APPROVAL_COULD_NOT_ASK", reason: out.reason } as const;
  }
  return { ok: true, approval: id } as const;
}

/** The chief repeats the exact action: once, only if approved, unexpired and this chief's. Pay never. */
export async function useChiefApproval(env: Env, input: { chief: string; kind: ApprovalKind; action: unknown; messageId?: string | null }, now = new Date()) {
  if (input.kind === "pay") return { ok: false, code: "NEVER_MONEY" } as const;
  const hash = await actionHash(input.chief, input.kind, input.action, input.messageId ?? null);
  const out = await env.WP_OS_DB.prepare(`UPDATE chief_action_approval SET status = 'USED', used_at = ?3
      WHERE id = (SELECT id FROM chief_action_approval WHERE chief_id = ?1 AND action_hash = ?2 AND status = 'APPROVED' AND kind <> 'pay' AND effect_kind IS NULL
        AND expires_at > ?3 ORDER BY created_at LIMIT 1) AND status = 'APPROVED'`).bind(input.chief, hash, now.toISOString()).run();
  if (!out.meta.changes) return { ok: false, code: "NOT_APPROVED" } as const;
  await appendEvent(env, { eventType: "chief.approval_used", actorType: "ai_employee", actorId: input.chief, objectType: "chief_action_approval",
    objectId: hash.slice(0, 32), payload: { kind: input.kind } });
  return { ok: true } as const;
}

/** The row a link names, or why not. Verifies the signature before anything else is believed. */
export async function approvalByLink(env: Env, link: string, now = new Date()): Promise<{ row: Row | null; refusal: string | null }> {
  const [id, rawToken, signature, extra] = String(link).split(".");
  const token = readApprovalToken(rawToken);
  if (extra !== undefined || !id || !/^cap_[0-9a-f-]{36}$/.test(id) || !token || !signature) return { row: null, refusal: null };
  const row = await env.WP_OS_DB.prepare("SELECT * FROM chief_action_approval WHERE id = ?1").bind(id).first<Row>();
  const key = await signingKey(env);
  if (!row || !key) return { row: null, refusal: null };
  let valid = false;
  try { valid = await crypto.subtle.verify("HMAC", key, unb64url(signature) as unknown as BufferSource, signed(row, token)); } catch { valid = false; }
  if (!valid || (await hashApprovalToken(token)) !== row.token_hash) return { row: null, refusal: null };
  if (row.refused_reason === "OTHER_PARTNER_DECLINED") return { row, refusal: "the other partner already declined this, so it was not sent." };
  if (row.status !== "PENDING") return { row, refusal: "this link has already been used." };
  if (row.expires_at <= now.toISOString()) return { row, refusal: "this link has expired. Nothing was done." };
  return { row, refusal: null };
}

async function isEffectApprover(ctx: RouteContext, row: Row) {
  if (!row.effect_kind) return true;
  const identity = await resolveFirmUser(ctx.request, ctx.env);
  const approver = PARTNERS.find((partner) => partner.email.toLowerCase() === row.approver_email) ?? OWNER;
  return identity?.id === approver.firmUserId && identity.roles.includes("MANAGING_PARTNER");
}

const notOurs = () => htmlPage("Nothing to do", "<h1>Nothing to do</h1><p>That link is not one of ours. Nothing was done.</p>", 404);

/** GET /api/chief-approve/:token — shows the exact action and two buttons. Changes nothing. */
export async function handleOpenChiefApproval(ctx: RouteContext): Promise<Response> {
  const { row, refusal } = await approvalByLink(ctx.env, ctx.params.token!);
  if (!row || !await isEffectApprover(ctx, row)) return notOurs();
  if (refusal) return htmlPage("Nothing to do", `<h1>Nothing to do</h1><p>${escapeHtml(refusal)}</p>`, 409);
  const name = chiefSessionFor(row.chief_id)?.employee.name ?? "Your chief of staff";
  const post = `/api/chief-approve/${encodeURIComponent(ctx.params.token!)}/decide`;
  return htmlPage(`${name}: ${KIND_WORDS[row.kind]}`, `<h1>${escapeHtml(name)} asks to ${escapeHtml(KIND_WORDS[row.kind])}</h1>
    <p class="lede">${escapeHtml(row.what)}</p>
    ${row.kind === "pay" ? "<p><strong>Agents never pay.</strong> Approving only records your answer; pay it yourself if it is right.</p>" : ""}
    <form method="post" action="${post}">
      <button name="action" value="APPROVE" class="go">Approve, once</button>
      <button name="action" value="DECLINE" class="quiet">Decline</button>
    </form>
    <h2>The exact action</h2><pre>${escapeHtml(row.action_json)}</pre>`);
}

/** POST /api/chief-approve/:token/decide — her tap. Single use: the PENDING row changes once or not at all. */
export async function handleDecideChiefApproval(ctx: RouteContext): Promise<Response> {
  const { row, refusal } = await approvalByLink(ctx.env, ctx.params.token!);
  if (!row || !await isEffectApprover(ctx, row)) return notOurs();
  if (refusal) return htmlPage("Nothing to do", `<h1>Nothing to do</h1><p>${escapeHtml(refusal)}</p>`, 409);
  const form = await ctx.request.formData().catch(() => null);
  const choice = String(form?.get("action") ?? "");
  if (choice !== "APPROVE" && choice !== "DECLINE") return htmlPage("Nothing to do", "<h1>Nothing to do</h1><p>Choose Approve or Decline.</p>", 400);
  const pay = row.kind === "pay";
  const status = choice === "DECLINE" ? "DECLINED" : pay ? "REFUSED" : "APPROVED";
  const now = new Date().toISOString();
  const out = await ctx.env.WP_OS_DB.prepare(`UPDATE chief_action_approval SET status = ?2, decided_at = ?3, refused_reason = ?4
      WHERE id = ?1 AND status = 'PENDING' AND expires_at > ?3`).bind(row.id, status, now, pay && choice === "APPROVE" ? "NEVER_MONEY" : null).run();
  if (!out.meta.changes) return htmlPage("Nothing to do", "<h1>Nothing to do</h1><p>This link has already been used.</p>", 409);
  const tapper = PARTNERS.find((partner) => partner.email.toLowerCase() === row.approver_email) ?? OWNER;
  await appendEvent(ctx.env, { eventType: pay && choice === "APPROVE" ? "chief.approval_pay_refused" : `chief.approval_${status.toLowerCase()}`,
    actorType: "firm_user", actorId: tapper.firmUserId, objectType: "chief_action_approval", objectId: row.id, payload: { kind: row.kind, chief: row.chief_id } });
  const name = chiefSessionFor(row.chief_id)?.employee.name ?? "Your chief of staff";
  // A NEW EMAIL (chiefNewMail.ts): each partner taps their own link; it goes with the last yes that is needed.
  if (row.effect_kind === "chief_reply" && JSON.parse(row.action_json).correspondence) {
    const { decideNewMail } = await import("./chiefNewMail");
    const result = await decideNewMail(ctx.env, row.action_json, status === "APPROVED");
    if (result === "declined") return htmlPage("Declined", `<h1>Declined</h1><p>${escapeHtml(name)} will keep the email unsent.</p>`);
    if (result === "waiting") return htmlPage("Recorded", "<h1>Recorded</h1><p>This one needs both partners. It goes when the other partner says yes.</p>");
    if (result === "stale") return htmlPage("Nothing to do", "<h1>Nothing to do</h1><p>This draft was replaced or already sent. Your tap sent nothing.</p>", 409);
    if (typeof result === "object") {
      const why = result.refused === WHY_SPONSOR_ONLY || result.refused === WHY_SPONSOR_UNREADABLE ? result.refused : "the send was refused before anything left";
      return htmlPage("Not sent", `<h1>Not sent</h1><p>Nothing went out: ${escapeHtml(why)}.</p>`, 409);
    }
    return result === "sent" ? htmlPage("Sent", "<h1>Sent</h1><p>The email was accepted for delivery.</p>")
      : htmlPage("Send unconfirmed", "<h1>Send unconfirmed</h1><p>It could not be confirmed as sent. Check before anyone sends it again.</p>", 502);
  }
  // A REPLY FROM THE PARTNER'S OWN MAILBOX (chiefReplies.ts) goes the moment it is approved: the tap is the send.
  if (row.effect_kind === "chief_reply") {
    const { decideReply } = await import("./chiefReplies");
    const result = await decideReply(ctx.env, row.id, status === "APPROVED");
    if (status === "DECLINED") return htmlPage("Declined", `<h1>Declined</h1><p>${escapeHtml(name)} will keep the reply unsent.</p>`);
    if (result && "already_declined" in result) {
      return htmlPage("Already declined", "<h1>Already declined</h1><p>The other partner declined this, so it was not sent.</p>", 409);
    }
    if (result && "waiting_other" in result) {
      return htmlPage("Recorded", "<h1>Recorded</h1><p>This one needs both partners. It goes when the other partner says yes.</p>");
    }
    if (result && "code" in result && result.code === SPONSOR_LANE_ONLY) return htmlPage("Not sent", `<h1>Not sent</h1><p>Nothing went out: ${escapeHtml(WHY_SPONSOR_ONLY)}.</p>`, 409);
    return result?.sent ? htmlPage("Sent", "<h1>Sent</h1><p>The reply went out on its Gmail thread.</p>")
      : htmlPage("Send unconfirmed", `<h1>Send unconfirmed</h1><p>${escapeHtml(result && "code" in result ? result.code : "The reply could not be located.")}</p>`, 502);
  }
  if (row.effect_kind === "chief_calendar_rsvp") {
    if (status === "DECLINED") return htmlPage("Declined", "<h1>Declined</h1><p>Your calendar response was left as it was.</p>");
    const { decideRsvp } = await import("./chiefReplies");
    const result = await decideRsvp(ctx.env, row.id, row.chief_id, row.action_json);
    if (!result.ok && result.code === NEEDS_BOTH) return htmlPage("Not sent", `<h1>Not sent</h1><p>Your calendar response was left as it was: ${escapeHtml(BOTH_WHY)}.</p>`, 409);
    if (!result.ok && result.code === SPONSOR_LANE_ONLY) return htmlPage("Not sent", `<h1>Not sent</h1><p>Your calendar response was left as it was: ${escapeHtml(WHY_SPONSOR_ONLY)}.</p>`, 409);
    return result.ok ? htmlPage("Response saved", "<h1>Response saved</h1><p>Google Calendar recorded your response.</p>")
      : htmlPage("Response unconfirmed", `<h1>Response unconfirmed</h1><p>${escapeHtml(result.code)}</p>`, 502);
  }
  if (status === "APPROVED" && row.work_card_id) {
    // The chief carries on: the session reruns with the approved action listed (never the page's text) so it can
    // repeat that exact action once.
    const { steerChiefAfterApproval } = await import("./partnerSession");
    await steerChiefAfterApproval(ctx.env, row.work_card_id, row.id).catch(() => null);
  }
  return htmlPage(status === "APPROVED" ? "Approved" : pay ? "Not paid" : "Declined",
    status === "APPROVED" ? `<h1>Approved</h1><p>${escapeHtml(name)} may do exactly this, once. This link will not work again.</p>`
      : pay ? `<h1>Not paid</h1><p>Agents never pay. ${escapeHtml(name)} has been told; pay it yourself if it is right.</p>`
        : `<h1>Declined</h1><p>${escapeHtml(name)} will not do it.</p>`);
}

export const approvalArgs = z.object({
  kind: z.enum(APPROVAL_KINDS),
  action: z.record(z.unknown()),
  what: z.string().trim().min(3).max(300).optional(),
}).strict();
