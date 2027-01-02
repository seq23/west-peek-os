/**
 * WREN'S ONE DAILY ROUND-UP OF THE FIRM INBOX, FOR SCOOTER (owner, 1 Jan 2027). Rules and wording: shared/work/inboxRoundup.ts.
 *
 * Code gathers who is waiting, one tool-less model read each writes the reply, and the stored words are what Scooter
 * sees and the only words that can leave, through the sender every outside email uses (chiefCorrespondence.ts). No agent
 * session runs, so nothing an outsider wrote can act.
 *
 * Every step is a row with a state, and a tick takes a row by moving its `next_at`, so a crash or a second tick repeats
 * no email. One row a Central day is the "one a day at most". Nothing here ever reminds.
 */
import type { Env } from "../env";
import { PARTNERS, isPartnerEmail, partnerByEmail } from "../../shared/registry/partners";
import { committedLpNamedIn } from "../../shared/ai/contentClass";
import { aiMemberLine } from "../../shared/email/aiLine";
import { formatExternalEmailApproval } from "../../shared/email/execEmail";
import { central, isWorkingDay } from "../../shared/work/lookAhead";
import { partnersOwnWords } from "../../shared/intake/replyBody";
import {
  ANSWER_DAYS, DECLINE_WORDS, LOOK_BACK_DAYS, MAX_OFFERS, MAX_SHOWINGS, PREPARE_HOUR, ROUNDUP_HOUR, ROUNDUP_LAST_HOUR,
  LINK, NO_ANSWER_KINDS, OFFER_SHAPE, answerContext, confirmation, inOrder, notReadyNote, offerPrompt, parseOffer, rewritePrompt, roundupEmail, saidPer, unreadNote,
  type Offer, type Shown, type Waiting,
} from "../../shared/work/inboxRoundup";
import { committedLps } from "../ai/committedLps";
import { structuredOutput } from "../ai/structuredOutput";
import { appendEvent } from "../events";
import { json, type RouteContext } from "../router";
import { HOME_FIRM_SCOPE } from "./authorize";
import { infoMailbox, infoStillWaiting, infoWords, waitingOnInfo, type Only } from "./firmMailbox";
import { notifyQuietly } from "./notifications";

const WREN = "aie_wren";
const KIND = "inbox_roundup";
const SCOOTER = PARTNERS.find((p) => p.firstName === "Scooter")!;
const SEQUOIA = PARTNERS.find((p) => p.firstName === "Sequoia")!;
const OFFER_OUTPUT = structuredOutput("inbox_roundup_offer", OFFER_SHAPE);
const MINUTE = 60_000;
/** Longer than any one step takes: a step that died is taken again after it. */
const HOLD = 10 * MINUTE;
const READ_TRIES = 3;
/** Unread for this long by the hour it is due, and he is told rather than left with silence. */
const UNREAD_TELL = 60 * MINUTE;
/** A yes that cannot be carried out yet is said so after this, and still goes as soon as it can. */
const CONFIRM_WAIT = 30 * MINUTE;

interface Day { central_day: string; state: string; work_card_id: string | null; unread_since: string | null; next_at: string; subject: string | null; body: string | null; send_to: string | null; only_from: string | null }
interface OfferRow {
  id: string; message_id: string; thread_id: string; message_ids: string; from_address: string; from_name: string; their_subject: string; arrived_at: string; state: string;
  central_day: string | null; n: number | null; offer_json: string | null; subject: string | null; body: string | null; both_partners: number; reply_id: string | null;
  version: number; next_version: number; decided_by: string | null; note: string | null; outcome: string | null; told: string | null; tries: number; shown_at: string | null;
}
interface ReplyRow { id: string; message_id: string | null; about_type: "inbox_roundup" | "inbox_offer"; about_id: string; from_address: string; subject: string; words: string; lines_json: string; question: string | null; tries: number; created_at: string }

const iso = (d: Date | number) => new Date(d).toISOString();
const clock = (now: Date) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" }).format(now).toLowerCase();
const offerOf = (row: OfferRow) => JSON.parse(row.offer_json ?? "{}") as Offer;
const personOf = (row: OfferRow) => offerOf(row).who || row.from_name;
const signed = (words: string) => `${words.trim()}\n\nWren\nWest Peek Ventures`;
const waitingMail = (row: OfferRow, words: string): Waiting => ({ messageId: row.message_id, threadId: row.thread_id, from: row.from_address, name: row.from_name, subject: row.their_subject, words, at: Date.parse(row.arrived_at), times: (JSON.parse(row.message_ids) as string[]).length });

/** Exactly what would leave: the words, the sign-off, how to stop, the address, and the AI line last. */
async function exactBody(env: Env, to: string, words: string): Promise<string> {
  const { outsideBody } = await import("./outsideFooter");
  const text = await outsideBody(env, { words: signed(words), to: [to], said: aiMemberLine("Wren"), unapproved: null });
  if (text === null) throw new Error("the unsubscribe link could not be made");
  return text;
}

async function letter(env: Env, m: { subject: string; text: string; objectType: string; objectId: string; to?: string; answering?: string | null; leaving?: () => void; approval?: { from: string; to: string; subject: string; body: string } }) {
  const { sendPartnersLetter } = await import("./execEmail");
  return sendPartnersLetter(env, { kind: "inbox_roundup", to: [m.to ?? SCOOTER.email], employee: "Wren", subject: m.subject, text: m.text, objectType: m.objectType, objectId: m.objectId,
    firmScope: HOME_FIRM_SCOPE, actorId: WREN, leaving: m.leaving, ...(m.answering ? { answering: { messageId: m.answering } } : {}), ...(m.approval ? { externalEmailApproval: m.approval } : {}) });
}

const tellSequoia = (env: Env, title: string, body: string, key: string) =>
  notifyQuietly(env, { firmUserId: SEQUOIA.firmUserId, kind: "EMPLOYEE_EXCEPTION", severity: "WARNING", title, body, objectType: KIND, objectId: key, dedupeKey: `inbox_roundup:${key}`, firmScope: HOME_FIRM_SCOPE });

// ── The switch: on until he says stop ────────────────────────────────────────────────────────

async function isOn(env: Env): Promise<boolean> {
  return (await env.WP_OS_DB.prepare("SELECT on_ FROM chief_look_ahead_switch WHERE chief_id = ?1 AND kind = ?2").bind(WREN, KIND).first<number>("on_")) !== 0;
}
async function turn(env: Env, on: boolean, by: string, words: string, now: Date): Promise<void> {
  await env.WP_OS_DB.prepare(`INSERT INTO chief_look_ahead_switch (chief_id, kind, on_, set_by, words, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
      ON CONFLICT (chief_id, kind) DO UPDATE SET on_ = ?3, set_by = ?4, words = ?5, at = ?6`).bind(WREN, KIND, on ? 1 : 0, by, words.slice(0, 500), iso(now)).run();
}

// ── The TEST: the same code, to the partner who asked, answering only their own side addresses ──────────────────

