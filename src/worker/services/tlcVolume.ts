import { brandOnStopList, hasAskedToStop } from "./outsideStop";
import type { Env } from "../env";
import { appendEvent } from "../events";
import { neverBounceCheck } from "../effects/neverBounceClient";
import { isBettingCategory, monthWords, sponsorMixProblems, TLC_DRIP_DAYS, TLC_NO_BETTING_THROUGH } from "../../shared/tlc/learningClub";
import { defaultPersonReader, namedSql, personCleared, type NameDeps } from "./tlcNamedPerson";
import { brandKey } from "../../shared/tlc/mustPitch";
import { pilotHeldBack, PILOT_GUESTS, PILOT_WORDS } from "../../shared/tlc/pilot";
import { addressSendable, orderProspects, progressLine, weekStartUtc, weeklyRoom, type AddressResult, type ProspectBand } from "../../shared/tlc/volume";
import { TLC_MAX_SPONSORS_PER_EVENING } from "../../shared/tlc/sponsorPlan";

/**
 * MORE SPONSOR VOLUME (owner, 26 Oct 2026). The rules are in shared/tlc/volume.ts; this is where they touch the database.
 *
 *   · `addressCleared` — NeverBounce before any first email, once per address; a bounce marks the address for good.
 *   · `promoteProspects` — every drip pass: for each open club, nearest first, Wynn moves up to 10 new brands a week
 *     from Parker's list into the drip (through the one insert, `queueDeal`), unless the club's goal is met.
 *   · `outreachStopped` — an evening with three signed sponsors gets no new pitch and no follow-up.
 *   · `clubProgress` — the weekly email's line per club.
 *
 * Nothing here sends anything: a promoted brand gets a draft through the drip, behind the brand-send gate and her approval.
 */

export interface ProspectRow {
  id: string;
  event_id: string;
  brand: string;
  band: ProspectBand;
  category: string | null;
  contact_name: string | null;
  contact_email: string;
  contact_source_url: string;
  why_fit: string | null;
  rank: number;
  deal_id: string | null;
  promoted_at: string | null;
  dropped_reason: string | null;
  firm_scope: string;
}

/** Agreed sponsor cash for one club: deals agreed, paid or delivered; a product partner's in-kind value never counts. */
export async function committedCashUsd(env: Env, eventId: string): Promise<number> {
  const row = await env.WP_OS_DB.prepare(
    "SELECT COALESCE(SUM(cash_offer_usd), 0) AS usd FROM tlc_deal WHERE event_id = ?1 AND stage IN ('AGREED','PAID','DELIVERED') AND COALESCE(tier, '') != 'PRODUCT'",
  ).bind(eventId).first<{ usd: number }>();
  return row?.usd ?? 0;
}

export async function signedSponsorCount(env: Env, eventId: string): Promise<number> {
  const row = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM tlc_deal WHERE event_id = ?1 AND stage IN ('AGREED','PAID','DELIVERED')")
    .bind(eventId).first<{ n: number }>();
  return row?.n ?? 0;
}

/** A full evening (three signed sponsors) gets no new brand, no first pitch and no follow-up. */
export async function outreachStopped(env: Env, ev: { id: string }): Promise<boolean> {
  return (await signedSponsorCount(env, ev.id)) >= TLC_MAX_SPONSORS_PER_EVENING;
}

export type AddressAnswer = { ok: true } | { ok: false; refused: AddressResult } | { ok: false; wait: string };

/**
 * MAY A FIRST EMAIL GO TO THIS ADDRESS? Only when NeverBounce called it valid and it never bounced. An address with no
 * answer yet is checked now (once; the answer is stored); when NeverBounce cannot be asked, the email waits.
 */
export async function addressCleared(env: Env, email: string, now: Date, fetchImpl: typeof fetch = fetch): Promise<AddressAnswer> {
  const key = email.trim().toLowerCase();
  const have = await env.WP_OS_DB.prepare("SELECT result FROM tlc_address_check WHERE email = ?1").bind(key).first<{ result: AddressResult }>();
  if (have) return sendable(env, key, have.result);
  const answer = await neverBounceCheck(env.WP_OS_NEVERBOUNCE_API_KEY, key, fetchImpl);
  if (!answer.ok) return { ok: false, wait: answer.detail };
  await env.WP_OS_DB.prepare("INSERT INTO tlc_address_check (email, result, source, checked_at) VALUES (?1, ?2, 'neverbounce', ?3) ON CONFLICT (email) DO NOTHING")
    .bind(key, answer.result, now.toISOString()).run();
  return sendable(env, key, answer.result);
}

