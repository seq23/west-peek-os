import type { Env } from "../env";
import { appendEvent } from "../events";
import { mailOf, type Mail } from "../effects/mail";
import { addressIn, authenticationVerdict } from "../../shared/intake/partnerAuthority";
import { newTextOf } from "../../shared/events/packetDecisionToken";
import { herNoteOf } from "../../shared/tlc/brandReply";
import { readerWords } from "../../shared/intake/inboundRead";
import { approvesOf } from "../../shared/intake/replyMeaning";
import { readInbound } from "./inboundRead";
import type { Reader } from "./partnerUnderstood";
import { BRAND_SEND_SETTING, PITCH_APPROVAL_HASH_SETTING, PLAYBOOK_APPROVAL_HASH_SETTING, TLC_OWNER, approvalState, brandRestartHold, partnerSwitchedOff, pitchApprovalState } from "../../shared/tlc/learningClub";
import { REMIND_EVERY_HOURS, inReminderWindow } from "./tlcApprovalReminder";
import { TLC_SEND_SWITCH_URL } from "./tlcDraftNotice";
import { NOTICE_REF_RE } from "../../shared/tlc/draftReply";
import { planLoaded } from "./tlcWords";

/**
 * BRAND EMAILS NEVER STOP SILENTLY (owner, 4 Nov 2026). Approved drafts sat unsent for three days: a sales-playbook
 * change (#313) and a brand-pitch change (#319) each voided her approval of the old text (approvals are of exact
 * content), so the send gate read CHANGED / CHANGED for 186 drip passes, and said so only inside a job summary.
 *
 * Now, while the pitch or the playbook is CHANGED since it was approved:
 *   1. Wynn sends one email per new content (de-duplicated on the hashes), then a reminder at the reminder cadence
 *      (every REMIND_EVERY_HOURS, weekdays 9 to 5 Central). Each says since when, and the one action: approve the
 *      new words on the Learning Club page.
 *   2. A named stop, TLC_SEND_PAUSED, is reported to Boss OS Open Loops (services/openLoops.ts), cleared once the
 *      words are approved. Each report is also on the event spine (`tlc.send_paused`).
 *   3. `sendPauseLine` puts the same sentence in Monday's roundup and the chiefs' morning request.
 * Answering by email stopped approving anything on 14 Dec 2026 (#733): the route below is no longer called, and no
 * message here may ask for a reply.
 */

export const SEND_PAUSE_REF_RE = /\bTLP-[A-Z0-9]{6}\b/;
export const SEND_PAUSE_LOOP = "seq23/west-peek-os#TLC_SEND_PAUSED";
/** The last notice: { key, ref, at, pitch, playbook } as JSON. */
export const PAUSE_NOTICE_SETTING = "send_pause_notice";
/** Present while the named stop is raised. */
export const PAUSE_RAISED_SETTING = "send_pause_raised";
/** The words she approved, kept so a change can be listed line by line. */
export const APPROVED_TEXT_SETTING = { pitch: "pitch_approved_text", playbook: "playbook_approved_text" } as const;

const OPEN_LOOPS_REPO = "seq23/west-peek-os";
const OPEN_LOOPS_BUSINESS = "west-peek-ventures";

/** The stop on Boss OS Open Loops: raised with plain words for her page, or (stop = null) posted cleared. */
async function reportStop(env: Env, stop: { why: string } | null, finish = "Learning Club brand emails are approved again"): Promise<string> {
  const { reportToOpenLoops } = await import("./openLoops");
  const out = await reportToOpenLoops({
    repo: OPEN_LOOPS_REPO,
    business: OPEN_LOOPS_BUSINESS,
    finish,
    known: ["TLC_SEND_PAUSED"],
    stops: stop ? [{ code: "TLC_SEND_PAUSED", why: stop.why }] : [],
    words: { TLC_SEND_PAUSED: { title: "Learning Club brand emails are paused", next_step: "Approve the new words on the Learning Club page", owner: "sequoia" } },
  }, { url: env.WP_OS_BOSS_OPEN_LOOPS_URL ?? "", token: env.WP_OS_BOSS_OPEN_LOOPS_TOKEN ?? "" }).catch((err) => ({ line: `open loops: not sent (${err instanceof Error ? err.message : String(err)})` }));
  return out.line;
}