/** Until one TEST has gone all the way to a sent reply, nothing goes to Scooter. */
const testPassed = (env: Env) => env.WP_OS_DB.prepare("SELECT MIN(updated_at) AS at FROM inbox_roundup WHERE send_to IS NOT NULL AND reason = 'passed'").first<string>("at");

/** "TEST hello" and "Re: TEST hello". Said twice, here and in SQL, in the same steps. */
const isTest = (subject: string) => /^test(?![a-z0-9_])/.test(subject.toLowerCase().replaceAll("re:", "").replaceAll("fwd:", "").replaceAll("fw:", "").trimStart());
const BARE = "ltrim(replace(replace(replace(lower(their_subject), 're:', ''), 'fwd:', ''), 'fw:', ''))";

/** Which mail this round-up may touch: a TEST only TEST mail from the addresses it names, the real one everything but that. */
async function lane(env: Env, row: { only_from: string | null }): Promise<Only & { sql: string; list: string }> {
  const rows = row.only_from ? [row.only_from] : ((await env.WP_OS_DB.prepare("SELECT only_from FROM inbox_roundup WHERE only_from IS NOT NULL").all<{ only_from: string }>()).results ?? []).map((r) => r.only_from);
  const list = [...new Set(rows.flatMap((r) => JSON.parse(r) as string[]))], test = Boolean(row.only_from);
  return { has: (from, subject) => (list.includes(from) && isTest(subject)) === test, tested: (to) => !test && list.includes(to),
    sql: `${test ? "" : "NOT "}(from_address IN (SELECT value FROM json_each(?1)) AND (${BARE} = 'test' OR ${BARE} GLOB 'test[^a-z0-9_]*'))`, list: JSON.stringify(list) };
}

/** POST /api/inbox-roundup/test { from: [addresses] } — Sequoia only. It answers only mail from those addresses whose subject starts TEST. */
export async function handleTestRoundup(ctx: RouteContext): Promise<Response> {
  const { identity, env, request } = ctx;
  if (identity?.id !== SEQUOIA.firmUserId || !identity.roles.includes("MANAGING_PARTNER")) return json({ error: "not_found" }, { status: 404 });
  const asked = ((await request.json().catch(() => null)) as { from?: unknown } | null)?.from;
  const from = Array.isArray(asked) ? asked.map((a) => String(a).trim().toLowerCase()) : [];
  if (!from.length || from.length > 3 || from.some((a) => !/^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/.test(a) || isPartnerEmail(a))) return json({ error: "from must be 1 to 3 outside addresses of yours" }, { status: 400 });
  const now = new Date(), day = `TEST-${central(now).day}-${now.getTime()}`;
  await env.WP_OS_DB.prepare("INSERT INTO inbox_roundup (central_day, state, next_at, updated_at, send_to, only_from) VALUES (?1, 'GATHERING', ?2, ?2, ?3, ?4)").bind(day, iso(now), SEQUOIA.email, JSON.stringify(from)).run();
  return json({ day });
}

// ── The day ──────────────────────────────────────────────────────────────────────────────────

const setDay = (env: Env, day: string, state: string, now: Date, more: { reason?: string; hold?: number } = {}) =>
  env.WP_OS_DB.prepare("UPDATE inbox_roundup SET state = ?2, reason = COALESCE(?3, reason), next_at = ?4, updated_at = ?5 WHERE central_day = ?1")
    .bind(day, state, more.reason?.slice(0, 500) ?? null, iso(now.getTime() + (more.hold ?? 0)), iso(now)).run();

/** The offers and the answers, each its own step. Safe to call every minute. */
export async function runInboxRoundup(env: Env, now = new Date(), fetchImpl: typeof fetch = fetch): Promise<string> {
  if (!infoMailbox(env)) return "not set up";
  // Answers first: what he has already said is worked at any hour, any day.
  await workReplies(env, now, fetchImpl);
  return workDay(env, now, fetchImpl);
}

async function workDay(env: Env, now: Date, fetchImpl: typeof fetch): Promise<string> {
  const { day, hour } = central(now);
  const db = env.WP_OS_DB;
  // A send that began and never reported back may have gone: its offers can be answered, and it is never sent again.
  const stuck = await db.prepare("SELECT central_day FROM inbox_roundup WHERE state = 'SENDING' AND next_at <= ?1").bind(iso(now)).all<{ central_day: string }>();
  for (const s of stuck.results ?? []) await close(env, s.central_day, "UNKNOWN", now, "the send started and never reported back");
  await db.prepare("UPDATE inbox_roundup SET state = 'FAILED', reason = COALESCE(reason, 'the TEST did not finish that day') WHERE send_to IS NOT NULL AND state IN ('GATHERING','READING') AND substr(central_day, 6, 10) < ?1").bind(day).run();
  const claim = (d: string) => db.prepare("UPDATE inbox_roundup SET next_at = ?2, updated_at = ?3 WHERE central_day = ?1 AND state IN ('GATHERING','READING') AND next_at <= ?3").bind(d, iso(now.getTime() + HOLD), iso(now)).run();
  const test = await db.prepare("SELECT * FROM inbox_roundup WHERE send_to IS NOT NULL AND state IN ('GATHERING','READING') AND next_at <= ?1 LIMIT 1").bind(iso(now)).first<Day>();
  if (test && (await claim(test.central_day)).meta.changes) return test.state === "GATHERING" ? gather(env, test, now, ROUNDUP_HOUR, fetchImpl) : prepare(env, test, now, ROUNDUP_HOUR, fetchImpl);
  if (!isWorkingDay(day) || hour < PREPARE_HOUR || hour >= ROUNDUP_LAST_HOUR) {
    if (hour >= ROUNDUP_LAST_HOUR) await giveUp(env, day, now);
    return "not due";
  }
  if (!(await isOn(env))) return "off";
  const passed = await testPassed(env);
  if (!passed) {
    await tellSequoia(env, "Wren's round-up for Scooter has not started", "It waits for one TEST round-up to go all the way through. Nothing goes to Scooter before that.", "test-owed");
    return "waiting for its TEST";
  }
  // His first is a whole morning's work, never the end of the one the TEST passed in.
  if (central(new Date(passed)).day >= day) return "starts the next working day";
  await db.prepare("INSERT OR IGNORE INTO inbox_roundup (central_day, state, next_at, updated_at) VALUES (?1, 'GATHERING', ?2, ?2)").bind(day, iso(now)).run();
  if (!(await claim(day)).meta.changes) return "done or being worked";
  const row = (await db.prepare("SELECT * FROM inbox_roundup WHERE central_day = ?1").bind(day).first<Day>())!;
  if (row.state === "GATHERING") return gather(env, row, now, hour, fetchImpl);
  return prepare(env, row, now, hour, fetchImpl);
}

