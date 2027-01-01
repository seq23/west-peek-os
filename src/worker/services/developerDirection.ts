import type { Env } from "../env";
import { json, type RouteContext } from "../router";
import { appendEvent } from "../events";
import { executeOutsideEmailTest } from "../effects/executor";
import { alarmGateUnreadable } from "./gateAlarm";
import { LANDING_HANDED_OUT } from "../ai/subscriptionSeats";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../auth";
import { partnerByEmail, partnerByFirmUserId, partnerFor, type Partner } from "../../shared/registry/partners";
import { messageReference, replySubject } from "../../shared/email/thread";
import { previewFirstFor } from "../../shared/work/previewLane";
import { OUTBOUND_ATTACHMENTS_MAX_BYTES, type EmailAttachment } from "../effects/emailTransport";
import { readApprovalReply } from "../../shared/work/approvalReply";
import { partnerActionEmail } from "../../shared/email/partnerAction";
import { WEB_PROPERTY_CHANGE_KIND } from "../../shared/work/localJobs";
import { PARTNER_ANSWER_MAX } from "../../shared/work/blocks";
import { approverNamedIn } from "../../shared/work/partnerOwnership";
import { clearCopiedCc } from "./ccPartners";
import { stripLateThreadPrefix } from "../../shared/work/approvalReply";

/**
 * THE DEVELOPER MAY DIRECT ANY JOB (owner ruling, 13 Nov 2026, #363; migration 0301).
 *
 * A partner asked for a website and a dashboard; the job left the dashboard out. The owner said
 * "build it now" and the OS answered, correctly by its own rule, that only the partner who asked may
 * change his job (0241). Her ruling: "i like the safety rule but i should have a developer role that
 * bypasses it … i should be able to direct any job as the developer host of west peek os."
 *
 * So the rule stands for every partner, and one role sits above it for ONE thing:
 *
 *   · WHO. A firm user holding the DEVELOPER role (granted by migration 0301 to the owner, and by
 *     nothing else). A Managing Partner without it is refused exactly as before.
 *   · WHAT. A WORK INSTRUCTION: a reply that reads as "changes: …". Never an approval of a plan or
 *     a preview, never publish, land or force, never anything that sends outside the firm or
 *     spends: those are read only from the partner the OS already requires, and a developer's
 *     "approved" on another partner's job lands nothing.
 *   · HOW. In the OS (the card's "Answer it"), by email reply on the job's thread, or THE TAIL DOOR
 *     below: when she tells her partner tail (Claude) what a job should do, the tail enters it through
 *     `POST /api/work-cards/:id/developer-changes` as the Mac's own identity. That is recorded for
 *     what it is: `tail:<her id>` on the answer, "Sequoia (developer), through the partner tail
 *     (Claude)" in the card's history, and an event with the words and the time. `tail:…` is not a
 *     partner's id, so nothing that checks for the requesting partner can ever mistake it for one.
 */
export const DEVELOPER_ROLE = "DEVELOPER";
export const TAIL_PREFIX = "tail:";

export interface Director {
  partner: Partner;
  viaTail: boolean;
  /** "Sequoia (developer)" or "Sequoia (developer), through the partner tail (Claude)". */
  label: string;
}

export async function holdsDeveloper(env: Env, firmUserId: string): Promise<boolean> {
  const row = await env.WP_OS_DB.prepare(
    "SELECT 1 AS ok FROM firm_user_role fur JOIN role r ON r.id = fur.role_id JOIN firm_user fu ON fu.id = fur.firm_user_id WHERE fur.firm_user_id = ?1 AND r.key = ?2 AND fu.status = 'ACTIVE' LIMIT 1",
  )
    .bind(firmUserId, DEVELOPER_ROLE)
    .first<{ ok: number }>();
  return Boolean(row);
}

/** Who directed this, when it is the developer (herself, or through her tail); null for anyone else. Fails closed. */
export async function developerDirector(env: Env, answeredBy: string | null | undefined): Promise<Director | null> {
  const raw = String(answeredBy ?? "");
  const viaTail = raw.startsWith(TAIL_PREFIX);
  const partner = partnerByFirmUserId(viaTail ? raw.slice(TAIL_PREFIX.length) : raw);
  if (!partner) return null;
  try {
    if (!(await holdsDeveloper(env, partner.firmUserId))) return null;
  } catch {
    return null;
  }
  return { partner, viaTail, label: `${partner.firstName} (developer)${viaTail ? ", through the partner tail (Claude)" : ""}` };
}

/** Is this text a work instruction and nothing else? "changes: …" only; an approval, publish, preview or force is not. */
export function isWorkInstruction(text: string | null | undefined): boolean {
  return readApprovalReply(text).kind === "CHANGES";
}

/** The one person the Mac's developer doors speak for, or the refusal to send back. */
async function developerAtTheDoor(env: Env): Promise<Director | Response> {
  const dev = await env.WP_OS_DB.prepare(
    "SELECT fu.id FROM firm_user fu JOIN firm_user_role fur ON fur.firm_user_id = fu.id JOIN role r ON r.id = fur.role_id WHERE r.key = ?1 AND fu.status = 'ACTIVE' ORDER BY fu.id",
  )
    .bind(DEVELOPER_ROLE)
    .all<{ id: string }>();
  const holders = dev.results ?? [];
  if (holders.length !== 1) return json({ error: "no_developer", detail: `${holders.length} people hold the developer role; this door speaks for exactly one` }, { status: 409 });
  const director = await developerDirector(env, `${TAIL_PREFIX}${holders[0]!.id}`);
  return director ?? json({ error: "no_developer", detail: "the developer is not a partner on the registry" }, { status: 409 });
}

/**
 * POST /api/work-cards/:id/developer-close { verified } — A website job whose PR was merged by hand is closed with what
 * was read on the live site (`closeMergedOutside`). The Mac's own identity only; it approves nothing and emails nobody.
 */
export async function handleDeveloperClose(ctx: RouteContext): Promise<Response> {
  if (ctx.identity?.email.toLowerCase() !== SUBSCRIPTION_CLAIMER_EMAIL) return json({ error: "forbidden", detail: "this door is the Mac's own identity only" }, { status: 403 });
  const body = (await ctx.request.json().catch(() => null)) as { verified?: unknown } | null;
  const verified = typeof body?.verified === "string" ? body.verified.trim().slice(0, 1000) : "";
  if (verified.length < 20) return json({ error: "invalid_input", detail: "verified is required: which live page was read and what was seen there" }, { status: 400 });
  const director = await developerAtTheDoor(ctx.env);
  if (director instanceof Response) return director;
  const { closeMergedOutside } = await import("./webPropertyChange");
  const closed = await closeMergedOutside(ctx.env, ctx.params.id ?? "", verified, director.label);
  if (!closed.ok) return json({ error: "not_closed", detail: closed.detail }, { status: 409 });
  return json({ ok: true, card_id: ctx.params.id, merge_sha: closed.merge_sha, closed_as: director.label });
}

/**
 * POST /api/work-cards/:id/developer-changes { changes } — THE TAIL DOOR. The Mac's own service
 * identity only. It speaks for the developer and for nobody else, and only in work instructions:
 * the words are stored as "changes: …", and anything that reads as an approval, a publish, a
 * preview request or a force is refused before it is written.
 */