/** `at` is the latest notice; `since` when this pause began (a newer change does not restart it). */
interface PauseNotice { key: string; ref: string; at: string; pitch: string; playbook: string; since?: string; remindedAt?: string }

const readNotice = (raw: string | null | undefined): PauseNotice | null => {
  try { return JSON.parse(raw ?? "null") as PauseNotice | null; } catch { return null; }
};
const sinceOf = (n: PauseNotice): string => n.since ?? n.at;
export const PAUSE_ACTION = "approve the new words on the Learning Club page";

/** What waits for a partner because its words changed since it was approved; null = nothing does. */
function changedContent(settings: Record<string, string | null>, hashes: { pitch: string; playbook: string; pitchWords?: string; pitchTemplate?: string; playbookWords?: string }): { pitch: boolean; playbook: boolean; what: string } | null {
  const pitch = pitchApprovalState(settings, hashes as Parameters<typeof pitchApprovalState>[1]) === "CHANGED";
  const playbook = approvalState(settings, PLAYBOOK_APPROVAL_HASH_SETTING, hashes.playbook, hashes.playbookWords) === "CHANGED";
  if (!pitch && !playbook) return null;
  return { pitch, playbook, what: pitch && playbook ? "the brand pitch and the sales playbook" : pitch ? "the brand pitch" : "the sales playbook" };
}

const mintRef = (): string => {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return `TLP-${[...crypto.getRandomValues(new Uint8Array(6))].map((b) => abc[b % abc.length]).join("")}`;
};
const dayWords = (at: Date): string => at.toLocaleDateString("en-US", { timeZone: "America/Chicago", day: "numeric", month: "long", year: "numeric" });

async function getSetting(env: Env, key: string): Promise<string | null> {
  return (await env.WP_OS_DB.prepare("SELECT value FROM tlc_setting WHERE key = ?1").bind(key).first<{ value: string | null }>())?.value ?? null;
}
async function putSetting(env: Env, key: string, value: string | null, by: string): Promise<void> {
  if (value === null) { await env.WP_OS_DB.prepare("DELETE FROM tlc_setting WHERE key = ?1").bind(key).run(); return; }
  await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value, set_by, set_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(key) DO UPDATE SET value = excluded.value, set_by = excluded.set_by, set_at = excluded.set_at")
    .bind(key, value, by, new Date().toISOString()).run();
}

/**
 * NOBODY IS ASKED WHILE NOTHING CAN GO (24 Dec 2026): brand sending off, or before the restart date. Words being
 * replaced during a stop must not be put in front of a partner to approve.
 */
const nothingCanGo = (settings: Record<string, string | null | undefined>, now: Date): boolean =>
  settings[BRAND_SEND_SETTING] !== "on" || brandRestartHold(settings, now) !== null;

/** While brand email waits for a partner's approval: since when, and the one action. null = nobody is asked now. */
export async function sendPauseLine(env: Env, now: Date): Promise<string | null> {
  const { contentHashes, tlcSettings } = await import("./learningClub");
  const settings = await tlcSettings(env);
  if (await planLoaded(env)) return null;
  const held = changedContent(settings, await contentHashes(env));
  if (!held || nothingCanGo(settings, now)) return null;
  const notice = settings[PAUSE_RAISED_SETTING] ? readNotice(settings[PAUSE_NOTICE_SETTING]) : null;
  const since = notice ? ` since ${dayWords(new Date(sinceOf(notice)))}` : "";
  return `Brand emails are paused${since}: ${held.what} changed and waits for a partner's approval. One action: ${PAUSE_ACTION} (${TLC_SEND_SWITCH_URL}).`;
}