/** Past the last hour with nothing sent: the day is named failed, and what is waiting keeps for the next working day. */
async function giveUp(env: Env, day: string, now: Date): Promise<void> {
  const late = await env.WP_OS_DB.prepare("UPDATE inbox_roundup SET state = 'FAILED', reason = COALESCE(reason, 'it was not ready by 11'), updated_at = ?2 WHERE central_day = ?1 AND state IN ('GATHERING','READING')")
    .bind(day, iso(now)).run();
  if (!late.meta.changes) return;
  // Once an outage, like the unread note: the working day before already told him.
  const before = await env.WP_OS_DB.prepare("SELECT state FROM inbox_roundup WHERE central_day < ?1 AND send_to IS NULL ORDER BY central_day DESC LIMIT 1").bind(day).first<string>("state");
  if (before !== "FAILED" && before !== "UNREAD") await letter(env, { ...notReadyNote(), objectType: KIND, objectId: day }).catch((err) => console.error("inbox round-up: the not-ready note did not go", err));
  await tellSequoia(env, "Wren's round-up for Scooter did not go today", "It was not ready by 11 am. Nothing is lost: whoever is waiting comes first on the next working day.", `failed:${day}`);
}

async function gather(env: Env, row: Day, now: Date, hour: number, fetchImpl: typeof fetch): Promise<string> {
  const db = env.WP_OS_DB, only = await lane(env, row);
  let people;
  try {
    people = await waitingOnInfo(env, now, LOOK_BACK_DAYS, fetchImpl, only);
  } catch (err) {
    const since = row.unread_since ?? iso(now);
    await db.prepare("UPDATE inbox_roundup SET unread_since = ?2, reason = ?3, next_at = ?4 WHERE central_day = ?1")
      .bind(row.central_day, since, (err instanceof Error ? err.message : String(err)).slice(0, 300), iso(now.getTime() + 5 * MINUTE)).run();
    if (hour < ROUNDUP_HOUR || now.getTime() - Date.parse(since) < UNREAD_TELL - 5 * MINUTE) return "unread";
    // Once an outage: the working day before already told him.
    const before = await db.prepare("SELECT state FROM inbox_roundup WHERE central_day < ?1 AND send_to IS NULL ORDER BY central_day DESC LIMIT 1").bind(row.central_day).first<string>("state");
    const note = unreadNote(clock(new Date(since)));
    await db.prepare("UPDATE inbox_roundup SET state = 'UNREAD', subject = ?2, body = ?3, updated_at = ?4 WHERE central_day = ?1").bind(row.central_day, note.subject, note.text, iso(now)).run();
    if (before !== "UNREAD" && before !== "FAILED") await letter(env, { ...note, to: row.send_to ?? undefined, objectType: KIND, objectId: row.central_day });
    return "told him it is unread";
  }
  // `ids` are this person's emails since our last answer, so an answered exchange never counts against the next one.
  const shown = new Map(((await db.prepare("SELECT message_id, thread_id FROM inbox_offer WHERE shown_at IS NOT NULL").all<{ message_id: string; thread_id: string }>()).results ?? []).map((r) => [r.message_id, r.thread_id]));
  const fresh = people.filter((p) => p.ids.filter((id) => shown.get(id) === p.threadId).length < MAX_SHOWINGS);
  for (let i = 0; i < fresh.length; i += 50) {
    await db.batch(fresh.slice(i, i + 50).flatMap((p) => [
      // Their newest email stands for all of them: an older one not shown yet is set aside.
      db.prepare(`UPDATE inbox_offer SET state = 'CLOSED', outcome = 'they wrote again', updated_at = ?4 WHERE from_address = ?2 AND message_id <> ?3 AND state IN ('TO_READ','READY') AND ${only.sql}`).bind(only.list, p.from, p.messageId, iso(now)),
      db.prepare(`INSERT OR IGNORE INTO inbox_offer (id, message_id, thread_id, message_ids, from_address, from_name, their_subject, arrived_at, next_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)`)
        .bind(`ofr_${crypto.randomUUID()}`, p.messageId, p.threadId, JSON.stringify(p.ids), p.from, p.name.slice(0, 120), p.subject.slice(0, 200), iso(p.at), iso(now)),
    ]));
  }
  await setDay(env, row.central_day, "READING", now);
  return `${fresh.length} waiting`;
}

/** Reads what has not been read, three at a time; once all are read and it is time, the one email goes. */
async function prepare(env: Env, row: Day, now: Date, hour: number, fetchImpl: typeof fetch): Promise<string> {
  const db = env.WP_OS_DB;
  // A new morning tries again what the last one could not read.
  const only = await lane(env, row);
  const unread = (await db.prepare(`SELECT * FROM inbox_offer WHERE ${only.sql} AND state = 'TO_READ' AND (tries < ?2 OR central_day IS NOT ?3) ORDER BY arrived_at LIMIT 3`).bind(only.list, READ_TRIES, row.central_day).all<OfferRow>()).results ?? [];
  if (unread.length) {
    await Promise.all(unread.map((o) => readOffer(env, o, row.central_day, now, fetchImpl)));
    await setDay(env, row.central_day, "READING", now);
    return `read ${unread.length}`;
  }
  if (hour < ROUNDUP_HOUR) {
    await setDay(env, row.central_day, "READING", now);
    return "ready";
  }
  return send(env, row, now, fetchImpl);
}

async function readOffer(env: Env, o: OfferRow, day: string, now: Date, fetchImpl: typeof fetch): Promise<void> {
  const set = (state: string, m: { offer?: Offer; subject?: string; body?: string; both?: boolean; note?: string } = {}) =>
    env.WP_OS_DB.prepare("UPDATE inbox_offer SET state = ?2, central_day = CASE WHEN ?2 = 'READY' THEN NULL ELSE ?3 END, offer_json = ?4, subject = ?5, body = ?6, both_partners = ?7, note = ?8, updated_at = ?9 WHERE id = ?1 AND state = 'TO_READ'")
      .bind(o.id, state, day, m.offer ? JSON.stringify(m.offer) : null, m.subject ?? null, m.body ?? null, m.both ? 1 : 0, m.note ?? null, iso(now)).run();
  await env.WP_OS_DB.prepare("UPDATE inbox_offer SET tries = CASE WHEN central_day IS ?2 THEN tries + 1 ELSE 1 END, central_day = ?2 WHERE id = ?1").bind(o.id, day).run();
  try {
    const { hasAskedToStop } = await import("./outsideStop");
    if (await hasAskedToStop(env, o.from_address)) return void (await set("NOT_AN_OFFER", { note: "asked_to_stop" }));
    const lps = await committedLps(env, HOME_FIRM_SCOPE);
    // Not known is not "no": an LP's email is never put in front of him because a list could not be read.
    if (!lps.readable) return;
    const { written, whole, typed } = await infoWords(env, JSON.parse(o.message_ids) as string[], fetchImpl);
    const mail = waitingMail(o, written);
    // The whole email, quotes included, is checked here; only what they typed is read by a model.
    if (committedLpNamedIn([`${mail.name}\n${mail.from}\n${mail.subject}\n${whole}`], lps.names) !== null) return void (await set("NOT_AN_OFFER", { note: "lp_or_brokerage" }));
    if (!typed) return void (await set("NOT_AN_OFFER", { note: "only_forwarded" }));
    const offer = await writeOffer(env, offerPrompt(mail));
    if (offer === null) return;
    if ("left" in offer) return void (await set("NOT_AN_OFFER", { note: offer.left }));
    const subject = `Re: ${(LINK.test(o.their_subject) ? "" : o.their_subject).replace(/^(?:\s*(?:re|fwd?)\s*:)+\s*/i, "").replace(/[\r\n]+/g, " ").trim() || "your email"}`.slice(0, 160);
    const gate = await readGate(env, o.from_address, subject, offer.reply);
    if (gate.lp) return void (await set("NOT_AN_OFFER", { note: "lp_or_brokerage" }));
    await set("READY", { offer, subject, body: await exactBody(env, o.from_address, offer.reply), both: offer.money || gate.both });
  } catch (err) {
    console.error("inbox round-up: an email was not read this time", o.id, err);
  }
}

