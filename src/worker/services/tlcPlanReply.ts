/**
 * THE 2027 PLAN'S REPLIES (owner, 24 Dec 2026). Wren writes every answer to a sponsor, in the change after this one
 * (the panel's ruling). Until then a reply on the plan is HELD with nothing to send: no model reads it here, no stored
 * answer is pasted onto it, and it waits for Wren or for her own reply. What stays: the safety holds at the send door,
 * the sheet and its lock on the agreement (shared/tlc/sponsorSheet.ts).
 */
import { finalLockRefusal } from "../../shared/tlc/finalLocks";
import type { Env } from "../env";
import { renderHtmlPdf } from "../effects/htmlPdf";
import { appendEvent } from "../events";
import { brandDisplayName, TLC_BRAND_REPLY_NOTICE_CC_IDS, TLC_OWNER } from "../../shared/tlc/learningClub";
import { isOnePager, ONE_PAGER_PREFIX, sheetFileName, sheetHtml, sheetLockRefusal, sheetRefusal } from "../../shared/tlc/sponsorSheet";
import { isPlanDeal } from "./tlcWords";
import { planMoney } from "./tlcSponsorPlan";
import { talksMoneyOrLockIn, type TermsWords } from "./tlcTermsRead";
import type { Reader } from "./partnerUnderstood";
import { storePdf, type SamplesDeps, type StoredFile } from "./tlcSamples";
import type { TlcDealRow } from "./learningClub";
import type { BrandReplyIntent } from "../../shared/tlc/brandReply";

const WYNN = "aie_wynn";

export const WAITING_FOR_WREN = "waiting for Wren: no answer is written yet, so nothing goes to them. Answer it yourself if it cannot wait, or skip it.";
export const NOT_WRITTEN = "there is no written answer to send: answer this one yourself, or skip it";
export const NO_SHEET = "the one-page sheet is not on this answer, and it goes with the first one";

const storedWords = async (env: Env, dealId: string): Promise<Map<string, string>> =>
  new Map(((await env.WP_OS_DB.prepare("SELECT slot, body FROM tlc_words WHERE deal_id = ?1").bind(dealId).all<{ slot: string; body: string }>()).results ?? [])
    .map((r) => [r.slot, r.body]));

const lockFor = (stored: Map<string, string>) => sheetLockRefusal({ sheet: stored.get("SHEET") ?? null, refundAnswer: stored.get("ANS_NO_HAPPEN") ?? null });

const sheetSent = async (env: Env, dealId: string): Promise<boolean> =>
  (await env.WP_OS_DB.prepare("SELECT 1 AS x FROM tlc_brand_reply WHERE deal_id = ?1 AND state = 'SENT' AND instr(COALESCE(attachments_json, ''), ?2) > 0 LIMIT 1")
    .bind(dealId, ONE_PAGER_PREFIX).first()) !== null;

const filesIn = (json: string | null | undefined): StoredFile[] => {
  try {
    return json ? (JSON.parse(json) as StoredFile[]) : [];
  } catch {
    return [{ key: "", name: "unreadable" }];
  }
};

/** Both partners' recorded yes to this answer, read from the stored row each time: never a caller's word for it. */
export async function bothPartnersSaidYes(env: Env, replyId: string): Promise<boolean> {
  const row = await env.WP_OS_DB.prepare("SELECT round, inputs_json FROM tlc_brand_reply WHERE id = ?1").bind(replyId).first<{ round: string | null; inputs_json: string | null }>();
  if (row?.round !== "PARTNERS") return false;
  let inputs: Record<string, { approved?: unknown } | undefined> = {};
  try { inputs = JSON.parse(row.inputs_json ?? "{}") ?? {}; } catch { return false; }
  return [TLC_OWNER.firmUserId, ...TLC_BRAND_REPLY_NOTICE_CC_IDS].every((id) => inputs[id]?.approved === true);
}

/** `id` names the stored row the yeses are read from; words with no row have none. */
type PlanReplyWords = { id?: string; deal_id: string; kind?: string | null; draft_body?: string | null; attachments_json?: string | null };

/**
 * Why this reply to a plan brand may not be approved or sent, or null. Asked again at approval, at send and by the send
 * guard, so a draft written before the agreement drifted is held too. A CONFIRM (the agreement itself) has its own gates.
 *
 * Money talk and a lock-in pass only with both partners' recorded yes. `beforeTheyAnswer` is the approval screen's
 * question, "could both yeses open this?", so such a draft reaches them; it never sends anything.
 */
