/**
 * What an approval card for a sponsor email shows (24 Dec 2026). The partner approves the exact words here, so the
 * card reads them from the request that will be sent, the same way the send does, never from the card's summary.
 */
import { TLC_BRAND_SALES_JOB } from "../../shared/policy/outsideEmail";
import type { ApprovalEmail } from "../../shared/tlc/approvalEmail";
import { withBrandFooter } from "../../shared/tlc/brandFooter";
import { TLC_OWNER } from "../../shared/tlc/learningClub";
import type { Env } from "../env";
import { brandSendingHold } from "./tlcSendGuard";
import { followUpNote } from "./tlcWords";

interface CardRef { action_key: string; object_type: string; object_id: string }
interface RequestRow { destination: string; payload_json: string }

/** The sponsor email this card decides, or null for every other kind of card. A failed read throws. */
async function brandRequest(env: Env, card: CardRef): Promise<RequestRow | null> {
  if (card.action_key !== "effect.email.send" || card.object_type !== "external_effect_request") return null;
  return env.WP_OS_DB.prepare("SELECT destination, payload_json FROM external_effect_request WHERE id = ?1 AND outside_job = ?2")
    .bind(card.object_id, TLC_BRAND_SALES_JOB).first<RequestRow>();
}

/** Why a partner's yes on this card would not count now, or null. Other cards are never held by the sponsor switch. */
export async function brandApprovalHold(env: Env, card: CardRef, now: Date = new Date()): Promise<string | null> {
  return (await brandRequest(env, card)) ? brandSendingHold(env, now) : null;
}

export async function brandApprovalEmail(env: Env, card: CardRef, now: Date = new Date()): Promise<ApprovalEmail | null> {
  const request = await brandRequest(env, card);
  if (!request) return null;
  let payload: { subject?: unknown; text?: unknown; body?: unknown; cc?: unknown; attachments?: unknown };
  try {
    payload = JSON.parse(request.payload_json) as typeof payload;
  } catch {
    return null;
  }
  const words = payload.text ?? payload.body;
  if (typeof words !== "string") return null;
  const drip = await env.WP_OS_DB.prepare("SELECT deal_id, step FROM tlc_drip_message WHERE effect_request_id = ?1")
    .bind(card.object_id).first<{ deal_id: string; step: number }>();
  return {
    from: `${TLC_OWNER.name} <${TLC_OWNER.email}>`,
    to: request.destination,
    // The same addresses the send copies (effects/executor.ts).
    cc: (Array.isArray(payload.cc) ? payload.cc : []).map((a) => String(a).trim().toLowerCase()).filter((a) => /^[^\s@<>,]+@[^\s@<>,]+\.[a-z]{2,}$/.test(a)),
    subject: typeof payload.subject === "string" ? payload.subject : "(no subject)",
    text: withBrandFooter(words),
    followupNote: drip ? await followUpNote(env, drip.deal_id, drip.step) : null,
    attachments: (Array.isArray(payload.attachments) ? payload.attachments : []).map((a) => String((a as { filename?: unknown })?.filename ?? "")).filter(Boolean),
    hold: await brandSendingHold(env, now),
  };
}