async function writeOffer(env: Env, prompt: string): Promise<ReturnType<typeof parseOffer>> {
  const { confidentialSeatRead } = await import("./partnerUnderstood");
  const read = await confidentialSeatRead(env, { prompt, firmScope: HOME_FIRM_SCOPE, employeeId: WREN, purpose: "one reply to offer Scooter from the firm inbox", output: OFFER_OUTPUT, expectedOutputTokens: 600 });
  return read.ok ? parseOffer(read.text) : null;
}

/** The check every outside email gets. Money, a lock-in, the fund deck, or a check that did not answer: both partners. */
async function readGate(env: Env, to: string, subject: string, words: string): Promise<{ both: boolean; lp: boolean }> {
  const { readNewMail } = await import("./chiefNewMail");
  const read = await readNewMail(env, WREN, to, subject, words);
  const both = (read.needs?.length ?? 0) > 1;
  return { both, lp: read.gate.lpOrBrokerage || (!both && read.needs?.[0] === SEQUOIA.email.toLowerCase()) };
}

async function send(env: Env, row: Day, now: Date, fetchImpl: typeof fetch): Promise<string> {
  const db = env.WP_OS_DB, day = row.central_day;
  const only = await lane(env, row);
  const ready = (await db.prepare(`SELECT * FROM inbox_offer WHERE ${only.sql} AND state = 'READY'`).bind(only.list).all<OfferRow>()).results ?? [];
  const ordered = inOrder(ready.map((o) => ({ o, at: Date.parse(o.arrived_at), deadline: offerOf(o).deadline })));
  const picked: OfferRow[] = [];
  let more = 0;
  for (const { o } of ordered) {
    if (picked.length === MAX_OFFERS) { more += 1; continue; }
    // Somebody may have answered by hand since it was read.
    let is;
    try { is = await infoStillWaiting(env, { threadId: o.thread_id, messageId: o.message_id, from: o.from_address, at: Date.parse(o.arrived_at) }, fetchImpl, only); } catch {
      await setDay(env, day, "READING", now, { reason: "info@ could not be read just before the send", hold: 5 * MINUTE });
      return "unread before the send";
    }
    if (is === "waiting") picked.push(o);
    else await db.prepare("UPDATE inbox_offer SET state = 'CLOSED', outcome = ?2, updated_at = ?3 WHERE id = ?1 AND state = 'READY'").bind(o.id, is === "answered" ? "somebody answered" : "they wrote again", iso(now)).run();
  }
  const unread = (await db.prepare(`SELECT id, from_address FROM inbox_offer WHERE ${only.sql} AND state = 'TO_READ'`).bind(only.list).all<{ id: string; from_address: string }>()).results ?? [];
  if (!picked.length) {
    if (unread.length) {
      // Nobody could be read: tried again until 11, then named failed. Never "nobody is waiting".
      await db.prepare(`UPDATE inbox_offer SET tries = 0 WHERE ${only.sql} AND state = 'TO_READ'`).bind(only.list).run();
      await setDay(env, day, "READING", now, { reason: "no model could read who is waiting", hold: 15 * MINUTE });
      return "nobody could be read yet";
    }
    await setDay(env, day, "NOTHING", now);
    return "nobody is waiting";
  }
  const before = new Set(((await db.prepare("SELECT message_id FROM inbox_offer WHERE shown_at IS NOT NULL").all<{ message_id: string }>()).results ?? []).map((r) => r.message_id));
  // Everybody else was read, so these could not be: a person is told rather than promised "tomorrow" for ever.
  for (const u of unread) await tellSequoia(env, "An email in info@ could not be read for Wren's round-up", `The one from ${u.from_address} could not be turned into a reply after ${READ_TRIES} tries. It is tried again on the next working day; please read it in info@.`, `unread-offer:${u.id}`);
  const noted = async (notes: readonly string[]) => await db.prepare("SELECT COUNT(*) AS n FROM inbox_offer WHERE state = 'NOT_AN_OFFER' AND central_day = ?1 AND note IN (SELECT value FROM json_each(?2))").bind(day, JSON.stringify(notes)).first<number>("n") ?? 0;
  const shown = picked.map((o, i) => shownOf({ ...o, n: i + 1 }, (JSON.parse(o.message_ids) as string[]).some((id) => before.has(id))));
  const mail = roundupEmail({ shown, more, leftAlone: await noted(NO_ANSWER_KINDS), forwarded: await noted(["only_forwarded"]), from: infoMailbox(env)!, name: partnerByEmail(row.send_to)?.firstName });
  if (row.send_to) mail.subject = mail.subject.replace("ACTION REQUIRED:", "ACTION REQUIRED: TEST:");
  const card = `wc_inbox_roundup_${day}`;
  await db.batch([
    // The letters hang on this card. It is a record, already done, so no agent is ever sent to work it.
    db.prepare("INSERT OR IGNORE INTO work_card (id, firm_scope, title, state, owner_type, owner_id, created_by) VALUES (?1, ?2, ?3, 'DONE', 'AI', ?4, 'inbox_roundup')").bind(card, HOME_FIRM_SCOPE, `Replies offered to Scooter from the firm inbox, ${day}`, WREN),
    db.prepare("UPDATE inbox_offer SET n = NULL, central_day = NULL WHERE central_day = ?1 AND state = 'READY'").bind(day),
    ...picked.map((o, i) => db.prepare("UPDATE inbox_offer SET n = ?2, central_day = ?3 WHERE id = ?1 AND state = 'READY'").bind(o.id, i + 1, day)),
    db.prepare("UPDATE inbox_roundup SET state = 'SENDING', work_card_id = ?2, subject = ?3, body = ?4, next_at = ?5, updated_at = ?6 WHERE central_day = ?1 AND state = 'READING'").bind(day, card, mail.subject, mail.text, iso(now.getTime() + HOLD), iso(now)),
  ]);
  // Read again at the send: a "stop" that arrived while it was being written wins.
  if (!row.send_to && !(await isOn(env))) { await setDay(env, day, "NOTHING", now, { reason: "he said stop" }); return "off"; }
  let left_us = false;
  try {
    const out = await letter(env, { ...mail, to: row.send_to ?? undefined, objectType: KIND, objectId: day, leaving: () => { left_us = true; } });
    if (out.sent) { await close(env, day, "SENT", now); return "sent"; }
    if (out.unknown) { await close(env, day, "UNKNOWN", now, out.reason ?? "the send broke part way"); return "unknown"; }
    await setDay(env, day, "READING", now, { reason: out.reason ?? "not sent", hold: 15 * MINUTE });
    return "not sent";
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    if (left_us) await close(env, day, "UNKNOWN", now, why);
    else await setDay(env, day, "READING", now, { reason: why, hold: 15 * MINUTE });
    return "broke";
  }
}