export async function planSendRefusal(env: Env, r: PlanReplyWords, opts: { beforeTheyAnswer?: boolean } = {}): Promise<string | null> {
  if (r.kind === "CONFIRM" || !(await isPlanDeal(env, r.deal_id))) return null;
  if (!r.draft_body?.trim()) return NOT_WRITTEN;
  const lock = await lockFor(await storedWords(env, r.deal_id));
  if (lock) return lock;
  const files = filesIn(r.attachments_json);
  if (files.some((f) => !isOnePager(f.name))) return "only the one-page sheet goes to this brand, and this answer carries another file";
  if (files.length === 0 && !(await sheetSent(env, r.deal_id))) return NO_SHEET;
  // The words themselves, as they would leave.
  const brand = (await env.WP_OS_DB.prepare("SELECT brand FROM tlc_deal WHERE id = ?1").bind(r.deal_id).first<string>("brand")) ?? "";
  return finalLockRefusal(r.draft_body, {
    priceUsd: (await planMoney(env)).priceUsd,
    otherBrands: await otherPlanBrands(env, r.deal_id, brandDisplayName(brand)),
    brand: brandDisplayName(brand),
    bothYes: opts.beforeTheyAnswer || (r.id !== undefined && await bothPartnersSaidYes(env, r.id)),
  });
}

/** These words talk money or lock a brand in, so one yes is not enough: the draft goes to both partners. */
export async function needsBothYes(env: Env, r: PlanReplyWords): Promise<boolean> {
  return await planSendRefusal(env, r, { beforeTheyAnswer: true }) === null
    && await planSendRefusal(env, { ...r, id: undefined }) !== null;
}

/**
 * Does her yes on this 2027-plan answer move it to both partners? (owner, 25 Dec 2026: both of them for money and for
 * locking a brand in, and Scooter sees nothing else.) The agreement, a proposal and the lock words always do; anything
 * else is a model's read of their email and our answer together, and no read means both.
 */
export async function planNeedsBoth(env: Env, r: PlanReplyWords & TermsWords, readers: readonly Reader[]): Promise<boolean> {
  if (r.kind === "CONFIRM" || r.kind === "PROPOSAL") return true;
  if (await needsBothYes(env, r)) return true;
  return talksMoneyOrLockIn(env, r, (await planMoney(env)).priceUsd, readers);
}

/** Every other brand the plan has words for, by the name a brand would read. */
async function otherPlanBrands(env: Env, dealId: string, brand: string): Promise<string[]> {
  const rows = (await env.WP_OS_DB.prepare("SELECT DISTINCT brand FROM tlc_deal d WHERE d.id != ?1 AND EXISTS (SELECT 1 FROM tlc_words w WHERE w.deal_id = d.id)")
    .bind(dealId).all<{ brand: string }>()).results ?? [];
  return rows.map((o) => brandDisplayName(o.brand)).filter((b) => b !== brand);
}

/** This brand's sheet as a stored one-page PDF, or why there is none. It is never a sample, so never in tlc_samples. */
export async function makeSheet(env: Env, deal: TlcDealRow, stored: Map<string, string>, deps: SamplesDeps = {}): Promise<StoredFile | string> {
  const text = stored.get("SHEET");
  if (!text) return "no sheet words are stored for this brand";
  const brand = brandDisplayName(deal.brand);
  const refusal = sheetRefusal(text, {
    brand,
    priceUsd: (await planMoney(env)).priceUsd,
    otherBrands: await otherPlanBrands(env, deal.id, brand),
    doneBeforeAnswer: stored.get("ANS_DONE_BEFORE") ?? null,
  });
  if (refusal) return refusal;
  const render = deps.renderPdf ?? ((html: string) => renderHtmlPdf(env, html, { onePage: true }));
  const pdf = await render(sheetHtml(text));
  if (pdf.pdfBase64 === null) return pdf.reason;
  if (pdf.pageCount !== 1) return `the sheet came out at ${pdf.pageCount} pages, not one`;
  return storePdf(env, `tlc/sponsor-sheets/${deal.id}/${crypto.randomUUID()}.pdf`, sheetFileName(brand), "", { renderPdf: async () => pdf });
}

/** Record their reply, held for Wren with an empty answer. An empty answer cannot be approved or sent. */
export async function planReply(
  env: Env,
  a: {
    deal: TlcDealRow;
    msg: { subject: string; receivedAt: string };
    mid: string;
    words: string;
    subject: string;
    recipients: { to: string; cc: string[] };
    intent: BrandReplyIntent;
  },
): Promise<"DRAFTED"> {
  const { deal, intent } = a;
  await env.WP_OS_DB.prepare(
    `INSERT OR IGNORE INTO tlc_brand_reply (id, deal_id, brand_message_id, their_subject, their_text, received_at, intent, draft_subject, draft_body, state, firm_scope,
       held_reason, kind, attachments_json, send_to, send_cc_json)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'DRAFTED', ?10, ?11, 'ANSWER', ?12, ?13, ?14)`,
  ).bind(`tbr_${crypto.randomUUID()}`, deal.id, a.mid, a.msg.subject.slice(0, 300), a.words.slice(0, 8000), a.msg.receivedAt, intent, a.subject.slice(0, 300), "",
    deal.firm_scope, WAITING_FOR_WREN, null, a.recipients.to, a.recipients.cc.length ? JSON.stringify(a.recipients.cc) : null).run();
  await appendEvent(env, {
    eventType: "tlc.brand_reply_drafted", actorType: "ai_employee", actorId: WYNN, objectType: "tlc_deal", objectId: deal.id, firmScope: deal.firm_scope,
    payload: { intent, plan: true, held: true },
  });
  return "DRAFTED";
}