/** The changed lines, in plain words: what is new or reworded, and what went. PURE. */
export function changedLines(before: string | null, now: string, max = 12): string[] {
  const cut = (l: string) => (l.length > 220 ? `${l.slice(0, 219)}…` : l);
  if (before === null) return ["The words you approved before were not kept (they are from now on), so the old lines cannot be shown. Open the Learning Club page to read the current pitch and playbook."];
  const was = new Set(before.split("\n").map((l) => l.trim()).filter(Boolean));
  const is = new Set(now.split("\n").map((l) => l.trim()).filter(Boolean));
  const added = [...is].filter((l) => !was.has(l)).map((l) => `Now: ${cut(l)}`);
  const removed = [...was].filter((l) => !is.has(l)).map((l) => `Was: ${cut(l)}`);
  const all = [...added, ...removed];
  return all.length > max ? [...all.slice(0, max), `…and ${all.length - max} more line(s), on the Learning Club page.`] : all;
}

/**
 * Each drip pass. Gate closed for a CHANGED reason and not yet told for these hashes: one email to her, the stop raised.
 * Gate open with the stop raised: the stop cleared. Returns a line for the job summary.
 */
export async function tellSendPause(env: Env, now: Date, firmScope: string, gate: { open: boolean }): Promise<string> {
  const { contentHashes, contentTexts, emailOwner, tlcSettings } = await import("./learningClub");
  const raised = await getSetting(env, PAUSE_RAISED_SETTING);
  const settings = await tlcSettings(env);
  const hashes = await contentHashes(env);
  // A PARTNER WHO TURNED SENDING OFF IS NOT EMAILED THAT IT IS PAUSED (24 Dec 2026).
  const chosen = partnerSwitchedOff(settings);
  const plan = await planLoaded(env);
  const held = gate.open || chosen || plan ? null : changedContent(settings, hashes);
  if (!held) {
    if (!raised) return plan ? "the 2027 plan is loaded: no pause notice" : gate.open ? "sending is on" : chosen ? "a partner turned sending off: no pause notice" : "sending is off for another reason (no content change to tell her about)";
    await putSetting(env, PAUSE_RAISED_SETTING, null, "tlc_drip");
    const reported = await reportStop(env, null, plan ? "Old Learning Club words closed: the 2027 plan replaced them" : undefined);
    await appendEvent(env, { eventType: "tlc.send_paused", actorType: "system", actorId: "tlc_drip", objectType: "open_loop", objectId: SEND_PAUSE_LOOP, firmScope, payload: { loop: SEND_PAUSE_LOOP, cleared: true, ref: raised, open_loops: reported } });
    return `brand ${plan ? "pause notice closed, the 2027 plan replaced those words" : gate.open ? "sending reopened" : chosen ? "sending turned off by a partner" : "words approved"}; ${SEND_PAUSE_LOOP} cleared (${reported})`;
  }
  // No notice, no reminder, and nothing written: the stop stays as it is until sending can go.
  if (nothingCanGo(settings, now)) return "paused; nobody is asked while nothing can go (brand sending is off, or it waits for its restart date)";
  const { pitch, playbook, what } = held;
  const key = `${pitch ? hashes.pitch : "-"}|${playbook ? hashes.playbook : "-"}`;
  const last = raised ? readNotice(settings[PAUSE_NOTICE_SETTING]) : null;
  if (last?.key === key) {
    const quiet = now.getTime() - Date.parse(last.remindedAt ?? last.at) < REMIND_EVERY_HOURS * 3_600_000;
    if (quiet || !inReminderWindow(now)) return `paused; she was told on ${last.at.slice(0, 10)} (${last.ref})`;
    const began = dayWords(new Date(sinceOf(last)));
    const reminded = await emailOwner(env, {
      kind: "approval_request",
      employee: "Wynn",
      email: {
        what: `Brand emails are still paused · ${last.ref}`,
        tldr: `Brand emails have been paused since ${began}: ${what} changed. Approve the new words on the Learning Club page.`,
        tldrBullets: ["Approve on the Learning Club page"],
        sections: [
          { label: "What changed", bullets: [`Still waiting for a partner to approve: ${what}`] },
          { label: "Until then", bullets: ["Nothing goes to a brand"] },
        ],
        details: `${TLC_SEND_SWITCH_URL}\n\nRef ${last.ref}`,
      },
      objectType: "tlc_send_pause", objectId: last.ref, cardId: null, cardKind: null, firmScope,
    });
    if (reminded.length === 0) return "paused; the reminder could not be sent, the next pass tries again";
    await putSetting(env, PAUSE_NOTICE_SETTING, JSON.stringify({ ...last, remindedAt: now.toISOString() }), "aie_wynn");
    return `paused since ${began}; reminded (${last.ref})`;
  }
  const since = last ? sinceOf(last) : now.toISOString();

  const texts = await contentTexts(env);
  const lines = [
    ...(pitch ? changedLines(settings[APPROVED_TEXT_SETTING.pitch] ?? null, texts.pitch).map((l) => `Pitch · ${l}`) : []),
    ...(playbook ? changedLines(settings[APPROVED_TEXT_SETTING.playbook] ?? null, texts.playbook).map((l) => `Playbook · ${l}`) : []),
  ];
  const ref = mintRef();
  const sent = await emailOwner(env, {
    kind: "approval_request",
    employee: "Wynn",
    email: {
      what: `Brand emails are paused · ${ref}`,
      tldr: `Brand emails are paused since ${dayWords(new Date(since))}: ${what} changed. Approve the new words on the Learning Club page.`,
      tldrBullets: ["Approve on the Learning Club page"],
      sections: [
        { label: "What changed", bullets: lines.slice(0, 6) },
        { label: "Until then", bullets: ["Nothing goes to a brand", "A reply to this email approves nothing; the page does"] },
      ],
      // "In full" only when the list above was cut (6 Nov 2026 live read: four short lines told twice).
      details: [...(lines.length > 6 || lines.some((l) => l.length > 220) ? ["What changed, in full:", ...lines, ""] : []), TLC_SEND_SWITCH_URL, "", `Ref ${ref}`].join("\n"),
    },
    objectType: "tlc_send_pause", objectId: ref, cardId: null, cardKind: null, firmScope,
  });
  if (sent.length === 0) return "paused; the notice to her could not be sent, the next pass tries again";
  const notice: PauseNotice = { key, ref, at: now.toISOString(), since, pitch: hashes.pitch, playbook: hashes.playbook };
  await putSetting(env, PAUSE_NOTICE_SETTING, JSON.stringify(notice), "aie_wynn");
  await putSetting(env, PAUSE_RAISED_SETTING, ref, "aie_wynn");
  const reported = await reportStop(env, { why: `${what} changed on ${dayWords(now)}; her approval of the old text no longer holds; paused since ${dayWords(new Date(since))}` });
  await appendEvent(env, { eventType: "tlc.send_paused", actorType: "ai_employee", actorId: "aie_wynn", objectType: "open_loop", objectId: SEND_PAUSE_LOOP, firmScope, payload: { loop: SEND_PAUSE_LOOP, cleared: false, ref, changed: what, open_loops: reported } });
  return `paused; she was told (${ref}): ${what} changed (${reported})`;
}