const shownOf = (o: OfferRow, again = false): Shown => {
  const offer = offerOf(o);
  return { n: o.n!, to: o.from_address, subject: o.subject!, text: o.body!, who: offer.who, wants: offer.wants, would: offer.would, money: o.both_partners === 1, again };
};

async function close(env: Env, day: string, state: "SENT" | "UNKNOWN", now: Date, reason?: string): Promise<void> {
  await env.WP_OS_DB.batch([
    env.WP_OS_DB.prepare("UPDATE inbox_roundup SET state = ?2, sent_at = ?3, reason = ?4, updated_at = ?3 WHERE central_day = ?1 AND state = 'SENDING'").bind(day, state, iso(now), reason?.slice(0, 300) ?? null),
    env.WP_OS_DB.prepare("UPDATE inbox_offer SET state = 'SHOWN', shown_at = ?2, updated_at = ?2 WHERE central_day = ?1 AND n IS NOT NULL AND state = 'READY'").bind(day, iso(now)),
  ]);
  if (state === "UNKNOWN") await tellSequoia(env, day.startsWith("TEST-") ? "Your TEST round-up may not have reached you" : "Wren's round-up may not have reached Scooter", `The send broke part way, so it was not sent again. ${day.startsWith("TEST-") ? "You" : "He"} can still answer it if it arrived.`, `unknown:${day}`);
  await appendEvent(env, { eventType: "inbox_roundup.sent", actorType: "ai_employee", actorId: WREN, objectType: KIND, objectId: day, firmScope: HOME_FIRM_SCOPE, payload: { state } }).catch(() => undefined);
}

// ── His answers ──────────────────────────────────────────────────────────────────────────────

/** Kept at the door (emailThread.ts has checked who wrote it and cut the quote); one email is one answer however often it is read. */
export async function keepRoundupReply(env: Env, m: { aboutType: string; aboutId: string; from: string; subject: string; words: string; messageId: string | null }, now = new Date()): Promise<void> {
  await env.WP_OS_DB.prepare(`INSERT OR IGNORE INTO inbox_roundup_reply (id, message_id, about_type, about_id, from_address, subject, words, next_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)`)
    .bind(`irr_${crypto.randomUUID()}`, m.messageId, m.aboutType, m.aboutId, m.from.toLowerCase(), m.subject.slice(0, 200), m.words.slice(0, 8000), iso(now)).run();
}

async function workReplies(env: Env, now: Date, fetchImpl: typeof fetch): Promise<void> {
  const db = env.WP_OS_DB;
  await db.prepare("UPDATE inbox_offer SET state = 'LEFT', outcome = 'he left it alone', updated_at = ?2 WHERE state = 'SHOWN' AND shown_at < ?1").bind(iso(now.getTime() - ANSWER_DAYS * 86_400_000), iso(now)).run();
  const take = async (table: string, id: string) =>
    (await db.prepare(`UPDATE ${table} SET next_at = ?2, tries = tries + 1 WHERE id = ?1 AND next_at <= ?3`).bind(id, iso(now.getTime() + HOLD), iso(now)).run()).meta.changes === 1;
  const work = async (states: string, act: typeof carryOut) => {
    for (const o of (await db.prepare(`SELECT * FROM inbox_offer WHERE state IN (${states}) AND next_at <= ?1 ORDER BY next_at LIMIT 10`).bind(iso(now)).all<OfferRow>()).results ?? []) {
      if (await take("inbox_offer", o.id)) await act(env, o, now, fetchImpl).catch((err) => console.error("inbox round-up: an answer was not carried out this time", o.id, err));
    }
  };
  // What the other partner did, or let run out, is settled before his new words are read.
  await work("'WAITING_BOTH'", settleBoth);
  for (const r of (await db.prepare("SELECT * FROM inbox_roundup_reply WHERE state = 'PENDING' AND next_at <= ?1 ORDER BY created_at LIMIT 5").bind(iso(now)).all<ReplyRow>()).results ?? []) {
    if (await take("inbox_roundup_reply", r.id)) await readReply(env, r, now).catch((err) => console.error("inbox round-up: a reply was not read this time", r.id, err));
  }
  await work("'YES','DECLINE','CHANGE','FIRST'", carryOut);
  for (const r of (await db.prepare("SELECT * FROM inbox_roundup_reply WHERE state = 'APPLIED' ORDER BY created_at LIMIT 5").all<ReplyRow>()).results ?? []) await confirm(env, r, now);
  await tellLater(env, now);
}

/** Each email that showed a reply's words carries their version; the round-up always shows the first. */
const versionThread = (o: OfferRow, version: number) => `${o.id}:v${version}`;
const versionShown = (r: ReplyRow) => r.about_type === "inbox_offer" ? Number(/:v(\d+)$/.exec(r.about_id)?.[1] ?? 0) : 1;

const shownIn = async (env: Env, r: ReplyRow): Promise<OfferRow[]> =>
  (await env.WP_OS_DB.prepare(`SELECT * FROM inbox_offer WHERE ${r.about_type === "inbox_offer" ? "id" : "central_day"} = ?1 AND shown_at IS NOT NULL ORDER BY n`).bind(r.about_id.replace(/:v\d+$/, "")).all<OfferRow>()).results ?? [];