export async function handleDeveloperChanges(ctx: RouteContext): Promise<Response> {
  if (ctx.identity?.email.toLowerCase() !== SUBSCRIPTION_CLAIMER_EMAIL) return json({ error: "forbidden", detail: "this door is the Mac's own identity only; a partner uses the card or replies by email" }, { status: 403 });
  const cardId = ctx.params.id ?? "";
  const body = (await ctx.request.json().catch(() => null)) as { changes?: unknown } | null;
  const said = typeof body?.changes === "string" ? body.changes.trim() : "";
  const words = said.replace(/^changes\s*:\s*/i, "").trim();
  if (words.length < 3) return json({ error: "invalid_input", detail: "changes is required: the work instruction, in the developer's words" }, { status: 400 });
  // Neither the words as given nor the words behind "changes:" may be an approval, a publish, a preview request or a force.
  for (const t of [said, words]) {
    const kind = readApprovalReply(t).kind;
    if (["APPROVED", "FORCED", "PUBLISH", "PREVIEW"].includes(kind)) {
      return json({ error: "not_a_work_instruction", detail: `"${t.slice(0, 80)}" reads as ${kind.toLowerCase()}: approving, publishing and forcing take the signed-in partner, never this door` }, { status: 400 });
    }
  }
  // The same bound as any partner's answer (PARTNER_ANSWER_MAX): a full scope cut at 4000 rebuilt half of it (13 Nov 2026).
  if (`changes: ${words}`.length > PARTNER_ANSWER_MAX) return json({ error: "too_long", detail: `the instruction is over ${PARTNER_ANSWER_MAX} characters; shorten it rather than have the end cut off` }, { status: 400 });
  const text = `changes: ${words}`;
  if (!isWorkInstruction(text)) return json({ error: "not_a_work_instruction", detail: "the words do not read as a work instruction" }, { status: 400 });

  const director = await developerAtTheDoor(ctx.env);
  if (director instanceof Response) return director;

  const card = await ctx.env.WP_OS_DB.prepare("SELECT id, kind, state, firm_scope FROM work_card WHERE id = ?1").bind(cardId).first<{ id: string; kind: string | null; state: string; firm_scope: string }>();
  if (!card) return json({ error: "not_found" }, { status: 404 });
  /*
   * A FINISHED NOTE THAT LEFT A PARTNER'S ASK OUT IS REDONE BY THE SAME DOOR (14 Nov 2026, wc_bd8b68cb). Walker's November
   * note went out without Scooter's past-client check. Exactly what a partner's "redo it" reply does (reopenForRework): her
   * words as a note on the card, the card back to the sweep, and the same employee rebuilds and emails the note once.
   */
  const { REWORKABLE_AFTER_DONE } = await import("./emailThread");
  if (card.state === "DONE" && REWORKABLE_AFTER_DONE.has(card.kind ?? "")) {
    const at = new Date().toISOString();
    await ctx.env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(`wcn_${crypto.randomUUID()}`, card.id, director.partner.firmUserId, `${director.label}: ${words}`.slice(0, 4000), card.firm_scope)
      .run();
    const reopened = await ctx.env.WP_OS_DB.prepare(
      "UPDATE work_card SET state = 'OPEN', work_attempts = 0, lease_until = NULL, work_last_failure = NULL, next_action = ?2, description = substr(COALESCE(description, '') || char(10) || '• ' || ?3, 1, 16000), updated_at = ?4 WHERE id = ?1 AND state = 'DONE'",
    )
      .bind(card.id, "Rebuild the note with what was asked applied and email the revised version once.", `${director.label}, ${at}: "${text.slice(0, 2500)}"`, at)
      .run();
    if (!reopened.meta.changes) return json({ error: "not_recorded", detail: "the card was no longer DONE" }, { status: 409 });
    await appendEvent(ctx.env, {
      eventType: "work_card.directed_by_developer",
      actorType: "firm_user",
      actorId: ctx.identity.id,
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { for: director.partner.firmUserId, via: "partner tail (Claude)", entered_by: ctx.identity.email, words: text, reopened_done_note: true, at },
    });
    return json({ ok: true, card_id: card.id, recorded_as: director.label, reopened: true, at });
  }
  if (card.state === "DONE" && card.kind === WEB_PROPERTY_CHANGE_KIND) return followUpBuild(ctx, card.id, words, text, director);
  if (card.kind !== WEB_PROPERTY_CHANGE_KIND) return json({ error: "unsupported", detail: "this door directs website jobs and reopens a finished reworkable note; other kinds take a note on the card" }, { status: 409 });
  if (card.state !== "BLOCKED") {
    /*
     * 14 Nov 2026: A DEVELOPER REBUILD ALREADY QUEUED TAKES MORE OF HER WORDS. The tail had review findings for a
     * rebuild of hers that was queued (held, between attempts); refusing meant a whole extra round afterwards. When the
     * job's pending rebuild is the developer's own and no run is in flight, the words are added to it: the same staged,
     * quiet rebuild, recorded as hers, within the partner-answer bound. Anything else is refused as before.
     */
    const { readWebPropertyChange, rebuildWords } = await import("./webPropertyChange");
    const row = card.state === "OPEN" || card.state === "IN_PROGRESS" ? await readWebPropertyChange(ctx.env, card.id) : null;
    const pending = row && row.refresh_intent === "CHANGES" && !row.current_run_id && row.rebuilt_for ? await rebuildWords(ctx.env, card.id, row) : null;
    if (!row || !pending?.developer) return json({ error: "not_waiting", detail: `the job is ${card.state}, not waiting on a word; the instruction is entered when it stops at its plan or its preview` }, { status: 409 });
    const combined = `${row.rebuilt_for!.trim()}\n\nAND: ${words}`;
    if (combined.length > PARTNER_ANSWER_MAX) return json({ error: "too_long", detail: `added to the queued instruction it would be over ${PARTNER_ANSWER_MAX} characters; shorten it` }, { status: 400 });
    const at = new Date().toISOString();
    await ctx.env.WP_OS_DB.prepare("UPDATE web_property_change SET rebuilt_for = ?2, updated_at = ?3 WHERE work_card_id = ?1 AND current_run_id IS NULL").bind(card.id, combined, at).run();
    // A retry takes its words up again from the card's answer: that answer becomes the combined words too, when it was the queued one.
    await ctx.env.WP_OS_DB.prepare("UPDATE work_card SET block_answer = ?2 WHERE id = ?1 AND block_answer = ?3").bind(card.id, combined, row.rebuilt_for).run();
    await ctx.env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000) WHERE id = ?1")
      .bind(card.id, `${director.label}, ${at}, added to the queued rebuild: "${words.slice(0, 2500)}"`)
      .run();
    // The record `rebuildWords` reads: the combined words are still hers, and the partner still holds his preview.
    await appendEvent(ctx.env, {
      eventType: "work_card.directed_by_developer",
      actorType: "firm_user",
      actorId: ctx.identity.id,
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { for: director.partner.firmUserId, via: "partner tail (Claude)", entered_by: ctx.identity.email, words: combined, taken_up: true, added_to_queued: true, partner_holds_preview: pending.partnerHoldsPreview, own_job: false, at },
    });
    return json({ ok: true, card_id: card.id, recorded_as: director.label, added_to_queued_rebuild: true, at });
  }

  // Written the way `resumeForSecret` answers a block as the system: the answer, who it is for, and the card back to the sweep.
  const at = new Date().toISOString();
  const done = await ctx.env.WP_OS_DB.prepare(
    "UPDATE work_card SET state = 'OPEN', work_attempts = 0, work_steps = 0, lease_until = NULL, waiting_until = NULL, waiting_for = NULL, block_answer = ?2, block_answered_by = ?3, block_answered_at = ?4, block_nag_at = NULL, updated_at = ?4 WHERE id = ?1 AND state = 'BLOCKED'",
  )
    .bind(card.id, text, `${TAIL_PREFIX}${director.partner.firmUserId}`, at)
    .run();
  if (!done.meta.changes) return json({ error: "not_recorded", detail: "the job stopped waiting before the instruction was written" }, { status: 409 });
  await ctx.env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000) WHERE id = ?1")
    .bind(card.id, `${director.label}, ${at}: "${text.slice(0, 2500)}"`)
    .run();
  await appendEvent(ctx.env, {
    eventType: "work_card.directed_by_developer",
    actorType: "firm_user",
    actorId: ctx.identity.id,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { for: director.partner.firmUserId, via: "partner tail (Claude)", entered_by: ctx.identity.email, words: text, at },
  });
  return json({ ok: true, card_id: card.id, recorded_as: director.label, at });
}

/**
 * HER INSTRUCTION ON A FINISHED WEBSITE JOB OPENS A FOLLOW-UP BUILD (27 Dec 2026). A merged job has no build left to
 * direct, so this door refused it, and a partner reply dropped at a hand-back could not be put back in by any door. It now
 * opens one linked card for the same employee on the same site, as a partner's reply on a closed site card does. The
 * finished card stays DONE. The follow-up is asked for by the developer, so no partner is emailed about words they did not
 * write; nothing in the words pre-approves or forces it, and it stops at a preview like every job. The same words sent
 * twice are one build. On a job over several repos it covers the sites the words name, or all of them when they name none.
 */