/**
 * Valid passes. "catchall" passes only for the ONE address chosen on a catch-all domain when a person's address was
 * worked out (services/tlcAddressGuess.ts, owner 15 Dec 2026); a bounce stops it for good like any other.
 */
async function sendable(env: Env, key: string, result: AddressResult): Promise<AddressAnswer> {
  if (addressSendable(result)) return { ok: true };
  if (result === "catchall" && (await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_address_guess WHERE email = ?1 AND kind = 'CATCHALL'").bind(key).first())) return { ok: true };
  return { ok: false, refused: result };
}

/**
 * NEVERBOUNCE'S ANSWER FOR ONE ADDRESS, asked once and stored (a bounce stored for good is the answer too). Null when
 * NeverBounce cannot be asked now. Used to work out a named person's address one guess at a time.
 */
export async function addressResult(env: Env, email: string, now: Date, fetchImpl: typeof fetch = fetch): Promise<AddressResult | null> {
  const key = email.trim().toLowerCase();
  const have = await env.WP_OS_DB.prepare("SELECT result FROM tlc_address_check WHERE email = ?1").bind(key).first<{ result: AddressResult }>();
  if (have) return have.result;
  const answer = await neverBounceCheck(env.WP_OS_NEVERBOUNCE_API_KEY, key, fetchImpl);
  if (!answer.ok) return null;
  await env.WP_OS_DB.prepare("INSERT INTO tlc_address_check (email, result, source, checked_at) VALUES (?1, ?2, 'neverbounce', ?3) ON CONFLICT (email) DO NOTHING")
    .bind(key, answer.result, now.toISOString()).run();
  return answer.result;
}

/** Did a real email to this address ever bounce? Then no email of any step goes to it again. */
export async function addressBounced(env: Env, email: string): Promise<boolean> {
  return Boolean(await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_address_check WHERE email = ?1 AND result = 'bounced'").bind(email.trim().toLowerCase()).first());
}

/**
 * THE CHECK FOR ONE DRIP EMAIL: a first email needs NeverBounce's valid; a follow-up (to an address we already wrote to)
 * needs only that the address never bounced — never a fresh paid check per follow-up.
 */
export async function dripAddressCheck(env: Env, email: string, step: number, now: Date, ownerSupplied = false): Promise<AddressAnswer> {
  // An address SHE gave (owner-supplied source) is hers to use: checked and shown to her, refused only on a bounce.
  if (ownerSupplied) return ownerAddressCheck(env, email, step, now);
  if (step === 0) return addressCleared(env, email, now);
  return (await addressBounced(env, email)) ? { ok: false, refused: "bounced" } : { ok: true };
}

/**
 * AN ADDRESS SHE GAVE WYNN HERSELF (owner, 31 Oct 2026). NeverBounce is asked once and its answer stored, so her
 * approval email can say it; anything but a real bounce lets the draft go to her (her own address is hers to use).
 * NeverBounce not answerable yet: the draft waits, like any first email.
 */
export async function ownerAddressCheck(env: Env, email: string, step: number, now: Date, fetchImpl: typeof fetch = fetch): Promise<AddressAnswer> {
  if (await addressBounced(env, email)) return { ok: false, refused: "bounced" };
  if (step > 0) return { ok: true };
  const key = email.trim().toLowerCase();
  if (await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_address_check WHERE email = ?1").bind(key).first()) return { ok: true };
  const answer = await neverBounceCheck(env.WP_OS_NEVERBOUNCE_API_KEY, key, fetchImpl);
  if (!answer.ok) return { ok: false, wait: answer.detail };
  await env.WP_OS_DB.prepare("INSERT INTO tlc_address_check (email, result, source, checked_at) VALUES (?1, ?2, 'neverbounce', ?3) ON CONFLICT (email) DO NOTHING")
    .bind(key, answer.result, now.toISOString()).run();
  return { ok: true };
}

/** A real email to this address bounced: it is never written to again, for any club (her rule: never follow up to a bounce). */
export async function recordBounce(env: Env, email: string, now: Date): Promise<void> {
  await env.WP_OS_DB.prepare(
    "INSERT INTO tlc_address_check (email, result, source, checked_at, detail) VALUES (?1, 'bounced', 'bounce', ?2, 'a sent email bounced') ON CONFLICT (email) DO UPDATE SET result = 'bounced', source = 'bounce', checked_at = excluded.checked_at, detail = excluded.detail",
  ).bind(email.trim().toLowerCase(), now.toISOString()).run();
}

/*
 * A STOP IS FOR THE WHOLE BRAND (owner, 16 Nov 2026: "We got an email saying unsubscribe for one of our brand emails so
 * never email that brand again"). Malin+Goetz's "unsubscribe." came from a colleague of the address we wrote to, and
 * only that one address was blocked. An unsubscribe or a no from anyone at a brand stops it for good: every address on
 * its domain and every club, matched on the brand's name (case, spacing, "+"/"&"/"and" ignored) or its mail domain.
 */
const FREE_MAIL = new Set(["gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com", "aol.com", "proton.me"]);
/** "Malin+Goetz", "Malin + Goetz" and "malin and goetz" are one brand. */
export function brandNameKey(brand: string): string {
  return brandKey(brand).replace(/\s*\(.*?\)\s*/g, " ").replace(/[+&]/g, " and ").replace(/[^a-z0-9]+/g, "");
}
/** The brand's mail domain (a subdomain counts as the brand's), or "" for a free mailbox. */
export function brandDomainOf(email: string): string {
  const host = (email.trim().toLowerCase().split("@")[1] ?? "").replace(/\.+$/, "");
  if (!host || FREE_MAIL.has(host)) return "";
  const parts = host.split(".");
  const cut = parts.length > 2 && parts[parts.length - 1]!.length === 2 && parts[parts.length - 2]!.length <= 3 ? 3 : 2;
  return parts.slice(-cut).join(".");
}
type StoppedRow = { id: string; brand: string; contact_email: string; stop_reason: string };
function sameBrand(row: { brand: string; contact_email: string }, brand: string, emails: readonly string[]): boolean {
  if (brandNameKey(row.brand) === brandNameKey(brand)) return true;
  const theirs = brandDomainOf(row.contact_email);
  return Boolean(theirs) && emails.some((e) => brandDomainOf(e) === theirs);
}
/** Has anyone at this brand (by name or domain) unsubscribed or said no? Then it is never emailed again. */
export async function brandStopped(env: Env, brand: string, ...emails: string[]): Promise<"UNSUBSCRIBED" | "DECLINED" | null> {
  // The firm's do-not-contact list first: a brand or a company on it is never queued, drafted or added again.
  if (await brandOnStopList(env, brandNameKey(brand))) return "UNSUBSCRIBED";
  for (const email of emails) if (await hasAskedToStop(env, email)) return "UNSUBSCRIBED";
  const rows = (await env.WP_OS_DB.prepare("SELECT id, brand, contact_email, stop_reason FROM tlc_deal WHERE stop_reason IN ('UNSUBSCRIBED','DECLINED')").all<StoppedRow>()).results ?? [];
  const hits = rows.filter((r) => sameBrand(r, brand, emails));
  return hits.some((r) => r.stop_reason === "UNSUBSCRIBED") ? "UNSUBSCRIBED" : hits.length ? "DECLINED" : null;
}
/** Stop every deal and unpromoted prospect of this brand, in every club. An unsubscribe outranks a no. */
export async function stopBrandEverywhere(env: Env, input: { brand: string; emails: readonly string[]; reason: "UNSUBSCRIBED" | "DECLINED"; now: Date }): Promise<number> {
  const at = input.now.toISOString();
  const ofBrand = ((await env.WP_OS_DB.prepare("SELECT id, brand, contact_email, stop_reason FROM tlc_deal").all<StoppedRow & { stop_reason: string | null }>()).results ?? [])
    .filter((d) => sameBrand(d, input.brand, input.emails));
  const deals = ofBrand.filter((d) => d.stop_reason !== "UNSUBSCRIBED" && !(input.reason === "DECLINED" && d.stop_reason === "DECLINED"));
  for (const d of deals) {
    await env.WP_OS_DB.prepare("UPDATE tlc_deal SET stop_reason = ?2, stage = CASE WHEN stage = 'DECLINED' THEN stage ELSE 'STOPPED' END, next_send_at = NULL, updated_at = ?3 WHERE id = ?1").bind(d.id, input.reason, at).run();
    await env.WP_OS_DB.prepare("UPDATE tlc_drip_message SET state = 'HELD', held_reason = ?2 WHERE deal_id = ?1 AND state = 'AWAITING_APPROVAL'")
      .bind(d.id, input.reason === "UNSUBSCRIBED" ? "the brand asked us to stop: never emailed again" : "the brand said no: never emailed again").run();
  }
  const prospects = ((await env.WP_OS_DB.prepare("SELECT id, brand, contact_email FROM tlc_prospect WHERE promoted_at IS NULL AND dropped_reason IS NULL").all<{ id: string; brand: string; contact_email: string }>()).results ?? [])
    .filter((p) => sameBrand(p, input.brand, input.emails));
  for (const p of prospects) {
    await env.WP_OS_DB.prepare("UPDATE tlc_prospect SET dropped_reason = ?2 WHERE id = ?1").bind(p.id, input.reason === "UNSUBSCRIBED" ? "the brand asked us to stop" : "the brand said no").run();
  }
  // Its answers waiting for approval, its armed follow-ups and pilot invitations go too, on every deal of the brand,
  // the one that just said it included (TLC fix 4).
  const { voidPendingReplies } = await import("./tlcBrandReply");
  const repliesSkipped = await voidPendingReplies(env, ofBrand.map((d) => d.id), input.reason === "UNSUBSCRIBED" ? "the brand asked us to stop: never emailed again" : "the brand said no: nothing more goes to it", input.now);
  if (deals.length || prospects.length) {
    await appendEvent(env, { eventType: "tlc.brand_stopped_everywhere", actorType: "ai_employee", actorId: "aie_wynn", objectType: "tlc_deal", objectId: brandNameKey(input.brand).slice(0, 120), payload: { reason: input.reason, deals: deals.length, prospects: prospects.length, replies_skipped: repliesSkipped } });
  }
  return deals.length;
}

/** The brand never goes out to that address: the deal stops, and the listed brand (if any) is marked with why. */
export async function refuseAddress(env: Env, deal: { id: string; contact_email: string }, result: AddressResult, now: Date): Promise<string> {
  const why = `the address did not pass NeverBounce (${result}), so it is never written to`;
  await env.WP_OS_DB.prepare("UPDATE tlc_deal SET stage = 'STOPPED', next_send_at = NULL, updated_at = ?2 WHERE id = ?1 AND first_sent_at IS NULL").bind(deal.id, now.toISOString()).run();
  await env.WP_OS_DB.prepare("UPDATE tlc_prospect SET dropped_reason = COALESCE(dropped_reason, ?2) WHERE deal_id = ?1").bind(deal.id, why).run();
  return why;
}

/**
 * A brand Wynn found carries the topic it was found for (`found_topic`; empty on Parker's own rows). If the club's topic
 * changes, the row is kept but is not counted or pitched until a new search finds the brand fits the new topic.
 */
const currentTopicSql = (t: string) => `(${t}.found_topic IS NULL OR ${t}.found_topic = (SELECT topic FROM tlc_event WHERE tlc_event.id = ${t}.event_id))`;
const waitingSql = (t: string) => `${t}.event_id = ?1 AND ${t}.promoted_at IS NULL AND ${t}.dropped_reason IS NULL AND ${currentTopicSql(t)}`;

async function prospectsReady(env: Env, eventId: string): Promise<ProspectRow[]> {
  return (await env.WP_OS_DB.prepare(`SELECT * FROM tlc_prospect p WHERE ${waitingSql("p")}`).bind(eventId).all<ProspectRow>()).results ?? [];
}

/** How many listed brands a club still has ready to pitch: only those with a named person (13 Dec 2026), so a list of unnamed inboxes never stops Wynn searching. */
export async function readyCount(env: Env, eventId: string): Promise<number> {
  return (await env.WP_OS_DB.prepare(`SELECT COUNT(*) AS n FROM tlc_prospect p WHERE ${waitingSql("p")} AND ${namedSql("p")}`).bind(eventId).first<{ n: number }>())?.n ?? 0;
}

/** Everything waiting on a club's list, named or not: what a club that is not open for selling yet already holds. */
export async function listedCount(env: Env, eventId: string): Promise<number> {
  return (await env.WP_OS_DB.prepare(`SELECT COUNT(*) AS n FROM tlc_prospect p WHERE ${waitingSql("p")}`).bind(eventId).first<{ n: number }>())?.n ?? 0;
}

/**
 * A brand Wynn found for a club that is not open for selling yet (25 Dec 2026): it waits on Parker's list and
 * `promoteProspects` moves it into the drip once the club opens. Nothing is drafted or sent from here. The same
 * refusals as `queueDeal`. A brand already waiting is rewritten only when it was found for an older topic.
 */
export async function addProspect(
  env: Env,
  d: { eventId: string; brand: string; category: string | null; contactName: string | null; contactEmail: string; contactSourceUrl: string; whyFit: string | null; firmScope: string; topic: string },
  now: Date,
): Promise<boolean> {
  if (await brandStopped(env, d.brand, d.contactEmail)) return false;
  const { addressClosed } = await import("./tlcMustPitch");
  if (await addressClosed(env, d.contactEmail)) return false;
  const have = await env.WP_OS_DB.prepare("SELECT id, promoted_at, dropped_reason, found_topic FROM tlc_prospect WHERE event_id = ?1 AND lower(brand) = lower(?2) LIMIT 1")
    .bind(d.eventId, d.brand).first<{ id: string; promoted_at: string | null; dropped_reason: string | null; found_topic: string | null }>();
  if (have) {
    if (have.promoted_at || have.dropped_reason || !have.found_topic || have.found_topic === d.topic) return false;
    await env.WP_OS_DB.prepare("UPDATE tlc_prospect SET category = ?2, contact_name = ?3, contact_email = ?4, contact_source_url = ?5, why_fit = ?6, found_topic = ?7, name_checked_at = NULL WHERE id = ?1")
      .bind(have.id, d.category, d.contactName, d.contactEmail.toLowerCase(), d.contactSourceUrl, d.whyFit, d.topic).run();
    return true;
  }
  const res = await env.WP_OS_DB.prepare(
    "INSERT OR IGNORE INTO tlc_prospect (id, event_id, brand, band, category, contact_name, contact_email, contact_source_url, why_fit, added_by, added_at, firm_scope, found_topic) VALUES (?1, ?2, ?3, 'PARTNER', ?4, ?5, ?6, ?7, ?8, 'aie_wynn', ?9, ?10, ?11)",
  ).bind(`tlp_${crypto.randomUUID()}`, d.eventId, d.brand, d.category, d.contactName, d.contactEmail.toLowerCase(), d.contactSourceUrl, d.whyFit, now.toISOString(), d.firmScope, d.topic).run();
  return (res.meta?.changes ?? 0) > 0;
}

/** New brands started for a club this ISO week, from any source. One held before its first email took nobody's place. */
export async function startedThisWeek(env: Env, eventId: string, now: Date): Promise<number> {
  return (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM tlc_deal WHERE event_id = ?1 AND created_at >= ?2 AND NOT (hold_reason IS NOT NULL AND first_sent_at IS NULL)").bind(eventId, weekStartUtc(now)).first<{ n: number }>())?.n ?? 0;
}

export interface PromoteResult {
  promoted: string[];
  dropped: string[];
  waiting: string[];
  stopped: string[];
  /** Listed brands with no named person yet: kept on the list and sent back to research, never dropped for it. */
  needsName: string[];
}

/** Names one pass may check, so a long list never spends the pass's time (the next pass goes on). */
export const NAME_CHECKS_PER_PASS = 8;

/**
 * WYNN'S TEN A WEEK. For each open club, nearest first: nothing when its goal is met; otherwise up to the week's room
 * of Parker's listed brands, Title candidates first, each through every earlier rule — her own contacts, a featured
 * partner's competitors, the betting and peptide rules, one brand per category per club, one live thread per address —
 * and NeverBounce. Each goes into the drip through `queueDeal`, the one insert, and is drafted for her approval there.
 */
export async function promoteProspects(
  env: Env,
  now: Date,
  firmScope = "west-peek",
  fetchImpl: typeof fetch = fetch,
  names: NameDeps = {},
): Promise<PromoteResult> {
  const out: PromoteResult = { promoted: [], dropped: [], waiting: [], stopped: [], needsName: [] };
  let nameChecks = 0;
  const reads: NameDeps = { ...names, person: (e, i) => (nameChecks++ < NAME_CHECKS_PER_PASS ? (names.person ?? defaultPersonReader)(e, i) : Promise.resolve(null)) };
  const { sellableEvents, categoryRival, CATEGORY_QUIET_DAYS } = await import("./learningClub");
  const { ownerContactedBrands, queueDeal } = await import("./tlcMustPitch");
  const mine = await ownerContactedBrands(env, firmScope);
  for (const ev of await sellableEvents(env, now, firmScope)) {
    if (await outreachStopped(env, ev)) {
      out.stopped.push(monthWords(ev.month));
      continue;
    }
    // TEN BRANDS IN PLAY PER CLUB AT MOST (Dec 14 rule, wired here 15 Dec 2026; services/tlcSendChecks.ts): the week's
    // room is never more than the club's free slots, so the rest stay on Parker's list for later.
    const { prospectRoom } = await import("./tlcSendChecks");
    let room = Math.min(weeklyRoom(await startedThisWeek(env, ev.id, now)), await prospectRoom(env, ev.id));
    if (room <= 0) continue;
    const cats = (() => {
      try { return JSON.parse(ev.sponsor_categories_json ?? "[]") as Array<{ category: string; bench?: boolean; excluded_brands?: string[] }>; } catch { return []; }
    })();
    const never = cats.flatMap((c) => c.excluded_brands ?? []).map((n) => n.toLowerCase());
    for (const p of orderProspects(await prospectsReady(env, ev.id))) {
      if (room <= 0) break;
      const drop = async (why: string) => {
        await env.WP_OS_DB.prepare("UPDATE tlc_prospect SET dropped_reason = ?2 WHERE id = ?1").bind(p.id, why).run();
        out.dropped.push(`${p.brand} (${monthWords(ev.month)}): ${why}`);
      };
      const brand = p.brand.toLowerCase();
      if (mine.has(brandKey(p.brand))) { await drop("Sequoia contacted them directly"); continue; }
      if (never.some((n) => brand.includes(n) || n.includes(brand))) { await drop("competes with a featured partner"); continue; }
      if (isBettingCategory(`${p.category ?? ""} ${p.brand}`) && ev.month <= TLC_NO_BETTING_THROUGH) { await drop("betting brands stay out of Q1 2027"); continue; }
      const mix = sponsorMixProblems(ev.month, [...cats, { category: p.category ?? "" }]);
      if (mix.length) { await drop(mix.join("; ")); continue; }
      const already = await env.WP_OS_DB.prepare("SELECT id FROM tlc_deal WHERE event_id = ?1 AND (lower(brand) = lower(?2) OR contact_email = lower(?3)) LIMIT 1").bind(ev.id, p.brand, p.contact_email).first<{ id: string }>();
      if (already) {
        await env.WP_OS_DB.prepare("UPDATE tlc_prospect SET dropped_reason = 'already in the drip for this club', deal_id = ?2 WHERE id = ?1").bind(p.id, already.id).run();
        continue;
      }
      // ONE BRAND PER CATEGORY PER CLUB AT A TIME (26 Oct 2026): not while a live brand holds it, nor two this week
      // (a brand promoted a moment ago is a queued, unsent brand in its category: the second check below).
      const cat = (p.category ?? "").trim().toLowerCase();
      if (cat && (await categoryRival(env, { id: "", event_id: ev.id, category: p.category, firm_scope: ev.firm_scope, created_at: now.toISOString() } as never, now))) continue;
      // A brand already queued in this category but not yet written to holds it too (it will be pitched first).
      if (cat && (await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_deal WHERE event_id = ?1 AND lower(trim(category)) = ?2 AND stage = 'PROSPECT' AND stop_reason IS NULL AND hold_reason IS NULL AND first_sent_at IS NULL LIMIT 1").bind(ev.id, cat).first())) continue;
      // ONE LIVE THREAD PER ADDRESS: the same inbox is never pitched for two clubs at once.
      const thread = await env.WP_OS_DB.prepare(
        `SELECT 1 FROM tlc_deal WHERE contact_email = lower(?1) AND stage NOT IN ('DECLINED','STOPPED')
            AND (stop_reason = 'REPLIED' OR (stop_reason IS NULL AND hold_reason IS NULL AND (drip_step < ?2 OR last_sent_at >= ?3))) LIMIT 1`,
      ).bind(p.contact_email, TLC_DRIP_DAYS.length, new Date(now.getTime() - CATEGORY_QUIET_DAYS * 86_400_000).toISOString()).first();
      if (thread) { out.waiting.push(`${p.brand} (${monthWords(ev.month)}): its inbox is already in a live thread`); continue; }
      const gone = await brandStopped(env, p.brand, p.contact_email);
      if (gone) { await drop(`the brand ${gone === "UNSUBSCRIBED" ? "asked us to stop" : "said no"}`); continue; }
      // A NAMED PERSON, OR IT STAYS ON THE LIST (owner, 13 Dec 2026): checked before NeverBounce is paid to look.
      const person = await personCleared(env, p, true, now, reads);
      if (!person.ok) {
        if ("wait" in person) out.waiting.push(`${p.brand} (${monthWords(ev.month)}): ${person.wait}`);
        else out.needsName.push(`${p.brand} (${monthWords(ev.month)}): ${person.needsName}`);
        continue;
      }
      // NEVERBOUNCE BEFORE THE FIRST EMAIL.
      const addr = await addressCleared(env, p.contact_email, now, fetchImpl);
      if (!addr.ok) {
        if ("refused" in addr) await drop(`the address did not pass NeverBounce (${addr.refused})`);
        else out.waiting.push(`${p.brand} (${monthWords(ev.month)}): ${addr.wait}`);
        continue;
      }
      const queued = await queueDeal(env, { eventId: ev.id, brand: p.brand, category: p.category, contactName: p.contact_name, contactEmail: p.contact_email, contactSourceUrl: p.contact_source_url, whyFit: p.why_fit, firmScope: ev.firm_scope }, now);
      if (!queued) continue;
      const deal = await env.WP_OS_DB.prepare("SELECT id FROM tlc_deal WHERE event_id = ?1 AND contact_email = lower(?2)").bind(ev.id, p.contact_email).first<{ id: string }>();
      await env.WP_OS_DB.prepare("UPDATE tlc_prospect SET deal_id = ?2, promoted_at = ?3 WHERE id = ?1").bind(p.id, deal?.id ?? null, now.toISOString()).run();
      room -= 1;
      out.promoted.push(`${p.brand} (${monthWords(ev.month)})`);
    }
  }
  if (out.promoted.length || out.dropped.length) {
    await appendEvent(env, { eventType: "tlc.prospects_promoted", actorType: "ai_employee", actorId: "aie_wynn", objectType: "tlc_prospect", objectId: weekStartUtc(now).slice(0, 10), firmScope, payload: { promoted: out.promoted.length, dropped: out.dropped.length, waiting: out.waiting.length } });
  }
  return out;
}

/** Each open club's line for the weekly email: what is signed, pitched / replied / yes, and what is ready. */
export async function clubProgress(env: Env, firmScope: string, now: Date): Promise<string[]> {
  const { openEvents } = await import("./learningClub");
  const { needsNameCount } = await import("./tlcNamedPerson");
  const lines: string[] = [];
  for (const ev of await openEvents(env, now, firmScope)) {
    if (pilotHeldBack(ev)) { lines.push(`${monthWords(ev.month)} (${ev.topic}): ${PILOT_WORDS}. About ${PILOT_GUESTS} guests, no sponsor needed, so Wynn is not pitching it.`); continue; }
    const counts = await env.WP_OS_DB.prepare(
      `SELECT SUM(CASE WHEN first_sent_at IS NOT NULL THEN 1 ELSE 0 END) AS pitched,
              SUM(CASE WHEN replied_at IS NOT NULL OR stop_reason = 'REPLIED' THEN 1 ELSE 0 END) AS replied,
              SUM(CASE WHEN stage IN ('AGREED','PAID','DELIVERED') THEN 1 ELSE 0 END) AS yes,
              SUM(CASE WHEN yes_at IS NOT NULL AND stage NOT IN ('AGREED','PAID','DELIVERED','DECLINED','STOPPED') THEN 1 ELSE 0 END) AS teaser
         FROM tlc_deal WHERE event_id = ?1`,
    ).bind(ev.id).first<{ pitched: number | null; replied: number | null; yes: number | null; teaser: number | null }>();
    const committedUsd = await committedCashUsd(env, ev.id);
    const sponsors = await signedSponsorCount(env, ev.id);
    lines.push(progressLine({
      club: monthWords(ev.month),
      topic: ev.topic,
      committedUsd,
      sponsors,
      pitched: counts?.pitched ?? 0,
      replied: counts?.replied ?? 0,
      yes: counts?.yes ?? 0,
      teaser: counts?.teaser ?? 0,
      ready: await readyCount(env, ev.id),
      needsName: (await needsNameCount(env, ev.id)).listed,
      stopped: sponsors >= TLC_MAX_SPONSORS_PER_EVENING,
    }));
  }
  return lines;
}