async function readReply(env: Env, r: ReplyRow, now: Date): Promise<void> {
  const db = env.WP_OS_DB;
  const applied = (lines: string[], question: string | null) =>
    db.prepare("UPDATE inbox_roundup_reply SET state = 'APPLIED', lines_json = ?2, question = ?3 WHERE id = ?1 AND state = 'PENDING'").bind(r.id, JSON.stringify(lines), question).run();
  const words = partnersOwnWords(r.words).trim();
  const one = /^(stop|start)[\s.!]*$/i.exec(words)?.[1]?.toLowerCase();
  const offers = await shownIn(env, r);
  const open = offers.filter((o) => o.state === "SHOWN");
  const flip = async (on: boolean) => {
    if ((offers[0]?.central_day ?? r.about_id).startsWith("TEST-")) return `This was a TEST, so nothing changed. On a real one, "${on ? "start" : "stop"}" turns the round-up ${on ? "back on" : "off"}.`;
    await turn(env, on, r.from_address, words, now);
    const who = partnerByEmail(r.from_address)?.firstName ?? "A partner";
    await tellSequoia(env, `${who} turned Wren's inbox round-up ${on ? "back on" : "off"}`, `${who} replied "${words.slice(0, 200)}". ${on ? "The next one goes on the next working day somebody is waiting." : "Nobody is offered replies from info@ until it is turned back on. Mail still goes to its desk as before."}`, `switch:${r.id}`);
    // Stopped while this morning's was being made ready: the day is over, not failed.
    if (!on) await db.prepare("UPDATE inbox_roundup SET state = 'NOTHING', reason = 'he said stop', updated_at = ?1 WHERE send_to IS NULL AND state IN ('GATHERING','READING')").bind(iso(now)).run();
    return on ? "The round-up is back on." : "The round-up is off. Reply \"start\" here to bring it back.";
  };
  if (one) return void (await applied([await flip(one === "start")], null));
  const { readInbound } = await import("./inboundRead");
  const { read } = await readInbound(env, { context: answerContext((open.length ? open : offers).map((o) => shownOf(o))), from: r.from_address, subject: r.subject, words, firmScope: HOME_FIRM_SCOPE, employeeId: WREN, now });
  if (!read) {
    // Nothing is guessed and nothing is sent; the reply is read again every ten minutes.
    if (r.tries + 1 === 6) await tellSequoia(env, "An answer to Wren's round-up cannot be read yet", "No model could read a partner's reply for an hour. It is kept and tried again; nothing was sent.", `reply:${r.id}`);
    return;
  }
  // An out-of-office is no answer and gets none.
  if (read.senderKind !== "person") return void (await applied([], null));
  const said = saidPer(offers.map((o) => o.n!), read);
  const openTo = (o: OfferRow) => o.state === "SHOWN" || (o.state === "LEFT" && Date.parse(o.shown_at!) >= now.getTime() - ANSWER_DAYS * 86_400_000);
  if (read.wantsStop && !said.size) return void (await applied([await flip(false)], null));
  const lines: string[] = [], unclear: OfferRow[] = [];
  // "Yes to 1, and stop sending me these" is both.
  if (read.wantsStop) lines.push(await flip(false));
  for (const o of offers) {
    const s = said.get(o.n!);
    // Already recorded from this same reply: the last try stopped part way.
    if (!s || o.reply_id === r.id) continue;
    const taken = async (state: string, outcome: string | null) =>
      (await db.prepare("UPDATE inbox_offer SET state = ?2, decided_by = ?3, note = ?4, reply_id = ?5, outcome = ?6, tries = 0, next_at = ?7, updated_at = ?7 WHERE id = ?1 AND (state = 'SHOWN' OR (state = 'LEFT' AND shown_at >= ?8))")
        .bind(o.id, state, r.from_address, s.note, r.id, outcome, iso(now), iso(now.getTime() - ANSWER_DAYS * 86_400_000)).run()).meta.changes === 1;
    if (s.said === "ask" && openTo(o)) { unclear.push(o); continue; }
    // A yes counts only on the email that showed the words it would send.
    if (s.said === "send" && openTo(o) && versionShown(r) !== o.version) {
      lines.push(`${o.n}. Not sent: I changed the reply to ${personOf(o)} after that email. The exact new words are in their own email, and a yes there sends them.`);
      continue;
    }
    const state = { send: "YES", decline: "DECLINE", change: "CHANGE", first: "FIRST", leave: "LEFT", ask: "SHOWN" }[s.said];
    // The first answer on a number stands; the next one is told what was already done.
    if (!(await taken(state, s.said === "leave" ? `Left ${personOf(o)} alone.` : null))) {
      const was = await db.prepare("SELECT outcome FROM inbox_offer WHERE id = ?1").bind(o.id).first<string>("outcome");
      lines.push(`${o.n}. ${s.said === "leave" ? "Too late to hold it" : "Already settled"}${was ? `: ${was}` : "."}`);
    }
  }
  const question = unclear.length ? `For ${unclear.map((o) => `${o.n} (${personOf(o)})`).join(" and ")}: send it, change it, or leave it?`
    : !said.size && open.length ? "I could not tell which ones you mean, so I sent nothing. Which numbers should go?" : null;
  await applied(lines, question);
}

async function finish(env: Env, id: string, state: string, outcome: string, now: Date): Promise<void> {
  const db = env.WP_OS_DB;
  await db.prepare("UPDATE inbox_offer SET state = ?2, outcome = ?3, next_at = ?4, updated_at = ?4 WHERE id = ?1").bind(id, state, outcome, iso(now)).run();
}
const otherThan = (email: string | null) => (email?.toLowerCase() === SCOOTER.email.toLowerCase() ? SEQUOIA : SCOOTER).firstName;
const key = (o: OfferRow) => `rnd_${o.id}`;
const NO_THANKS = "You said no thanks.";

/** One waiting on the other partner's yes: what became of it, and a reply by hand meanwhile takes it off the table. */
async function settleBoth(env: Env, o: OfferRow, now: Date, fetchImpl: typeof fetch): Promise<void> {
  const { DECLINED } = await import("./chiefNewMail");
  const who = personOf(o), other = otherThan(o.decided_by);
  const at = () => env.WP_OS_DB.prepare("SELECT state, failure, effect_id FROM chief_correspondence WHERE id = ?1").bind(`ccr_${key(o)}`).first<{ state: string; failure: string | null; effect_id: string }>();
  const row = await at();
  if (row?.state === "SENT") return void (await finish(env, o.id, "SENT", o.outcome?.startsWith(NO_THANKS) ? `${other} agreed, and I told ${who} no thanks.` : `${other} said yes too, and it went to ${who}.`, now));
  if (row?.failure === DECLINED) return void (await finish(env, o.id, "CLOSED", `${other} said no, so I sent nothing to ${who}.`, now));
  // The other partner's link works for 72 hours. Run out, it is said to both and stays his to say again.
  // Only the newest link counts: one she has said yes to is on its way out, whatever ran out before it.
  const asked = await env.WP_OS_DB.prepare("SELECT status, expires_at, decided_at FROM chief_action_approval WHERE json_extract(action_json, '$.effect') = ?1 AND lower(json_extract(action_json, '$.for')) <> ?2 ORDER BY expires_at DESC LIMIT 1")
    .bind(row?.effect_id ?? null, o.decided_by!.toLowerCase()).first<{ status: string; expires_at: string; decided_at: string | null }>();
  const late = asked?.status === "APPROVED" && !!asked.decided_at && Date.parse(asked.decided_at) < now.getTime() - 60 * MINUTE;
  const off = () => env.WP_OS_DB.prepare("UPDATE chief_correspondence SET failure = ?2 WHERE id = ?1 AND state = 'PREPARED'").bind(`ccr_${key(o)}`, DECLINED).run();
  // A send that began and never ended may have left: that is not known, and is never said as "nothing went".
  if (row?.state === "UNCONFIRMED" || (late && row?.state === "SENDING")) {
    await finish(env, o.id, "FAILED", `${other} said yes too, but I could not confirm it reached ${who}, so I did not send it twice.`, now);
    // A send that ended said so to her then. One that never ended said nothing to anybody.
    if (row.state === "SENDING") await tellSequoia(env, `I could not confirm a reply reached ${who}`, `The reply to ${who} (${o.from_address}) began to leave info@ after the last yes and never reported back. I will not send it twice. Please look in info@'s Sent mail: if it is not there, write to them yourself.`, `unconfirmed:${o.id}`);
    return;
  }
  // Their no is kept on the link first: a stop right after it must not leave this waiting for good.
  if (asked?.status === "DECLINED" && (await off()).meta.changes) return void (await finish(env, o.id, "CLOSED", `${other} said no, so I sent nothing to ${who}.`, now));
  const its = await env.WP_OS_DB.prepare("SELECT only_from FROM inbox_roundup WHERE central_day = ?1").bind(o.central_day).first<{ only_from: string | null }>();
  const is = await infoStillWaiting(env, { threadId: o.thread_id, messageId: o.message_id, from: o.from_address, at: Date.parse(o.arrived_at) }, fetchImpl, await lane(env, its ?? { only_from: null }));
  if (is === "waiting") {
    if (!asked) return;
    // Open again for as long as a new offer is, or the yes he is asked for would be refused as too late.
    const again = async (outcome: string) => {
      await env.WP_OS_DB.prepare("UPDATE inbox_offer SET shown_at = ?2 WHERE id = ?1").bind(o.id, iso(now)).run();
      await finish(env, o.id, "SHOWN", outcome, now);
    };
    // A yes that sends, sends at once. An hour on and still here, it was refused before anything left.
    if (late) {
      return void (await again(`${other} said yes too, but the send did not go through, so nothing went to ${who}. Say yes again and I will try once more.`));
    }
    if (asked.status !== "PENDING" || asked.expires_at > iso(now)) return;
    await again(`${other} did not answer in three days, so nothing went to ${who}. Say yes again and I will ask once more.`);
    if (other === SEQUOIA.firstName) await tellSequoia(env, `Nothing went to ${who}: your yes ran out`, `${otherThan(SEQUOIA.email)} answered the reply to ${who} (${o.from_address}) and it needed your yes too. The link ran out after three days and nothing was sent. If it is asked again, you get a new link.`, `ran-out:${o.id}:${asked.expires_at}`);
    return;
  }
  if ((await off()).meta.changes) await finish(env, o.id, "CLOSED", is === "answered" ? `Somebody already answered ${who}, so nothing went.` : `${who} wrote again, so nothing went.`, now);
}