async function followUpBuild(ctx: RouteContext, cardId: string, words: string, text: string, director: Director): Promise<Response> {
  const env = ctx.env;
  const before = await env.WP_OS_DB.prepare(
    "SELECT json_extract(payload_json, '$.follow_up_card') AS id FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.directed_by_developer' AND json_extract(payload_json, '$.words') = ?2 AND json_extract(payload_json, '$.follow_up_card') IS NOT NULL LIMIT 1",
  ).bind(cardId, text).first<{ id: string }>();
  if (before) return json({ ok: true, card_id: cardId, recorded_as: director.label, follow_up_card: before.id, already_open: true });
  const { assignCard } = await import("./employeeWork");
  const { openWebPropertyChange, readParts, readWebPropertyChange, PORTER_ID, UNRESOLVED_REPO } = await import("./webPropertyChange");
  const { loadRegistry } = await import("./webPropertyRegistry");
  const { holdsHost, parseWebPropertyAsk } = await import("../../shared/intake/webPropertyChange");
  const card = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(cardId).first<Parameters<typeof assignCard>[1]>())!;
  const row = await readWebPropertyChange(env, cardId);
  const parts = await readParts(env, cardId);
  const repos = parts.length ? parts.map((p) => p.repo) : row && row.target_repo !== UNRESOLVED_REPO ? [row.target_repo] : [];
  const registry = await loadRegistry(env);
  const sites = registry.filter((p) => repos.includes(p.repo) && (parts.length ? true : !row?.property_host || row.property_host.split(", ").some((h) => holdsHost(p, h))));
  const missing = repos.filter((r) => !sites.some((p) => p.repo === r));
  if (!sites.length || missing.length) return json({ error: "no_site", detail: `the finished job's site is not on the registry (${missing.join(", ") || "none recorded"}), so no follow-up can be opened` }, { status: 409 });
  const said = parseWebPropertyAsk("", words, sites);
  const named = said?.parts?.length ? said.parts.map((p) => p.repo) : said?.target_repo ? [said.target_repo] : [];
  const title = card.title.replace(/^From [^:]+@[^:]+:\s*/i, "");
  const parsed = parseWebPropertyAsk(title, words, registry, null, named.length ? sites.filter((p) => named.includes(p.repo)) : sites)!;
  // The words whole, and never an approval or a force: those are read only from a partner's own request.
  const ask = { ...parsed, ask: words, pre_approval: null, force: null, site_from: "READ" as const, ...(parsed.parts ? { parts: parsed.parts.map((p) => ({ ...p, ask: words })) } : {}) };
  const owner = card.owner_id ?? PORTER_ID;
  const handed = await assignCard(env, { ...card, requested_by_email: director.partner.email }, { id: "system", name: "West Peek OS" }, owner, `Follow-up build on ${ask.property_host}, from the finished job ${cardId}: ${words}`, { title: `Follow-up: ${title}` });
  if (!handed.ok) return json({ error: "not_recorded", detail: `the follow-up could not be opened: ${handed.reason}` }, { status: 409 });
  // The hand-off copies the finished job's request, its parts and whom it copied in; this build has its own.
  await env.WP_OS_DB.prepare("DELETE FROM web_property_change_part WHERE work_card_id = ?1").bind(handed.cardId).run();
  await clearCopiedCc(env, handed.cardId);
  await openWebPropertyChange(env, { cardId: handed.cardId, ask, firmScope: card.firm_scope });
  const at = new Date().toISOString();
  await env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000) WHERE id = ?1")
    .bind(cardId, `${director.label}, ${at}: a follow-up build is open as work card ${handed.cardId}. This card stays finished.`)
    .run();
  await appendEvent(env, {
    eventType: "work_card.directed_by_developer",
    actorType: "firm_user",
    actorId: ctx.identity!.id,
    objectType: "work_card",
    objectId: cardId,
    firmScope: card.firm_scope,
    payload: { for: director.partner.firmUserId, via: "partner tail (Claude)", entered_by: ctx.identity!.email, words: text, follow_up_card: handed.cardId, at },
  });
  return json({ ok: true, card_id: cardId, recorded_as: director.label, follow_up_card: handed.cardId, at });
}

/**
 * POST /api/work-cards/:id/developer-email { subject, text } — THE DEVELOPER'S EXACT WORDS TO THE PARTNER THE JOB IS FOR
 * (owner, 14 Nov 2026: "Send it"; widened to EVERY card kind 20 Nov 2026: "developer email action — should be for ALL
 * JOBS!"). The Mac's own identity only. The text is sent exactly as given, as the card's own employee, to ONE partner and
 * nobody else (no cc), on the job's own thread, through `sendOrPreview` like every employee's email (so the card's "Show
 * me first?" tick holds, and `sendPartnerEmail` still refuses anyone outside the two partner addresses). The partner is
 * the one who asked (`requested_by_email`), else the partner named on the card (`partnerOnCard`); with neither, or an
 * address that is not a partner, it is refused with the reason. Recorded as a notice (`developer:<hash>`), so the same
 * words are never sent twice.
 */
export const DEVELOPER_EMAIL_MAX = 6000;

interface DeveloperEmailCard {
  id: string;
  kind: string | null;
  title: string;
  firm_scope: string;
  requested_by_email: string | null;
  secondary_partner_email: string | null;
  result_recipient: string | null;
  preview_first: number | null;
  preview_owner_id: string | null;
  employee: string | null;
}

/** The one partner a developer email on this card goes to: who asked, else the partner the card names. Pure. */
export function partnerOnCard(card: Pick<DeveloperEmailCard, "requested_by_email" | "secondary_partner_email" | "result_recipient">): { ok: true; email: string } | { ok: false; reason: string } {
  const asked = (card.requested_by_email ?? "").trim();
  const named = [card.secondary_partner_email, card.result_recipient].map((s) => (s ?? "").trim()).find((s) => s.length > 0) ?? "";
  const address = asked || named;
  if (!address) return { ok: false, reason: "nobody asked for this job by email and the card names no partner, so there is nobody to send it to" };
  const partner = partnerByEmail(address);
  if (!partner) return { ok: false, reason: `${address.slice(0, 120)} is not one of the two partner addresses; a developer email goes to a partner only` };
  return { ok: true, email: partner.email };
}
/** How many files one developer email may carry; the real limit is the decoded total, `OUTBOUND_ATTACHMENTS_MAX_BYTES`. */
export const DEVELOPER_EMAIL_MAX_FILES = 20;

export type DeveloperEmailStop = { ok: false; status: number; error: string; detail: string };

/**
 * The files a developer email carries, checked from the bytes themselves (9 Dec 2026). Every size is the DECODED length
 * of the base64 the caller sent, never a size it claims; a name that could be a path, a header break or nothing is
 * refused; the total over `OUTBOUND_ATTACHMENTS_MAX_BYTES` is a named stop before anything is sent. Pure.
 */
export function readDeveloperAttachments(raw: unknown): { ok: true; files: EmailAttachment[]; bytes: number } | DeveloperEmailStop {
  if (raw === undefined || raw === null) return { ok: true, files: [], bytes: 0 };
  const bad = (detail: string): DeveloperEmailStop => ({ ok: false, status: 400, error: "attachments_invalid", detail });
  if (!Array.isArray(raw)) return bad("attachments must be a list of { filename, content (base64), contentType? }");
  if (raw.length > DEVELOPER_EMAIL_MAX_FILES) return bad(`${raw.length} files; one email carries at most ${DEVELOPER_EMAIL_MAX_FILES}`);
  const files: EmailAttachment[] = [];
  let bytes = 0;
  for (const [i, item] of raw.entries()) {
    const a = (item ?? {}) as { filename?: unknown; content?: unknown; contentType?: unknown };
    const filename = typeof a.filename === "string" ? a.filename.trim() : "";
    // eslint-disable-next-line no-control-regex
    if (!filename || filename.length > 200 || /[\/\\\x00-\x1f\x7f]/.test(filename) || filename === "." || filename === "..") return bad(`file ${i + 1} needs a plain file name (no folders, no line breaks, at most 200 characters)`);
    const content = typeof a.content === "string" ? a.content.replace(/\s+/g, "") : "";
    if (!content) return bad(`${filename} is empty`);
    if (content.length % 4 !== 0) return bad(`${filename} is not base64`);
    let size: number;
    try {
      size = atob(content).length;
    } catch {
      return bad(`${filename} is not base64`);
    }
    bytes += size;
    const type = typeof a.contentType === "string" && /^[a-z0-9][\w.+-]*\/[\w.+-]+$/i.test(a.contentType.trim()) ? a.contentType.trim().toLowerCase() : null;
    files.push({ filename, content, ...(type ? { contentType: type } : {}) });
  }
  if (bytes > OUTBOUND_ATTACHMENTS_MAX_BYTES) {
    return { ok: false, status: 413, error: "attachments_too_large", detail: `the files total ${bytes} bytes; one email carries at most ${OUTBOUND_ATTACHMENTS_MAX_BYTES} (10 MB). Send fewer, or share the rest from Drive and put the link in the text` };
  }
  return { ok: true, files, bytes };
}