/**
 * HER "APPROVE" ON THE PAUSE EMAIL. From her authenticated address only; it approves exactly the content the email
 * described (both hashes are stored, with the words), so the next drip pass sends again. A content that changed again
 * since that email is not approved by it: the next pass sends her a new notice.
 */
export async function applySendPauseApproval(
  env: Env,
  message: { fromHeader: string | null; authenticationResults: string | null; subject: string; body: string; mail?: Mail | null },
  deps: { readers?: readonly Reader[] } = {},
): Promise<{ handled: boolean; ref: string | null; detail: string }> {
  const body = (await mailOf(message.body, message.mail)).text;
  const ref = SEND_PAUSE_REF_RE.exec(body)?.[0] ?? SEND_PAUSE_REF_RE.exec(message.subject)?.[0] ?? null;
  if (!ref) return { handled: false, ref: null, detail: "no send-pause reference" };
  // Closed for good once the plan is loaded: a late reply to an old notice approves no old words.
  if (await planLoaded(env)) return { handled: false, ref, detail: `${ref} is closed: the 2027 plan replaced those words; nothing approved` };
  const last = await getSetting(env, PAUSE_NOTICE_SETTING).then((v) => { try { return JSON.parse(v ?? "null") as PauseNotice | null; } catch { return null; } });
  if (!last || last.ref !== ref) return { handled: false, ref, detail: "not the current send-pause notice" };
  const from = (addressIn(message.fromHeader) ?? "").toLowerCase();
  const approver = ((await getSetting(env, "brand_reply_approver_email")) ?? TLC_OWNER.email).toLowerCase();
  const verdict = authenticationVerdict(message.authenticationResults, from || null);
  if (![TLC_OWNER.email.toLowerCase(), approver].includes(from) || !verdict.passed) {
    await appendEvent(env, { eventType: "tlc.send_pause_refused", actorType: "system", actorId: "inbound_email", objectType: "tlc_send_pause", objectId: ref, payload: { from } });
    return { handled: false, ref, detail: `a reply to ${ref} was not accepted as hers` };
  }
  const said = herNoteOf(newTextOf(body).split(/\r?\n/).filter((l) => !/^\s*Ref\s+TLP-[A-Z0-9]{6}\s*$/.test(l)).join("\n"), TLC_OWNER.name);
  // WHAT SHE SAID IS READ BY A MODEL (22 Nov 2026): only a plain yes approves; "I can't say yes to this" never does.
  const { read } = await readInbound(env, { context: `Wynn's email "Brand emails are paused" (${ref}): the brand pitch or sales playbook changed, and it asks her to reply approve so brand emails send again`, from: message.fromHeader ?? from, subject: message.subject, words: said, firmScope: "west-peek", employeeId: "aie_wynn" }, deps.readers);
  const meant = approvesOf(read, said);
  if (meant.unsure) {
    // Unsure never approves: the pause email is asked again on the next pass, with a new reference.
    await putSetting(env, PAUSE_NOTICE_SETTING, "null", "aie_wynn");
    await appendEvent(env, { eventType: "tlc.send_pause_unsure", actorType: "system", actorId: "inbound_email", objectType: "tlc_send_pause", objectId: ref, payload: { reader: meant.reader } });
    return { handled: true, ref, detail: `her reply to ${ref} was not clearly an approve (${meant.reader}); nothing approved, the pause email is sent again` };
  }
  if (!meant.approved) return { handled: false, ref, detail: `a reply to ${ref} did not say approve (${readerWords(meant.reader)})` };
  const { contentHashes, contentTexts } = await import("./learningClub");
  const hashes = await contentHashes(env);
  if (hashes.pitch !== last.pitch || hashes.playbook !== last.playbook) {
    return { handled: true, ref, detail: "the content changed again after that email; nothing approved, a new notice follows on the next pass" };
  }
  const texts = await contentTexts(env);
  const by = TLC_OWNER.firmUserId;
  await (await import("./tlcFollowUpWords")).withdrawReplacedWords(env, "west-peek", new Date());
  await putSetting(env, PITCH_APPROVAL_HASH_SETTING, hashes.pitch, by);
  await putSetting(env, PLAYBOOK_APPROVAL_HASH_SETTING, hashes.playbook, by);
  await putSetting(env, APPROVED_TEXT_SETTING.pitch, texts.pitch, by);
  await putSetting(env, APPROVED_TEXT_SETTING.playbook, texts.playbook, by);
  // Her approve covers the pitch's template too (shared `pitchApprovalState`): later months need no new approval.
  const { approvePitchTemplate } = await import("./learningClub");
  await approvePitchTemplate(env, by);
  await appendEvent(env, { eventType: "tlc.setting", actorType: "firm_user", actorId: by, objectType: "tlc_setting", objectId: "pitch_and_playbook", payload: { what: "approve by email", ref, pitch: hashes.pitch, playbook: hashes.playbook, reader: meant.reader } });
  return { handled: true, ref, detail: "the current brand pitch and playbook are approved; sending restarts on the next pass" };
}