async function carryOut(env: Env, o: OfferRow, now: Date, fetchImpl: typeof fetch): Promise<void> {
  const db = env.WP_OS_DB, who = personOf(o);
  const done = (state: string, outcome: string) => finish(env, o.id, state, outcome, now);
  const its = await db.prepare("SELECT work_card_id, send_to, only_from FROM inbox_roundup WHERE central_day = ?1").bind(o.central_day).first<{ work_card_id: string | null; send_to: string | null; only_from: string | null }>();
  const day = its?.work_card_id;
  const partner = partnerByEmail(o.decided_by);
  if (!day || !partner) return void (await done("FAILED", `I could not act on ${who}. Nothing was sent.`));

  if (o.state === "FIRST") {
    const { openReplySession } = await import("./partnerSession");
    // Only what he typed is given as his words. Who wrote to us is a stranger's text, and goes in as information.
    const typed = await db.prepare("SELECT words FROM inbox_roundup_reply WHERE id = ?1").bind(o.reply_id).first<string>("words");
    await openReplySession(env, { from: { id: day, title: "Replies ready for info@", firm_scope: HOME_FIRM_SCOPE, owner_id: WREN }, partner, thread: `inbox_roundup:${o.central_day}`, messageKey: `${o.reply_id}:${o.id}`,
      words: partnersOwnWords(typed ?? "").trim(),
      about: { says: `This is about number ${o.n} on the round-up of info@: a person who wrote to the firm. Do what the partner asks about them and write back with what you find. Send that person nothing: the partner says yes on the round-up when ready.`,
        data: `They wrote from: ${o.from_address}\nThe name on their email: ${o.from_name.replace(/\s+/g, " ").slice(0, 80)}` } });
    return void (await done("SHOWN", `On it, and I will write back. Nothing goes to ${who} until you say so.`));
  }

  if (o.state === "CHANGE") {
    const was = offerOf(o);
    const mail = waitingMail(o, (await infoWords(env, JSON.parse(o.message_ids) as string[], fetchImpl)).written);
    const offer = await writeOffer(env, rewritePrompt(mail, was.reply, o.note ?? ""));
    if (!offer || "left" in offer) {
      if (o.tries + 1 >= READ_TRIES) await done("SHOWN", `I could not make that change to the reply to ${who}, so nothing was sent. The words you last saw still stand if you say yes to them.`);
      return;
    }
    const gate = await readGate(env, o.from_address, o.subject!, offer.reply);
    const body = await exactBody(env, o.from_address, offer.reply);
    const exact = { from: infoMailbox(env)!, to: o.from_address, subject: o.subject!, body };
    const shown = formatExternalEmailApproval(exact);
    // A new number for every letter: one that left before a crash names words nobody will send.
    const version = (await db.prepare("UPDATE inbox_offer SET next_version = next_version + 1 WHERE id = ?1 RETURNING next_version").bind(o.id).first<number>("next_version"))!;
    const both = Boolean(o.both_partners || offer.money || gate.both || gate.lp);
    const out = await letter(env, { to: partner.email, subject: shown.subject, objectType: "inbox_offer", objectId: versionThread(o, version), approval: exact,
      text: `${partner.firstName}, here is the reply to ${who} with your change. Reply "yes" and ${both && its.send_to ? "I send nothing: this is a TEST, and a real one like this needs both partners" : both ? `it goes to ${otherThan(partner.email)} for a yes too, because it is about money, terms or an investor` : "it goes"}. Nothing goes until you do.\n\n${shown.block}\n\nWren` });
    const went = out.sent || out.unknown;
    // The old words stay the row's words until the new ones have left for him.
    if (went) await db.prepare("UPDATE inbox_offer SET offer_json = ?2, body = ?3, both_partners = ?4, version = ?5 WHERE id = ?1")
      .bind(o.id, JSON.stringify({ ...was, reply: offer.reply }), body, both ? 1 : 0, version).run();
    return void (await done("SHOWN", went ? `Changed. The exact new words to ${who} are in their own email, and it waits for your yes.` : `I changed the reply to ${who} but could not email it to you, so nothing was sent. The words you last saw still stand if you say yes to them.`));
  }

  // Read again at the last moment: somebody may have answered by hand, or they may have written again.
  const is = await infoStillWaiting(env, { threadId: o.thread_id, messageId: o.message_id, from: o.from_address, at: Date.parse(o.arrived_at) }, fetchImpl, await lane(env, its));
  const { fileRoundupReply } = await import("./chiefCorrespondence");
  const no = o.state === "DECLINE";
  const begun = await db.prepare("SELECT 1 AS x FROM chief_correspondence WHERE id = ?1 AND state <> 'PREPARED'").bind(`ccr_${key(o)}`).first();
  // Once our own letter has begun, "answered" is most likely that letter: the send path says which, and never sends twice.
  if (is === "answered" && !begun) return void (await done("CLOSED", `Somebody already answered ${who}, so I sent nothing.`));
  if (is === "wrote_again") {
    const times = await db.prepare("SELECT COUNT(*) AS n FROM inbox_offer WHERE shown_at IS NOT NULL AND thread_id = ?1 AND message_id IN (SELECT value FROM json_each(?2))").bind(o.thread_id, o.message_ids).first<number>("n") ?? 0;
    return void (await done("CLOSED", `${who} has written again since, so I held this. ${times < MAX_SHOWINGS ? "The new one comes in the next round-up." : "I have offered this one twice, so the new one is in info@ for you to answer."}`));
  }
  // Nothing of a TEST ever reaches the other partner.
  if (its.send_to && o.both_partners === 1) return void (await done("CLOSED", `This was a TEST, so I sent nothing. A real one like this waits for ${otherThan(partner.email)}'s yes too.`));
  const words = no ? DECLINE_WORDS : offerOf(o).reply;
  const out = await fileRoundupReply(env, { key: key(o), chief: WREN, card: day, to: o.from_address, subject: o.subject!, text: no ? await exactBody(env, o.from_address, DECLINE_WORDS) : o.body!, words: `${o.from_address}\n${words}`, messageId: o.message_id, approver: partner.email, both: o.both_partners === 1 });
  // A TEST whose yes really sent, never a "no thanks", is what lets the first one go to Scooter. The first yes sets the time; a later one never moves it.
  if (out.sent && !no) await db.prepare("UPDATE inbox_roundup SET reason = 'passed', updated_at = ?2 WHERE send_to IS NOT NULL AND central_day = ?1 AND reason IS NOT 'passed'").bind(o.central_day, iso(now)).run();
  if (out.sent) return void (await done("SENT", no ? `Told ${who} no thanks at ${clock(now)}.` : `Sent to ${who} at ${clock(now)}.`));
  const other = otherThan(partner.email);
  if (out.waiting) return void (await done("WAITING_BOTH", `${no ? NO_THANKS : "You said yes."} It waits for ${other}, who has to say yes to this one too.`));
  // A refusal that passes (today's limit, a list that could not be read) never costs him his yes: it is tried again.
  if (PASSES.has(out.code) && Date.parse(o.shown_at!) >= now.getTime() - ANSWER_DAYS * 86_400_000) {
    return void (await db.prepare("UPDATE inbox_offer SET next_at = ?2 WHERE id = ?1").bind(o.id, iso(now.getTime() + 30 * MINUTE)).run());
  }
  await done("FAILED", `Not sent to ${who}: ${WHY_NOT[out.code] ?? "the send did not go through, and Sequoia has been told"}.`);
}