/**
 * One named recipient: "requester" (who asked for the job), a partner's first name, or an address. It must be a partner;
 * it need not be on the card's thread already (her ruling 9 Dec 2026: "if me the developer and another partner says email
 * someone u should just do it"; this door is the Mac's own identity, so the developer asked). Pure.
 */
export function namedRecipient(value: string, card: Pick<DeveloperEmailCard, "requested_by_email">, as: "to" | "cc"): { ok: true; email: string } | DeveloperEmailStop {
  const v = value.trim();
  const raw = v.toLowerCase() === "requester" ? (card.requested_by_email ?? "").trim() : v;
  if (!raw) return { ok: false, status: 409, error: "no_requester", detail: `${as} "requester": nobody asked for this job by email` };
  const partner = partnerFor(raw);
  if (!partner) return { ok: false, status: 409, error: "not_a_partner", detail: `${as} ${raw.slice(0, 120)} is not one of the two partners; a developer email goes to a partner only` };
  return { ok: true, email: partner.email };
}

export async function handleDeveloperEmail(ctx: RouteContext): Promise<Response> {
  if (ctx.identity?.email.toLowerCase() !== SUBSCRIPTION_CLAIMER_EMAIL) return json({ error: "forbidden", detail: "this door is the Mac's own identity only" }, { status: 403 });
  const director = await soleDeveloper(ctx.env);
  if (!director) return json({ error: "no_developer", detail: "exactly one active developer is required" }, { status: 409 });
  const cardId = ctx.params.id ?? "";
  const body = (await ctx.request.json().catch(() => null)) as { subject?: unknown; text?: unknown; to?: unknown; cc?: unknown; thread?: unknown; attachments?: unknown } | null;
  let subject = typeof body?.subject === "string" ? body.subject.trim() : "";
  const text = typeof body?.text === "string" ? body.text.replace(/\r\n/g, "\n").trim() : "";
  // With a thread and no subject, the subject is "Re: <his subject>", so his mail client keeps it in the same conversation.
  if (!text || (!subject && typeof body?.thread !== "string")) return json({ error: "invalid_input", detail: "text is required, and a subject unless thread is given (then it is Re: his subject)" }, { status: 400 });
  if (text.length > DEVELOPER_EMAIL_MAX) return json({ error: "too_long", detail: `the text is over ${DEVELOPER_EMAIL_MAX} characters` }, { status: 400 });
  const stop = (s: DeveloperEmailStop) => json({ error: s.error, detail: s.detail }, { status: s.status });
  if (body?.to !== undefined && (typeof body.to !== "string" || !body.to.trim())) return json({ error: "invalid_input", detail: "to must be one address, a partner's first name, or \"requester\"" }, { status: 400 });
  if (body?.cc !== undefined && (!Array.isArray(body.cc) || body.cc.length > 10 || body.cc.some((c) => typeof c !== "string" || !c.trim()))) return json({ error: "invalid_input", detail: "cc must be a list of addresses, partner first names or \"requester\"" }, { status: 400 });
  if (body?.thread !== undefined && (typeof body.thread !== "string" || !/^inm_[0-9a-f][0-9a-f-]{7,}$/i.test(body.thread.trim()))) return json({ error: "invalid_input", detail: "thread must be an inbound message id (inm_ and at least 8 characters of it)" }, { status: 400 });
  const files = readDeveloperAttachments(body?.attachments);
  if (!files.ok) return stop(files);
  const card = await ctx.env.WP_OS_DB.prepare(
    `SELECT wc.id, wc.kind, wc.title, wc.firm_scope, wc.requested_by_email, wc.secondary_partner_email, wc.result_recipient, wc.preview_first, wc.preview_owner_id,
            e.name AS employee
       FROM work_card wc LEFT JOIN ai_employee e ON e.id = wc.owner_id AND wc.owner_type = 'AI' WHERE wc.id = ?1`,
  ).bind(cardId).first<DeveloperEmailCard>();
  if (!card) return json({ error: "not_found" }, { status: 404 });
  // WHO: the one who asked by default (unchanged); an explicit To or any Cc names a partner (on the thread or not).
  let to: string;
  const cc: string[] = [];
  if (typeof body?.to === "string") {
    const r = namedRecipient(body.to, card, "to");
    if (!r.ok) return stop(r);
    to = r.email;
  } else {
    const who = partnerOnCard(card);
    if (!who.ok) return json({ error: "no_partner", detail: who.reason }, { status: 409 });
    to = who.email;
  }
  for (const c of (body?.cc as string[] | undefined) ?? []) {
    const r = namedRecipient(c, card, "cc");
    if (!r.ok) return stop(r);
    if (r.email !== to && !cc.includes(r.email)) cc.push(r.email);
  }
  // IN THREAD: the partner's own email on THIS card, answered by its Message-ID, so the reply sits under what he wrote.
  let answering: { messageId: string } | null = null;
  let threadId: string | null = null;
  if (typeof body?.thread === "string") {
    const want = body.thread.trim().toLowerCase();
    const rows = await ctx.env.WP_OS_DB.prepare("SELECT id, message_id, subject FROM inbound_message WHERE work_card_id = ?1 AND substr(lower(id), 1, length(?2)) = ?2 LIMIT 2").bind(card.id, want).all<{ id: string; message_id: string; subject: string | null }>();
    const hits = rows.results ?? [];
    if (hits.length === 0) return json({ error: "thread_not_on_card", detail: `${want.slice(0, 60)} is not a message filed on this card, so it is not answered here` }, { status: 409 });
    if (hits.length > 1) return json({ error: "thread_ambiguous", detail: `${want.slice(0, 60)} matches more than one message on this card; give more of its id` }, { status: 409 });
    if (!messageReference(hits[0]!.message_id)) return json({ error: "thread_cannot_be_answered", detail: `${hits[0]!.id} arrived without a usable Message-ID, so a reply cannot be put under it; send without thread to use the card's own thread` }, { status: 409 });
    if (!subject) {
      const re = replySubject(hits[0]!.subject);
      if (!re) return json({ error: "invalid_input", detail: `${hits[0]!.id} has no subject to answer under; give one` }, { status: 400 });
      subject = re;
    }
    answering = { messageId: hits[0]!.message_id };
    threadId = hits[0]!.id;
  }
  // His asks are marked: ACTION REQUIRED in the subject, NOT LIVE UNTIL YOU REPLY / YOUR TO-DO in the body (ruling 14 Dec 2026).
  const marked = partnerActionEmail(subject, text);
  if ("error" in marked) return json({ error: "action_unmarked", detail: marked.error }, { status: 400 });
  subject = marked.subject;
  const { alreadyTold, recordNotice, threadRootFor, SEND_FAILED } = await import("./requestReply");
  const { sendOrPreview } = await import("./previewApproval");
  const { doneReplyLaneFor } = await import("./kindRules");
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${subject}\n${text}`)))).slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
  const cause = `developer:${digest}`;
  if (await alreadyTold(ctx.env, card.id, "PREVIEW", cause)) return json({ error: "already_sent", detail: "these exact words were already sent on this job" }, { status: 409 });
  const html = marked.html;
  // Through the lane like every employee's email: the card's "Show me first?" tick still means what it says.
  const lane = await doneReplyLaneFor(ctx.env, { kind: card.kind, preview_first: card.preview_first, preview_owner_id: card.preview_owner_id }, { kind: "PREVIEW" });
  // A preview carries neither files nor the reply-to header, so a held email would quietly lose them: refused instead.
  if ((files.files.length > 0 || answering) && previewFirstFor({ recipient: to, cardAsked: lane.cardAsked ?? null, byRule: lane.becauseOfRule === true }).previewFirst) {
    return json({ error: "preview_would_drop", detail: "this card holds its emails for a preview first, and a preview carries neither attachments nor the reply under his message; send without them, or clear the card's Show me first" }, { status: 409 });
  }
  const out = await sendOrPreview(ctx.env, {
    kind: "request_result",
    to,
    ...(cc.length ? { cc } : {}),
    email: { employee: card.employee ?? "Porter", what: card.title, tldr: subject, sections: [], laidOut: { subject, text, html } },
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    actorId: ctx.identity.id,
    cardKind: card.kind,
    workCardId: card.id,
    cardAsked: lane.cardAsked,
    becauseOfRule: lane.becauseOfRule,
    tickedByFirmUserId: lane.tickedByFirmUserId,
    requestedByEmail: to,
    what: card.title,
    replyOnThread: await threadRootFor(ctx.env, card.id),
    ...(answering ? { answering } : {}),
    ...(files.files.length ? { attachments: files.files } : {}),
  });
  // A send the mail service refused is recorded as failed, so the same words can go again once it is fixed.
  const failed = !out.sent && !out.previewed;
  await recordNotice(ctx.env, { cardId: card.id, kind: "PREVIEW", cause, to, messageId: out.threadToken ?? null, sent: out.sent, detail: (failed ? `${SEND_FAILED}${director.label}: ${out.reason}` : noticeDetail({ ...out, reason: `${director.label}: ${out.reason}` })).slice(0, 500), firmScope: card.firm_scope });
  await stampPreviewEmailed(ctx.env, card.id);
  const filed = files.files.map((f) => f.filename);
  await appendEvent(ctx.env, { eventType: "work_card.developer_email", actorType: "firm_user", actorId: ctx.identity.id, objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { to, cc, subject, sent: out.sent, previewed: out.previewed, reason: out.reason, thread: out.threadToken ?? null, answering: threadId, attachments: filed, attachment_bytes: files.bytes, via: "partner tail (Claude)" } });
  return json({ ok: out.sent, previewed: out.previewed, to, cc, subject, detail: out.reason, thread: out.threadToken ?? null, answering: threadId, attachments: filed }, { status: out.sent || out.previewed ? 200 : 502 });
}

/** The partner the Mac acts for when it opens work: the one active developer, or null when there is not exactly one. */
export async function macActsFor(env: Env): Promise<Partner | null> {
  return (await soleDeveloper(env))?.partner ?? null;
}

async function soleDeveloper(env: Env): Promise<Director | null> {
  const dev = await env.WP_OS_DB.prepare("SELECT fu.id FROM firm_user fu JOIN firm_user_role fur ON fur.firm_user_id = fu.id JOIN role r ON r.id = fur.role_id WHERE r.key = ?1 AND fu.status = 'ACTIVE' ORDER BY fu.id").bind(DEVELOPER_ROLE).all<{ id: string }>();
  const holders = dev.results ?? [];
  return holders.length === 1 ? developerDirector(env, `${TAIL_PREFIX}${holders[0]!.id}`) : null;
}

// ── TAKEN OVER / HANDED BACK (owner's design, 15 Nov 2026) ─────────────────────────────────────────────────────────
//
// "Taken over": the developer is doing the card by hand. It is HELD (0227: the sweep never claims a held card), with
// a reason that says so on its face, any queued Mac run for it is withdrawn, and its block reminder is stopped. A
// partner's reply meanwhile is filed on the card and acted on by nothing (emailThread.ts).
// "Hand back": the developer's note says what was done and when it finished, and the card returns to its employee,
// who starts from that note. When the note says every ask is done and no reply came in meanwhile, the card closes and
// waits for the partner's next word; otherwise it goes back to the sweep with the note and those replies in front of it.

import { TAKEN_OVER_PREFIX, isTakenOver } from "../../shared/work/takeover";
import { noticeDetail, stampPreviewEmailed } from "./previewStamp";

async function theDeveloper(env: Env): Promise<Director | null> {
  const dev = await env.WP_OS_DB.prepare(
    "SELECT fu.id FROM firm_user fu JOIN firm_user_role fur ON fur.firm_user_id = fu.id JOIN role r ON r.id = fur.role_id WHERE r.key = ?1 AND fu.status = 'ACTIVE' ORDER BY fu.id",
  ).bind(DEVELOPER_ROLE).all<{ id: string }>();
  const holders = dev.results ?? [];
  return holders.length === 1 ? developerDirector(env, `${TAIL_PREFIX}${holders[0]!.id}`) : null;
}

function centralStamp(iso: string): { day: string; time: string } {
  const d = new Date(iso);
  return {
    day: new Intl.DateTimeFormat("en-GB", { timeZone: "America/Chicago", day: "numeric", month: "short" }).format(d),
    time: new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" }).format(d) + " Central",
  };
}

/** Whether the partner who asked was told his job is live, and when not, why: the hand-back says it, never silence. */
export interface PartnerTold { sent: boolean; to: string | null; detail: string }
export type TakeoverOutcome = { ok: true; card_id: string; state: string; partner_email?: PartnerTold; detail: string } | { ok: false; status: number; error: string; detail: string };

export async function takeOverCard(env: Env, cardId: string, input: { why: string; by: Director; enteredBy: string; now?: Date }): Promise<TakeoverOutcome> {
  const why = input.why.trim();
  if (why.length < 3) return { ok: false, status: 400, error: "invalid_input", detail: "why is required: what the developer is doing by hand" };
  const card = await env.WP_OS_DB.prepare("SELECT id, state, held_reason, firm_scope FROM work_card WHERE id = ?1").bind(cardId).first<{ id: string; state: string; held_reason: string | null; firm_scope: string }>();
  if (!card) return { ok: false, status: 404, error: "not_found", detail: "no such card" };
  if (isTakenOver(card.held_reason)) return { ok: false, status: 409, error: "already_taken_over", detail: card.held_reason! };
  if (!["OPEN", "IN_PROGRESS", "BLOCKED"].includes(card.state) && !card.held_reason) return { ok: false, status: 409, error: "illegal_transition", detail: `a ${card.state} card has nothing to take over` };
  const at = (input.now ?? new Date()).toISOString();
  const reason = `${TAKEN_OVER_PREFIX} (${input.by.label}, since ${at}): ${why}`.slice(0, 1000);
  await env.WP_OS_DB.prepare(
    `UPDATE work_card SET held_reason = ?2, held_by = ?3, held_at = ?4, lease_until = NULL, waiting_until = NULL, block_nag_at = NULL,
            next_action = ?5, description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000), updated_at = ?4
      WHERE id = ?1`,
  ).bind(card.id, reason, `${TAIL_PREFIX}${input.by.partner.firmUserId}`, at, `${TAKEN_OVER_PREFIX}. Nothing runs by itself until it is handed back.`).run();
  // A run queued on the Mac for this card is withdrawn, so the claimer never picks it up mid-takeover.
  const withdrawn = await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'ABANDONED', resolution = 'taken over by a developer; withdrawn before a machine claimed it', updated_at = ?2 WHERE work_card_id = ?1 AND status = 'QUEUED' AND NOT COALESCE(" + LANDING_HANDED_OUT + ", 0)").bind(card.id, at).run();
  await appendEvent(env, { eventType: "work_card.taken_over_by_developer", actorType: "firm_user", actorId: input.by.partner.firmUserId, objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { by: input.by.label, entered_by: input.enteredBy, why, at, state_before: card.state, withdrawn_runs: withdrawn.meta?.changes ?? 0 } });
  const landing = await (await import("./webPropertyChange")).landingInHand(env, card.id);
  return { ok: true, card_id: card.id, state: card.state, detail: landing ? `${reason}. This was already on its way live: it stops if there is still time, and both partners hear which by email.` : reason };
}

/**
 * WHAT A HAND-BUILT WEBSITE JOB SHIPPED (12 Dec 2026). On 9 Dec a developer built a website card by hand,
 * merged it and sent the "live" email through the developer email door, which records the email only: no
 * PR, no merge, no approval was written, and the hand-back could never close the card. A hand-back that
 * carries `landed` records the PR, the green check, the merge, the live proof and WHOSE WORD took it live
 * on the card's web_property_change row (the proof trigger 0219 reads), and the card closes DONE.
 * Without it a website job still goes back waiting on the partner's word on the preview.
 */
export interface HandBackLanded { prUrl: string; mergeSha: string; checkGreenAt: string; approvedBy: string; liveProof?: string | null; repo?: string | null; parts?: readonly HandBackLandedPart[]; /** How the partner who asked already knows it is live. Given, no email is sent and this is recorded as why. */ alreadyTold?: string | null }
/**
 * ONE PR PER REPO ON A JOB THAT SPANS SEVERAL (24 Dec 2026). A card whose ask names sites in two repos has one part per
 * repo (0236), and it cannot go DONE until every part carries its merge. The first PR is `landed` itself; every other
 * repo's PR is one entry here. The hand-back records each on its own part, and refuses, naming the repo, when a part
 * has no PR given or a PR names a repo the card has no part for. Found on wc_f9e937a2 (Scooter's /nye wall).
 */
export interface HandBackLandedPart { prUrl: string; mergeSha: string; checkGreenAt: string }
const PR_URL_RE = /^https:\/\/github\.com\/[\w.-]+\/([\w.-]+)\/pull\/(\d+)\/?$/;
export function landedProblem(l: HandBackLanded): string | null {
  if (!PR_URL_RE.test(l.prUrl.trim())) return "landed.pr_url must be a GitHub pull request URL";
  if (!/^[0-9a-f]{7,40}$/i.test(l.mergeSha.trim())) return "landed.merge_sha must be the merge commit sha";
  if (Number.isNaN(Date.parse(l.checkGreenAt))) return "landed.check_green_at must be when gh pr checks read green";
  if (l.approvedBy.trim().length < 3) return "landed.approved_by is required: whose word took it live (e.g. Scooter's reply, or Sequoia as the requester)";
  if (!approverNamedIn(l.approvedBy)) return "landed.approved_by must name the one partner whose word took it live: Sequoia or Scooter, not both and not someone else";
  if (l.alreadyTold != null && (l.alreadyTold.trim().length < 10 || l.alreadyTold.length > 500)) return "landed.already_told must say how the partner who asked already knows, in 10 to 500 characters; leave it out to email them";
  for (const p of l.parts ?? []) {
    if (!PR_URL_RE.test(p.prUrl.trim())) return "every landed.parts[].pr_url must be a GitHub pull request URL";
    if (!/^[0-9a-f]{7,40}$/i.test(p.mergeSha.trim())) return `landed.parts merge_sha for ${p.prUrl.trim()} must be the merge commit sha`;
    if (Number.isNaN(Date.parse(p.checkGreenAt))) return `landed.parts check_green_at for ${p.prUrl.trim()} must be when gh pr checks read green`;
  }
  return null;
}

/**
 * THE PARTNER WHO ASKED HEARS HIS JOB IS LIVE (13 Dec 2026), unless a developer email already reached him on this card
 * since the takeover began, or the hand-back says how he already knows (`alreadyTold`, 28 Dec 2026). The card is closed before this runs and stays closed whatever happens here; a send that
 * did not go is returned in the hand-back's own JSON and put on the card's record. Never throws.
 */
async function tellRequesterItIsLive(env: Env, card: { id: string; firm_scope: string; requested_by_email: string | null; held_at: string | null }, landed: HandBackLanded): Promise<PartnerTold> {
  const to = partnerByEmail(card.requested_by_email)?.email ?? null;
  if (!to) return { sent: false, to: null, detail: "No email: no partner asked for this card by email." };
  let told: PartnerTold;
  try {
    const already = await env.WP_OS_DB.prepare(
      `SELECT 1 AS one FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.developer_email' AND created_at >= ?2
          AND json_extract(payload_json, '$.sent') = 1
          AND (lower(json_extract(payload_json, '$.to')) = ?3 OR EXISTS (SELECT 1 FROM json_each(payload_json, '$.cc') j WHERE lower(j.value) = ?3)) LIMIT 1`,
    ).bind(card.id, card.held_at ?? "", to).first<{ one: number }>();
    if (already) return { sent: false, to, detail: `Not sent again: a developer email already went to ${to} on this card during the takeover.` };
    const knows = landed.alreadyTold?.trim();
    const out = knows ? null : await (await import("./webPropertyChange")).tellLandedByHand(env, card.id, { prUrl: landed.prUrl.trim(), mergeSha: landed.mergeSha.trim(), approvedBy: approverNamedIn(landed.approvedBy)!.firstName });
    told = !out ? { sent: false, to, detail: `No email to ${to}: the developer says they already know it is live (${knows}).` } : out.sent ? { sent: true, to, detail: `${to} was emailed that it is done.` } : { sent: false, to, detail: `THE EMAIL DID NOT GO to ${to}: ${out.reason}. The card is closed; tell him yourself.` };
  } catch (e) {
    told = { sent: false, to, detail: `THE EMAIL DID NOT GO to ${to}: ${String(e).slice(0, 200)}. The card is closed; tell him yourself.` };
  }
  if (!told.sent) {
    await env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000) WHERE id = ?1").bind(card.id, told.detail).run().catch((e) => console.error("why no hand-back email went was not recorded", e));
  }
  return told;
}

/** The rule text of a trigger's RAISE(ABORT, ...) in a D1 error, or null for any other failure (which stays a 500). */
function triggerRefusal(e: unknown): string | null {
  const msg = e instanceof Error ? `${e.message} ${e.cause instanceof Error ? e.cause.message : ""}` : String(e);
  if (!/SQLITE_CONSTRAINT_TRIGGER/.test(msg)) return null;
  return msg.replace(/^D1_ERROR:\s*/, "").split(": SQLITE_CONSTRAINT")[0]!.trim();
}

export async function handBackCard(env: Env, cardId: string, input: { note: string; allDone: boolean; by: Director; enteredBy: string; finishedAt?: string | null; now?: Date; covers?: readonly string[]; landed?: HandBackLanded | null }): Promise<TakeoverOutcome> {
  const note = input.note.trim();
  if (note.length < 3) return { ok: false, status: 400, error: "invalid_input", detail: "note is required: what the developer did" };
  const landedWhy = input.landed ? landedProblem(input.landed) : null;
  if (landedWhy) return { ok: false, status: 400, error: "invalid_input", detail: landedWhy };
  const card = await env.WP_OS_DB.prepare("SELECT id, kind, state, held_reason, held_at, owner_id, requested_by_email, firm_scope, block_reason FROM work_card WHERE id = ?1").bind(cardId).first<{ id: string; kind: string | null; state: string; held_reason: string | null; held_at: string | null; owner_id: string | null; requested_by_email: string | null; firm_scope: string; block_reason: string | null }>();
  if (!card) return { ok: false, status: 404, error: "not_found", detail: "no such card" };
  if (!isTakenOver(card.held_reason)) return { ok: false, status: 409, error: "not_taken_over", detail: "this card is not taken over, so there is nothing to hand back" };
  const now = (input.now ?? new Date()).toISOString();
  const finished = input.finishedAt && !Number.isNaN(Date.parse(input.finishedAt)) ? new Date(input.finishedAt).toISOString() : now;
  const employee = (await env.WP_OS_DB.prepare("SELECT name FROM ai_employee WHERE id = ?1").bind(card.owner_id).first<{ name: string }>().catch(() => null))?.name ?? "the employee";
  const stamp = centralStamp(finished);
  const words = `Done by a developer on ${stamp.day}, finished at ${stamp.time}; ${employee}, take it from here. ${note}`.slice(0, PARTNER_ANSWER_MAX);
  // What a partner said while the developer had it: filed on the card, never acted on, and now part of what is picked up.
  const during = (await env.WP_OS_DB.prepare(
    "SELECT COUNT(*) AS n FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.reply_filed_during_takeover' AND created_at >= ?2",
  ).bind(card.id, card.held_at ?? "").first<{ n: number }>())?.n ?? 0;
  /*
   * REPLIES THE DEVELOPER ALREADY ANSWERED (15 Nov 2026). `covers` names his emails (inbound_message ids) that arrived
   * during the takeover and that the developer's work already answers: they no longer reopen the card, so an "all done"
   * hand-back goes back WAITING on him and nothing is re-sent. Only his emails on THIS card that arrived during the
   * takeover count; any other reply filed meanwhile still reopens it, and a reply after the hand-back is a new reply.
   */
  const covers = [...new Set((input.covers ?? []).map((c) => c.trim()).filter((c) => /^inm_[\w-]+$/.test(c)))];
  const covered = covers.length
    ? ((await env.WP_OS_DB.prepare(
        `SELECT id FROM inbound_message WHERE work_card_id = ?1 AND received_at >= ?2 AND id IN (${covers.map((_, i) => `?${i + 3}`).join(", ")})`,
      ).bind(card.id, card.held_at ?? "", ...covers).all<{ id: string }>()).results ?? []).map((r) => r.id)
    : [];
  /*
   * A REPLY KEPT FOR THE NEXT BUILD JUST BEFORE THE TAKEOVER IS STILL OWED (27 Dec 2026). It was read while a build ran,
   * so it is not "filed during the takeover", and an all-done hand-back closed the card over it. It counts like any other
   * reply unless `covers` names its email, matched through the steer that email filed (same Message-ID, same words).
   */
  const { KEPT_FOR_NEXT_BUILD } = await import("./webPropertyChange");
  const kept = (await env.WP_OS_DB.prepare("SELECT id, body FROM work_card_note WHERE work_card_id = ?1 AND response = ?2").bind(card.id, KEPT_FOR_NEXT_BUILD).all<{ id: string; body: string }>()).results ?? [];
  const answeredWords = kept.length && covers.length
    ? ((await env.WP_OS_DB.prepare(
        `SELECT s.body FROM inbound_message m JOIN work_steer s ON s.message_id = m.message_id AND s.from_card_id = m.work_card_id WHERE m.work_card_id = ?1 AND m.id IN (${covers.map((_, i) => `?${i + 2}`).join(", ")})`,
      ).bind(card.id, ...covers).all<{ body: string }>()).results ?? []).map((r) => r.body.trim())
    : [];
  // A late-thread note written before 1 Jan 2027 holds only the first 3,800 characters of the words the steer holds whole.
  const keptAnswered = kept.filter((n) => {
    const said = stripLateThreadPrefix(n.body);
    return answeredWords.some((w) => w === said.text.trim() || (said.late && said.text.length > 3000 && w.startsWith(said.text.trim())));
  });
  const keptOwed = kept.length - keptAnswered.length;
  const uncovered = Math.max(0, Number(during) - covered.length) + keptOwed;
  const close = input.allDone && uncovered === 0;
  const noteId = `wcn_${crypto.randomUUID()}`;
  const partner = (card.requested_by_email ?? "").split("@")[0] || "the partner";
  const Partner = `${partner.charAt(0).toUpperCase()}${partner.slice(1)}`;
  // A website job is never DONE without a merged PR (trigger 0219), and a partner's "nothing goes live"
  // hold forbids that merge (14 Nov 2026: the hand-back for wc_c548d043 hit the trigger with a 500).
  // So "every ask done" on a website job hands it back WAITING on the partner's word on the preview:
  // its block stays, any earlier answer is cleared so nothing rebuilds, and the card is not DONE.
  const landed = close && card.kind === WEB_PROPERTY_CHANGE_KIND && input.landed ? input.landed : null;
  const waitOnPartner = close && card.kind === WEB_PROPERTY_CHANGE_KIND && !landed;
  const nextAction = waitOnPartner
    ? `Every ask was done by hand; the preview waits for ${Partner}'s word. Start from his next reply.`
    : landed ? `Done by hand and live: ${landed.prUrl.trim()} merged at ${landed.mergeSha.trim().slice(0, 7)}, on ${landed.approvedBy.trim()}'s word.`
    : close ? `Every ask was done by hand; waiting for ${Partner}'s next instruction.` : `Start from the developer's note: ${words.slice(0, 300)}`;
  const state = waitOnPartner ? (card.state === "DONE" ? "IN_PROGRESS" : card.state) : close ? "DONE" : "OPEN";
  const stmts: D1PreparedStatement[] = [];
  let missingParts: string[] = [];
  // The proof goes in BEFORE the card's state changes: trigger 0219 reads it on the DONE update, in this batch.
  // Whose word took it live IS the landing approval: a row Porter opened preview-first (0238) is refused a merge
  // without one (trigger 0220; the 13 Dec 2026 500 on wc_911878f4). Stored as that partner's id, the form 0329 checks;
  // the words as typed stay on the card's next action. Who approved the plan is kept, never overwritten.
  if (landed) {
    const m = landed.prUrl.trim().match(PR_URL_RE)!;
    const repo = (landed.repo ?? "").trim() || m[1]!;
    const green = new Date(landed.checkGreenAt).toISOString();
    stmts.push(
      env.WP_OS_DB.prepare(
        `INSERT INTO web_property_change (work_card_id, target_repo, firm_scope) VALUES (?1, ?2, ?3) ON CONFLICT(work_card_id) DO NOTHING`,
      ).bind(card.id, repo, card.firm_scope),
      env.WP_OS_DB.prepare(
        `UPDATE web_property_change SET pr_url = ?2, pr_number = ?3, check_state = 'GREEN', check_green_at = ?4, merge_sha = ?5, landed_at = ?6,
                live_proof = COALESCE(?7, live_proof), plan_approved_by = COALESCE(plan_approved_by, ?8), plan_approved_at = COALESCE(plan_approved_at, ?6),
                land_approved_at = ?6, land_approved_by = ?8, phase = 'DONE', updated_at = ?6
          WHERE work_card_id = ?1`,
      ).bind(card.id, landed.prUrl.trim(), Number(m[2]), green, landed.mergeSha.trim(), now, landed.liveProof?.trim() || null, approverNamedIn(landed.approvedBy)!.firmUserId),
    );
    // A job over several repos: each repo's PR on its own part. Every part is marked green before any is marked merged,
    // after the parent row above holds the landing approval: trigger 0236 lands all or none.
    const partRepos = ((await env.WP_OS_DB.prepare("SELECT repo FROM web_property_change_part WHERE work_card_id = ?1 ORDER BY position").bind(card.id).all<{ repo: string }>()).results ?? []).map((r) => r.repo);
    const given = [{ repo, prUrl: landed.prUrl.trim(), mergeSha: landed.mergeSha.trim(), green }, ...(landed.parts ?? []).map((p) => ({ repo: p.prUrl.trim().match(PR_URL_RE)![1]!, prUrl: p.prUrl.trim(), mergeSha: p.mergeSha.trim(), green: new Date(p.checkGreenAt).toISOString() }))];
    if (partRepos.length) {
      // The first PR may be the parent row's own repo (no part of its own); every other PR must be a part's.
      const stray = given.slice(1).filter((g) => !partRepos.includes(g.repo)).map((g) => g.repo);
      if (stray.length) return { ok: false, status: 400, error: "invalid_input", detail: `the card has no part for ${stray.join(", ")}` };
      missingParts = partRepos.filter((r) => !given.some((g) => g.repo === r));
      for (const g of given.filter((x) => partRepos.includes(x.repo))) {
        stmts.push(env.WP_OS_DB.prepare("UPDATE web_property_change_part SET pr_url = ?3, pr_number = ?4, check_state = 'GREEN', check_green_at = ?5, live_proof = COALESCE(?6, live_proof), updated_at = ?7 WHERE work_card_id = ?1 AND repo = ?2")
          .bind(card.id, g.repo, g.prUrl, Number(g.prUrl.match(PR_URL_RE)![2]), g.green, landed.liveProof?.trim() || null, now));
      }
      for (const g of given.filter((x) => partRepos.includes(x.repo))) {
        stmts.push(env.WP_OS_DB.prepare("UPDATE web_property_change_part SET merge_sha = ?3, landed_at = ?4, updated_at = ?4 WHERE work_card_id = ?1 AND repo = ?2").bind(card.id, g.repo, g.mergeSha, now));
      }
    } else if (given.length > 1) {
      return { ok: false, status: 400, error: "invalid_input", detail: "this job is one repo: give one PR, not landed.parts" };
    }
  }
  stmts.push(
    env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(noteId, card.id, input.by.partner.firmUserId, words, card.firm_scope),
    env.WP_OS_DB.prepare(
      `UPDATE work_card SET state = ?2, held_reason = NULL, held_by = NULL, held_at = NULL, work_attempts = 0, work_steps = 0, lease_until = NULL,
              block_nag_at = NULL, next_action = ?3, description = substr(COALESCE(description, '') || char(10) || '• ' || ?4, 1, 16000), updated_at = ?5
        WHERE id = ?1`,
    ).bind(card.id, state, nextAction, `Handed back by ${input.by.label}: ${words}`, now),
  );
  // Landed: the question it was waiting on is answered by the merge, so the card carries no block.
  if (landed) stmts.push(env.WP_OS_DB.prepare("UPDATE work_card SET block_reason = NULL, blocked_at = NULL, block_answer = NULL, block_answered_by = NULL, block_answered_at = NULL WHERE id = ?1").bind(card.id));
  // Closed: the note is read and answered by the close itself, so no later run takes it up again.
  if (close) stmts.push(env.WP_OS_DB.prepare("UPDATE work_card_note SET acknowledged_at = ?2, response = ?3 WHERE id = ?1").bind(noteId, now, waitOnPartner ? `Every ask was done by hand; the preview waits for ${Partner}'s word.` : "Every ask was done by hand; the card is closed and waits for the partner."));
  if (waitOnPartner) stmts.push(env.WP_OS_DB.prepare("UPDATE work_card SET block_answer = NULL, block_answered_by = NULL, block_answered_at = NULL WHERE id = ?1").bind(card.id));
  // The replies he sent during the takeover are answered by the developer's work: their filed notes are put away with it.
  if (close && covered.length) {
    stmts.push(
      env.WP_OS_DB.prepare("UPDATE work_card_note SET acknowledged_at = ?2, response = ?3 WHERE work_card_id = ?1 AND acknowledged_at IS NULL AND created_at >= ?4 AND id <> ?5")
        .bind(card.id, now, "Answered by the developer's work during the takeover.", card.held_at ?? "", noteId),
    );
  }
  // A kept reply the developer names as answered is put away, so no later build takes its words up.
  for (const n of keptAnswered) stmts.push(env.WP_OS_DB.prepare("UPDATE work_card_note SET response = ?2 WHERE id = ?1").bind(n.id, "Answered by the developer's work during the takeover."));
  // One batch: a refused UPDATE leaves no orphan note behind. A row rule that refuses it (a trigger's RAISE) is a
  // 409 naming that rule, never a 500: the developer sees what the record still needs.
  try {
    await env.WP_OS_DB.batch(stmts);
  } catch (e) {
    const refused = triggerRefusal(e);
    if (refused) return { ok: false, status: 409, error: "refused_by_record", detail: missingParts.length ? `${refused}; give the merged PR for ${missingParts.join(", ")} too (landed.parts, or --also on the script)` : refused };
    throw e;
  }
  await appendEvent(env, { eventType: "work_card.handed_back_by_developer", actorType: "firm_user", actorId: input.by.partner.firmUserId, objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { by: input.by.label, entered_by: input.enteredBy, note: words, finished_at: finished, all_done: input.allDone, replies_during: Number(during), replies_kept: kept.length, covered, uncovered, closed: close && !waitOnPartner, waiting_on_partner: waitOnPartner, landed: landed ? { pr_url: landed.prUrl.trim(), merge_sha: landed.mergeSha.trim(), approved_by: landed.approvedBy.trim(), already_told: landed.alreadyTold?.trim() || null } : null, at: now } });
  const told = landed ? await tellRequesterItIsLive(env, card, landed) : null;
  return { ok: true, card_id: card.id, state, ...(told ? { partner_email: told } : {}), detail: words };
}