/**
 * A REPLY TO A RETIRED APPROVAL EMAIL IS ANSWERED (24 Dec 2026). Since 14 Dec a reply to a send-pause notice (TLP-*)
 * or to a draft list (TLC-*) approves nothing, and nobody was told. Her authenticated reply carrying one of those refs
 * gets one email per ref per day saying so, with the page link. No words are read, nothing is approved or sent to a
 * brand, and the reply carries on to the ordinary routing, so an instruction written in it is not swallowed.
 */
export async function answerRetiredApproveReply(
  env: Env,
  message: { fromHeader: string | null; authenticationResults: string | null; subject: string; body: string; mail?: Mail },
  now: Date = new Date(),
): Promise<string> {
  const body = (await mailOf(message.body, message.mail)).text;
  const pauseRef = SEND_PAUSE_REF_RE.exec(body)?.[0] ?? SEND_PAUSE_REF_RE.exec(message.subject)?.[0] ?? null;
  const ref = pauseRef ?? NOTICE_REF_RE.exec(body)?.[0] ?? NOTICE_REF_RE.exec(message.subject)?.[0] ?? null;
  if (!ref) return "no retired approval ref";
  // These notices go to her alone, and so does the answer: anyone else's reply is left to the ordinary routing.
  const from = (addressIn(message.fromHeader) ?? "").toLowerCase();
  if (from !== TLC_OWNER.email.toLowerCase() || !authenticationVerdict(message.authenticationResults, from).passed) return "not her authenticated reply";
  // A draft ref must be one we really sent.
  if (!pauseRef && !(await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_draft_notice WHERE ref = ?1").bind(ref).first())) return "unknown ref";
  const objectId = `${ref}:nothing-sent:${now.toISOString().slice(0, 10)}`;
  const told = await env.WP_OS_DB.prepare("SELECT 1 FROM event_record WHERE event_type = 'tlc.reply_nothing_sent' AND object_id = ?1").bind(objectId).first();
  if (told) return `${ref}: already told today`;
  const { emailOwner } = await import("./learningClub");
  // A pause notice asked her to approve words the 2027 plan has replaced: she is never asked for those again.
  const closed = pauseRef !== null && await planLoaded(env);
  const sent = await emailOwner(env, {
    kind: "approval_request",
    employee: "Wynn",
    email: {
      what: `TLC: your reply approved nothing \u00b7 ${ref}`,
      tldr: closed
        ? "That notice is closed: the 2027 sponsor plan replaced those words. Your reply approved nothing and sent nothing to a brand."
        : `Your reply approved nothing and sent nothing to a brand. Approve it here: ${TLC_SEND_SWITCH_URL}`,
      sections: closed
        ? [
          { label: "Why", bullets: ["The 2027 sponsor plan replaced the words that notice asked about", "Each 2027 email is approved on the Learning Club page"] },
          { label: "What to do", bullets: ["Nothing for that notice: those words will not be sent"] },
        ]
        : [
          { label: "Why", bullets: ["Replies to this kind of TLC email stopped approving anything on 14 December 2026", "The Learning Club page is the one place that approves"] },
          { label: "What to do", bullets: [`Open ${TLC_SEND_SWITCH_URL} and approve or change it there`] },
        ],
      details: [`Ref ${ref}`, TLC_SEND_SWITCH_URL].join("\n"),
    },
    objectType: "tlc_drip",
    objectId,
    cardId: null,
    cardKind: null,
    firmScope: "west-peek",
  }).catch(() => [] as string[]);
  // Not delivered = not recorded, so her next reply is answered.
  if (sent.length === 0) return `${ref}: could not email her`;
  await appendEvent(env, {
    eventType: "tlc.reply_nothing_sent", actorType: "system", actorId: "tlc_drip", objectType: "tlc_drip", objectId, firmScope: "west-peek",
    payload: { ref, at: now.toISOString() },
  });
  return `${ref}: told her the reply approved nothing and where to approve`;
}