const PASSES = new Set(["CORRESPONDENCE_DAILY_LIMIT", "SENT_LIST_UNREADABLE", "DELIVERY_REFUSED", "SEND_NOT_STARTED", "APPROVAL_REQUEST_FAILED"]);
const WHY_NOT: Record<string, string> = {
  RECIPIENT_ASKED_TO_STOP: "they asked us to stop writing",
  CORRESPONDENCE_DAILY_LIMIT: "I have reached my limit of outside emails for today",
  MESSAGE_TO_ANSWER_NOT_FOUND: "their email is no longer in info@",
  ALREADY_SENT: "the same words already went to them",
  DELIVERY_UNCONFIRMED: "I could not confirm it was delivered, so I did not send it twice. Sequoia has been told",
};

/** One email back for the whole reply, once everything in it is settled. */
async function confirm(env: Env, r: ReplyRow, now: Date): Promise<void> {
  const db = env.WP_OS_DB;
  const mine = (await db.prepare("SELECT * FROM inbox_offer WHERE reply_id = ?1 ORDER BY n").bind(r.id).all<OfferRow>()).results ?? [];
  const waiting = mine.some((o) => !o.outcome);
  if (waiting && now.getTime() - Date.parse(r.created_at) < CONFIRM_WAIT) return;
  const claimed = await db.prepare("UPDATE inbox_roundup_reply SET state = 'CONFIRMING' WHERE id = ?1 AND state = 'APPLIED'").bind(r.id).run();
  if (!claimed.meta.changes) return;
  const subject = await db.prepare("SELECT subject FROM inbox_roundup WHERE central_day = ?1").bind(r.about_type === "inbox_offer" ? mine[0]?.central_day ?? null : r.about_id).first<string>("subject");
  const back = confirmation(subject ?? r.subject, mine.map((o) => ({ n: o.n!, did: o.outcome ?? `Not done yet for ${personOf(o)}: info@ or the writer is not answering. I keep trying, and nothing goes twice.` })), r.question);
  const lines = JSON.parse(r.lines_json) as string[];
  const settled = () => db.prepare("UPDATE inbox_roundup_reply SET state = 'CONFIRMED' WHERE id = ?1").bind(r.id).run();
  // "Great, thank you" with nothing open asks for nothing back.
  if (!mine.length && !lines.length && !r.question) return void (await settled());
  if (mine.length) await db.batch(mine.map((o) => db.prepare("UPDATE inbox_offer SET told = ?2 WHERE id = ?1").bind(o.id, o.outcome ?? "not done yet")));
  const text = [...lines, back.text].join("\n");
  // A confirmation that fails is not sent twice: the letters themselves are what matters, and they are on record.
  await letter(env, { to: r.from_address, subject: back.subject, text, objectType: r.about_type, objectId: r.about_id, answering: r.message_id ? `<${r.message_id}>` : null })
    .then((out) => out.sent ? undefined : tellSequoia(env, "Wren could not confirm a round-up answer", `The answer was carried out as recorded; the email saying so did not go: ${out.reason ?? "no reason given"}.`, `confirm:${r.id}`))
    .catch((err) => console.error("inbox round-up: the confirmation did not go", r.id, err));
  await settled();
}

/** What came after he was told "not done yet" or "it waits for Sequoia": once, when it is settled. */
async function tellLater(env: Env, now: Date): Promise<void> {
  const db = env.WP_OS_DB;
  const later = (await db.prepare(`SELECT o.* FROM inbox_offer o JOIN inbox_roundup_reply r ON r.id = o.reply_id AND r.state = 'CONFIRMED'
      WHERE o.told IS NOT NULL AND o.outcome IS NOT NULL AND o.told <> o.outcome AND o.state IN ('SENT','CLOSED','FAILED','WAITING_BOTH','SHOWN') ORDER BY o.central_day, o.n LIMIT 10`).all<OfferRow>()).results ?? [];
  for (const o of later) {
    if (!(await db.prepare("UPDATE inbox_offer SET told = outcome, updated_at = ?3 WHERE id = ?1 AND told = ?2").bind(o.id, o.told, iso(now)).run()).meta.changes) continue;
    const subject = await db.prepare("SELECT subject FROM inbox_roundup WHERE central_day = ?1").bind(o.central_day).first<string>("subject");
    const back = confirmation(subject ?? o.subject ?? "your round-up answer", [{ n: o.n!, did: o.outcome! }], null);
    await letter(env, { to: o.decided_by ?? undefined, subject: back.subject, text: back.text, objectType: KIND, objectId: o.central_day! }).catch((err) => console.error("inbox round-up: the later result did not go", o.id, err));
  }
}