/** POST /api/work-cards/:id/developer-takeover { why } and /developer-hand-back { note, all_done, finished_at?, covers?, landed?: { pr_url, merge_sha, check_green_at, approved_by, live_proof?, already_told?, repo?, parts?: [{ pr_url, merge_sha, check_green_at }] } } — the tail door, the Mac's identity only. */
export async function handleDeveloperTakeover(ctx: RouteContext): Promise<Response> {
  return takeoverDoor(ctx, "TAKE");
}
export async function handleDeveloperHandBack(ctx: RouteContext): Promise<Response> {
  return takeoverDoor(ctx, "BACK");
}
async function takeoverDoor(ctx: RouteContext, which: "TAKE" | "BACK"): Promise<Response> {
  if (ctx.identity?.email.toLowerCase() !== SUBSCRIPTION_CLAIMER_EMAIL) return json({ error: "forbidden", detail: "this door is the Mac's own identity only" }, { status: 403 });
  const by = await theDeveloper(ctx.env);
  if (!by) return json({ error: "no_developer", detail: "exactly one person must hold the developer role" }, { status: 409 });
  const body = (await ctx.request.json().catch(() => null)) as { why?: unknown; note?: unknown; all_done?: unknown; finished_at?: unknown; covers?: unknown; landed?: unknown } | null;
  const l = body?.landed && typeof body.landed === "object" ? body.landed as Record<string, unknown> : null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const parts = Array.isArray(l?.parts) ? (l!.parts as unknown[]).filter((p): p is Record<string, unknown> => !!p && typeof p === "object").map((p) => ({ prUrl: str(p.pr_url), mergeSha: str(p.merge_sha), checkGreenAt: str(p.check_green_at) })) : [];
  const landed: HandBackLanded | null = l ? { prUrl: str(l.pr_url), mergeSha: str(l.merge_sha), checkGreenAt: str(l.check_green_at), approvedBy: str(l.approved_by), liveProof: str(l.live_proof) || null, repo: str(l.repo) || null, parts, alreadyTold: l.already_told == null ? null : str(l.already_told) } : null;
  const out = which === "TAKE"
    ? await takeOverCard(ctx.env, ctx.params.id ?? "", { why: typeof body?.why === "string" ? body.why : "", by, enteredBy: ctx.identity.email })
    : await handBackCard(ctx.env, ctx.params.id ?? "", { note: typeof body?.note === "string" ? body.note : "", allDone: body?.all_done === true, finishedAt: typeof body?.finished_at === "string" ? body.finished_at : null, covers: Array.isArray(body?.covers) ? body.covers.filter((c: unknown): c is string => typeof c === "string") : [], landed, by, enteredBy: ctx.identity.email });
  return out.ok ? json(out) : json({ error: out.error, detail: out.detail }, { status: out.status });
}

// ── PROVE IT LIVE (26 Dec 2026): two doors for the Mac's own identity, so the outside-mail footer and the gate alarm are
// seen on a real received message and not only in tests. Neither takes a recipient: both reach the developer only.

export async function handleDeveloperOutsideEmailTest(ctx: RouteContext): Promise<Response> {
  if (ctx.identity?.email.toLowerCase() !== SUBSCRIPTION_CLAIMER_EMAIL) return json({ error: "forbidden", detail: "this door is the Mac's own identity only" }, { status: 403 });
  try {
    const sent = await executeOutsideEmailTest(ctx.env);
    return json({ ok: true, provider: sent.provider, message_id: sent.provider_message_id ?? null, rfc_message_id: sent.rfc_message_id ?? null });
  } catch (e) {
    return json({ error: "not_sent", detail: (e instanceof Error ? e.message : String(e)).slice(0, 500) }, { status: 409 });
  }
}

/** Trips the TEST gate only: a client cannot name a real gate, so a real alarm is never used up or held back for a day. */
export async function handleDeveloperGateAlarmTest(ctx: RouteContext): Promise<Response> {
  if (ctx.identity?.email.toLowerCase() !== SUBSCRIPTION_CLAIMER_EMAIL) return json({ error: "forbidden", detail: "this door is the Mac's own identity only" }, { status: 403 });
  const sends = async () => (await ctx.env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'gate.alarm_sent' AND object_id = 'test_gate'").first<{ n: number }>())?.n ?? 0;
  const before = await sends();
  await alarmGateUnreadable(ctx.env, "test_gate", new Error("TEST: tripped on purpose by the developer; nothing is broken"));
  const after = await sends();
  // The alarm never throws, so the record is the proof: one new row is one email. No new row is never "ok".
  const sent_now = after > before;
  return json({ ok: sent_now, sent_now, sent_ever: after, ...(sent_now ? {} : { detail: "no new email: one already went in the last 24 h, or this send did not go" }) });
}
