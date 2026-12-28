#!/usr/bin/env node
/**
 * the-learning-club-holds-its-rules.mjs — `npm run validate:tlc`.
 *
 * THE LEARNING CLUB (owner-approved 22 Oct 2026) carries four hard rules. A test proves today's
 * behaviour; this proves the rules are still WIRED, in the files a future change would touch:
 *
 *   1 · NOTHING SENDS TO A BRAND BY DEFAULT. The switch row is seeded 'off'; the gate needs the
 *       exact string 'on', BOTH owner approvals and the firm's external-email switch; the external
 *       switch is not "enabled" in wrangler.toml; and the service files an `email.send` request
 *       only after `brandSendGate(` and executes one only through `executeExternalEffect(`.
 *   2 · AGENTS NEVER SPEND MONEY. No TLC file names a transport, a payment client, or any effect
 *       type other than `email.send`; the booking-pack prompt says the partners book and pay.
 *   3 · NO SPONSOR NAME OR AMOUNT IN THE PUBLIC REPO. No migration inserts a deal, a ticket or a
 *       story row.
 *   4 · THE NUMBERS ARE THE OWNER'S: drip 0/3/7/14 (pitch + up to three follow-ups, then never again; owner, 6 Nov 2026), 25–40 seats, $10 ticket max, $10,000 target,
 *       $7,500 floor, $5,000 cap, 3-day veto window, 21/14-day checks.
 *   5 · BRANDS WE MUST PITCH COME FIRST AND ARE NEVER DROPPED (owner, 23 Oct 2026). The batch calls
 *       `handleMustPitch(` before it reads the model's own picks; both paths pass the ONE contact check
 *       `contactReadOffPage(` (the person shown with a fitting role on a live page, at their own address, never a
 *       shared inbox; owner, 15 Dec 2026: "Loosen the rule"); a brand that fails it is written
 *       to tlc_way_in; and tlc_deal has ONE insert, `queueDeal`. No migration writes a way-in contact.
 *
 *   6 · MORE VOLUME, SAME RULES (owner, 26 Oct 2026). About 10 new brands per club per week
 *       (`TLC_NEW_BRANDS_PER_EVENT_WEEK = 10`); only NeverBounce's `valid` lets a first email go; the drip asks
 *       `dripAddressCheck(` before `fileDraft(` and again before it executes an approved email; a club whose goal is
 *       reached is skipped (`outreachStopped(`); a bounce marks the address for good (`recordBounce(`); Wynn's list
 *       goes into the drip only through `queueDeal(` (tlcVolume has no tlc_deal insert of its own).
 *
 *   7 · THE FOUR-EMAIL DRIP (owner, 6 Nov 2026; risk brain R-EML-04). Nothing goes after day 14 (`dripEndsAt(` in
 *       `nextDripAt`, `dripWindowClosed(` before a follow-up is drafted AND before an approved one is executed); the
 *       drip decides nothing for her: hands-off mode refuses every drip email, the drip files no hands-off yes, and the
 *       executor's owner guard has no follow-up pass (24 Dec 2026); a spam complaint calls `pauseForSpamComplaint(`, which turns the switch off.
 *
 * Hard-fails on zero: every file it reads must exist and be non-empty. `--self-test` plants each
 * violation and requires it to be caught.
 */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { stripCommentsFor } from "./lib/strip-comments.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const FILES = {
  shared: "src/shared/tlc/learningClub.ts",
  sendFloor: "src/shared/tlc/sendFloor.ts",
  service: "src/worker/services/learningClub.ts",
  mustPitch: "src/worker/services/tlcMustPitch.ts",
  volume: "src/shared/tlc/volume.ts",
  volumeService: "src/worker/services/tlcVolume.ts",
  migration: "migrations/0259_the_learning_club_and_wynn_returns.sql",
  wrangler: "wrangler.toml",
  authorize: "src/worker/services/authorize.ts",
  executor: "src/worker/effects/executor.ts",
  spamPause: "src/worker/services/tlcSpamPause.ts",
  handsOff: "src/shared/tlc/handsOff.ts",
  handsOffService: "src/worker/services/tlcHandsOff.ts",
  sendGuard: "src/worker/services/tlcSendGuard.ts",
  words: "src/worker/services/tlcWords.ts",
  sponsorPlan: "src/shared/tlc/sponsorPlan.ts",
  page: "src/client/pages/LearningClubPanel.tsx",
};

// Product source is read WITHOUT its comments: a sentence explaining a rule must never satisfy it,
// and a sentence naming a forbidden thing must never trip it. The same holds for SQL.
function read(rel) {
  const full = path.join(ROOT, rel);
  if (!existsSync(full)) return null;
  return stripCommentsFor(rel, readFileSync(full, "utf8"));
}

export function check(src) {
  const f = [];
  for (const [k, v] of Object.entries(src)) {
    if (k === "migrations") continue;
    if (!v || !v.trim()) f.push(`${k}: file missing or empty — a scan that read nothing is not a pass`);
  }
  if (f.length) return f;
  const { shared, service, migration, wrangler, migrations, mustPitch, volume, volumeService, authorize, executor, spamPause, handsOff, handsOffService, sendGuard, words, page, sendFloor } = src;

  // 7 · The four-email drip: never after day 14, no policy decides a drip email, a spam complaint stops everything.
  if (!/due > dripEndsAt\(firstSentAt\) \? null/.test(shared)) f.push("nextDripAt no longer refuses a follow-up after day 14");
  if (!/if \(seatGone \|\| dripWindowClosed\(deal\.drip_step, deal\.first_sent_at/.test(service) || !/if \(dripWindowClosed\(m\.step, deal\.first_sent_at/.test(service)) f.push("the drip no longer checks day 14 both before drafting and before sending a follow-up");
  if (!/if \(drip\) return \{ ok: false, reason: drip\.step === 0 \? "a_first_email_waits_for_the_owner" : "a_follow_up_waits_for_a_partner" \};/.test(handsOffService)) f.push("hands-off mode can decide a drip email: a first email and a follow-up are refused by name");
  if (/approveByHandsOff\(/.test(service)) f.push("the drip files a hands-off yes: a first email always waits for her");
  if (!/if \(card\.decided_by === DRIP_STEP_2_POLICY\)\s*\{\s*return \{ ok: false, reason: "receipt_policy_not_applicable" \};/.test(authorize)) f.push("the authorizer no longer refuses silent DRIP_STEP_2_POLICY auto-approval");
  if (!/if \(!herApproval && !handsOff\) throw new Error\("TLC_BRAND_OWNER_APPROVAL_REQUIRED/.test(executor)) f.push("the executor's owner guard lets a brand email through without her yes or a hands-off answer");
  if (!/const verifiedComplaint = kind === "COMPLAINED" && authenticationVerdict\(input\.authenticationResults \?\? null, address\)\.passed;/.test(service) || !/if \(verifiedComplaint\) \{[\s\S]{0,200}pauseForSpamComplaint\(/.test(service)) f.push("a verified spam complaint no longer pauses brand sending (or an unverified one does)");
  if (!/putSetting\(env, BRAND_SEND_SETTING, "off"/.test(spamPause)) f.push("the spam-complaint pause no longer turns the brand-send switch off");

  // 1 · The send gate.
  if (!/INSERT INTO tlc_setting \(key, value, set_by\) VALUES \('brand_send', 'off'/.test(migration)) f.push("the brand-send switch is not seeded 'off' in 0259");
  // Read inside the gate itself: the same words elsewhere in the file (partnerChoseStop) must not satisfy it.
  const sendGate = /export function brandSendGate\([\s\S]*?\n}\n/.exec(shared)?.[0] ?? "";
  if (!/settings\[BRAND_SEND_SETTING\] !== "on"/.test(sendGate)) f.push("brandSendGate does not require the exact string 'on'");
  // 22 Oct 2026: an approval is of exact content: the gate compares stored hashes to the current ones.
  if (!/approvalState\(settings, PITCH_APPROVAL_HASH_SETTING, hashes\.pitch, hashes\.pitchWords\)/.test(shared) || !/approvalState\(settings, PLAYBOOK_APPROVAL_HASH_SETTING, hashes\.playbook, hashes\.playbookWords\)/.test(shared)) f.push("brandSendGate does not require both owner approvals of the current content");
  // 16 Dec 2026: the pitch approved once as a template, only with hands-off mode exactly 'on', only for a pitch she
  // approved herself before, and never when a month's own words name a price (shared pitchApprovalState).
  if (!/const pitch = pitchApprovalState\(settings, hashes\);/.test(shared)) f.push("brandSendGate does not read the pitch approval through pitchApprovalState");
  if (!/if \(exact !== "CHANGED" \|\| settings\[HANDS_OFF_SETTING\] !== "on" \|\| !hashes\.pitchTemplate\) return exact;/.test(shared)) f.push("the pitch template stands in for her approval without hands-off mode, or without her own earlier approval");
  if (!/if \(!Array\.isArray\(hashes\.clubWordsWithPrice\) \|\| hashes\.clubWordsWithPrice\.length > 0\) return exact;/.test(shared)) f.push("the pitch template stands in for her approval when a month's own words name a price");
  // 6 Nov 2026: the exact content is the exact page, or the exact words she approved (a restyle keeps every word),
  // or those words with only the phrases she ordered herself changed (OWNER_ORDERED_WORDING, 6 Nov 2026).
  if (!/if \(stored === current\) return "APPROVED";/.test(shared) || !/words === currentWords(?: \|\| withOwnerOrderedWording\(words\) === currentWords)? \? "APPROVED" : "CHANGED"/.test(shared)) f.push("an approval is not tied to the exact content it approved");
  // One TLC recipient list, enforced at the partner-mail door (22 Oct 2026: Sequoia only).
  if (!/TLC_RECIPIENTS: readonly string\[\] = \[TLC_OWNER\.email\]/.test(shared)) f.push("TLC mail is not addressed from the one recipient list");
  if (/scooter@/i.test(shared) || /scooter@/i.test(service)) f.push("a TLC file names Scooter's address");
  // 23 Oct 2026: outside email is her Outside email list, asked through ONE function.
  if (!/if \(!outside\.allowed\) reasons\.push\(/.test(shared)) f.push("brandSendGate does not require the Outside email list's answer");
  if (/WP_OS_AI_EMAIL_EXTERNAL/.test(shared) || /\benv\./.test(shared.slice(shared.indexOf("export function brandSendGate"), shared.indexOf("export function brandSendGate") + 1600))) f.push("brandSendGate reads an env var instead of outsideEmailAllowed's answer");
  if (!/outsideEmailAllowed\(env, \{ job: TLC_BRAND_SALES_JOB \}\)/.test(service)) f.push("the TLC service does not ask outsideEmailAllowed for TLC brand sales");
  if (/WP_OS_AI_EMAIL_EXTERNAL\s*=/.test(wrangler)) f.push("wrangler.toml still sets the retired all-or-nothing WP_OS_AI_EMAIL_EXTERNAL");
  // 24 Oct 2026: drafts are filed through ONE helper, fileDraft (the drip and a "change N" redraft). Inside the
  // drip the gate is read and a closed gate HOLDS before fileDraft is called; the redraft asks the same gate first.
  const dripAt = service.indexOf("export async function runDrip(");
  const dripBody = dripAt < 0 ? "" : service.slice(dripAt, service.indexOf("\nexport async function ", dripAt + 10));
  const gateAt = dripBody.indexOf("brandSendGate(");
  const heldAt = dripBody.indexOf("if (!gate.open) {");
  const fileAt = dripBody.indexOf("await fileDraft(");
  if (gateAt < 0 || fileAt < 0 || heldAt < 0 || !(gateAt < heldAt && heldAt < fileAt)) f.push("a brand email can be filed without passing the gate first");
  if ((service.match(/INSERT INTO external_effect_request/g) ?? []).length !== 2) f.push("a brand email is filed somewhere other than fileDraft and the pitch follow-up");
  const notice = read("src/worker/services/tlcDraftNotice.ts") ?? "";
  if (/fileDraft\(/.test(notice) && !(notice.indexOf("brandGateFor(env)") > -1 && notice.indexOf("brandGateFor(env)") < notice.lastIndexOf("fileDraft("))) f.push("a redraft is filed without asking the brand-send gate first");
  if (!/executeExternalEffect\(/.test(service)) f.push("brand email is not executed through executeExternalEffect");
  if (!/requestApproval\(/.test(service)) f.push("brand email is filed without an approval card");

  // 2 · No spend.
  for (const [name, text] of [["shared", shared], ["service", service]]) {
    if (/\b(sendViaResend|sendViaCloudflare|sendViaGmail)\s*\(/.test(text)) f.push(`${name}: calls a mail transport directly`);
    if (/stripe|paypal|square\.com|checkout\.session|payment_intent|payouts?\b/i.test(text)) f.push(`${name}: names a payment client`);
    for (const m of text.matchAll(/effect_type[^'"\n]*['"]([a-z_.]+)['"]/g)) if (m[1] !== "email.send") f.push(`${name}: files an effect other than email.send (${m[1]})`);
  }
  if (!/partners, who book and pay\. You never book, reserve or pay for anything/.test(service)) f.push("the booking-pack prompt no longer says the partners book and pay");

  // 3 · No sponsor data in the repo.
  for (const [file, text] of migrations) {
    if (/INSERT\s+(OR\s+\w+\s+)?INTO\s+(tlc_deal|tlc_ticket|tlc_story|tlc_source)\b/i.test(text)) f.push(`${file}: writes sponsor, ticket or story rows into the public repo`);
  }

  // 4 · The owner's numbers.
  const pins = [
    // Her flow (shared/tlc/brandFlow.ts): the first pitch and ONE follow-up at day 12 (owner, 4 Nov 2026; was day 4), no more.
    [/TLC_DRIP_DAYS = \[0, 3, 7, 14\] as const/, "drip days 0/3/7/14 (the pitch and up to three follow-ups)"],
    [/TLC_SEATS = \{ min: 25, max: 40 \}/, "25–40 seats"],
    [/TLC_FUNDED_EVENTS_BEFORE_NON_AI = 6;/, "six funded clubs before a no-AI-angle primary"],
    // The 2027 plan (owner, 24 Dec 2026): one level, and its price lives in the private database, never in this repo.
    [/TITLE: \{ label: "Title sponsor", priceUsd: null/, "one level, Title sponsor, with no price in the repo"],
    [/TLC_VETO_DAYS = 3;/, "3-day veto window"],
    [/TLC_GO_CHECK_DAYS = \[21, 14\]/, "21/14-day checks"],
  ];
  for (const [re, what] of pins) if (!re.test(shared)) f.push(`the owner's number moved: ${what}`);
  // At most three sponsors an evening and two evenings sold before the first has happened, asked at both doors a
  // partner can record a yes through.
  const { sponsorPlan } = src;
  if (!/TLC_MAX_SPONSORS_PER_EVENING = 3;/.test(sponsorPlan) || !/here\.length >= TLC_MAX_SPONSORS_PER_EVENING\)/.test(sponsorPlan)) f.push("the owner's number moved: three sponsors an evening");
  if (!/TLC_EVENINGS_BEFORE_FIRST = 2;/.test(sponsorPlan) || !/sold\.size >= TLC_EVENINGS_BEFORE_FIRST\)/.test(sponsorPlan)) f.push("the owner's number moved: two evenings before the first");
  if (!/signingRefusalFor\(env, deal\.id, undefined, by\)/.test(service)) f.push("a yes by reply is recorded without asking the signing rules");
  if (!/signingRefusalFor\(ctx\.env, deal\.id, undefined, ctx\.identity\?\.email\)/.test(service)) f.push("a partner signs a deal without the signing rules being asked");

  // 5 · Brands we must pitch: first, the same address check, never dropped, one insert.
  // The batch works one club per tick (24 Oct 2026): runBrandBatch must hand each club to brandBatchForClub,
  // and the rules below are read off that one club's body.
  const runAt = service.indexOf("async function runBrandBatch(");
  const runBody = runAt < 0 ? "" : service.slice(runAt, service.indexOf("\nasync function ", runAt + 10));
  if (!/brandBatchForClub\(/.test(runBody)) f.push("the brand batch does not work its clubs through brandBatchForClub");
  const batchAt = service.indexOf("async function brandBatchForClub(");
  const batchBody = batchAt < 0 ? "" : service.slice(batchAt, service.indexOf("\nasync function ", batchAt + 10));
  const mustAt = batchBody.indexOf("handleMustPitch(");
  const picksAt = batchBody.indexOf("for (const b of brands)");
  if (mustAt < 0 || picksAt < 0 || !(mustAt < picksAt)) f.push("the brand batch does not handle the must-pitch brands before the model's own picks");
  // The one check (owner, 15 Dec 2026, "Loosen the rule"): the person shown with a fitting role on a live page, at their
  // own address, never a shared inbox. The address need not be on the page; NeverBounce checks it before email 1.
  if (!/contactReadOffPage\([^;\n]*?email, source, check, pageText\)/.test(batchBody)) f.push("the model's own picks do not pass the one contact check");
  if (!/contactReadOffPage\([^;\n]*?email, source, check, pageText\)/.test(mustPitch.slice(mustPitch.indexOf("export async function handleMustPitch")))) f.push("must-pitch brands do not pass the one contact check");
  const checkAt = mustPitch.indexOf("export async function contactReadOffPage(");
  const checkBody = checkAt < 0 ? "" : mustPitch.slice(checkAt, mustPitch.indexOf("\n}\n", checkAt));
  if (!/isRoleInbox\(email\)/.test(checkBody)) f.push("the contact check no longer refuses a shared inbox");
  if (!/personOnPage\(/.test(checkBody)) f.push("the contact check no longer requires the person on the page");
  if (!/INSERT INTO tlc_way_in/.test(mustPitch)) f.push("a must-pitch brand with no address is not written as a Needs a way in item");
  const dealInserts = [service, mustPitch, volumeService].reduce((n, t) => n + (t.match(/INSERT (OR \w+ )?INTO tlc_deal\b/g) ?? []).length, 0);
  if (dealInserts !== 1) f.push(`tlc_deal has ${dealInserts} inserts; there must be one (queueDeal)`);
  for (const [file, text] of migrations) {
    if (/INSERT\s+(OR\s+\w+\s+)?INTO\s+tlc_way_in\b/i.test(text)) f.push(`${file}: writes a way-in contact into the public repo`);
  }

  // 6 · More volume, the same rules.
  if (!/TLC_NEW_BRANDS_PER_EVENT_WEEK = 10;/.test(volume)) f.push("the owner's number moved: about 10 new brands per club per week");
  if (!/addressSendable = \(r: AddressResult \| null \| undefined\): boolean => r === "valid";/.test(volume)) f.push("an address other than NeverBounce's valid can receive a first email");
  const sentCheckAt = dripBody.indexOf("await dripAddressCheck(env, deal.contact_email, m.step,");
  const draftCheckAt = dripBody.indexOf("await volume.dripAddressCheck(env, deal.contact_email, deal.drip_step,");
  if (sentCheckAt < 0 || draftCheckAt < 0 || !(sentCheckAt < fileAt && draftCheckAt < fileAt)) f.push("the drip does not check the address both before it sends an approved email and before it files a draft");
  if ((dripBody.match(/outreachStopped\(/g) ?? []).length < 2) f.push("the drip does not stop a club's outreach once its goal is reached (send and draft)");
  if (!/recordBounce\(env, d\.contact_email/.test(service)) f.push("a bounce does not mark the address for good");
  // 0284: an address SHE gave skips NeverBounce's "valid" bar, but never a bounce, and only for her own source.
  if (!/export async function ownerAddressCheck[\s\S]{0,200}if \(await addressBounced\(env, email\)\) return \{ ok: false, refused: "bounced" \};/.test(volume + "\n" + volumeService)) f.push("an address she gave can be written to after it bounced");
  if (!/dripAddressCheck\(env, deal\.contact_email, m\.step, now, deal\.contact_source_url\.startsWith\(OWNER_SUPPLIED_SOURCE\)\)/.test(service)) f.push("the owner-supplied exception is not tied to her own source");
  // 9 · The 2027 plan's own path (24 Dec 2026). It differs from the old one in ONE thing, no pitch page or playbook
  // approval; every other switch holds it, and what goes is the exact words to the exact address she approved.
  const oldOnly = /\n  if \(!newPlan\) \{\n([\s\S]*?)\n  \}\n/.exec(sendGate)?.[1] ?? "";
  if (!oldOnly || !oldOnly.split("\n").every((l) => /^\s*if \((pitch|playbook) === "(NOT_APPROVED|CHANGED)"\) reasons\.push\(/.test(l)) || (sendGate.match(/newPlan/g) ?? []).length !== 2) f.push("the plan's gate skips more than the old pitch page and playbook approvals");
  if (!/const restart = brandRestartHold\(settings, now\);\s*if \(restart\) reasons\.push\(restart\);/.test(sendGate)) f.push("brandSendGate does not hold until the restart date");
  if (!/if \(!\(BRAND_RESUME_SETTING in settings\)\) return "[^"]+";/.test(shared)) f.push("a missing restart date does not hold brand email");
  // The floor is in code (owner, 24 Dec 2026): no missing, past or edited row opens brand email before 5 Jan 2027.
  if (!/export const BRAND_SEND_FLOOR = "2027-01-05T14:00:00\.000Z";/.test(sendFloor) || !/const until = Math\.max\(at, floor\);\s*if \(now\.getTime\(\) >= until\) return null;/.test(shared)) f.push("brand email can leave before 8:00 AM Central on 5 Jan 2027");
  if (!/const planGate = brandSendGate\(settings, outside, hashes, now, true\);/.test(dripBody)) f.push("the plan's gate is not brandSendGate on the same settings, outside list and clock");
  if (!/if \(!\(plan \? planGate : gate\)\.open\) continue;/.test(dripBody)) f.push("an approved email of the plan is sent without asking its gate");
  if (!/if \(plan\) \{\s*if \(!planGate\.open\) \{ await holdOnGate\(planGate\.reasons\); continue; \}/.test(dripBody) || dripBody.indexOf("if (!planGate.open) {") > fileAt) f.push("an email of the plan can be filed past its closed gate");
  if (!/const addr = plan\s*\? await dripAddressCheck\(env, deal\.contact_email, m\.step, now, false\)/.test(dripBody) || !/const ownerGave = !plan && deal\.contact_source_url\.startsWith\(OWNER_SUPPLIED_SOURCE\);/.test(dripBody)) f.push("an email of the plan can go to an address NeverBounce did not pass");
  if (!/const refused = plan \? await planRefusal\(env, request, drip\.deal_id, drip\.step\) : await oldFollowUpRefusal\(env, request\.id\);\s*if \(refused\) return/.test(sendGuard)) f.push("the send door does not ask the plan's own rule");
  if (!/approved\.destination !== request\.destination \|\| approved\.payload_json !== request\.payload_json\) \{\s*return \{ code: "tlc_not_approved_text"/.test(sendGuard)) f.push("an email that is not exactly what was approved can go");
  if (!/const held = await brandSendingHold\(env, now\);\s*if \(held\) return \{ code: "tlc_sending_held", reason: held \};/.test(sendGuard) || !/if \(settings\[BRAND_SEND_SETTING\] !== "on"\) return /.test(sendGuard) || !/return brandRestartHold\(settings, now\) \?\? sixBrandHold\(env\);/.test(sendGuard)) f.push("the send door no longer holds on the brand switch, the restart date and the six-brand test");
  if (!/env\.WP_OS_WORKER_CODE && env\.WP_OS_SIX_BRANDS_PASSED === env\.WP_OS_WORKER_CODE \? null : WHY_SIX_BRANDS;/.test(sendGuard)) f.push("sponsor email can leave from code the six brands never passed");
  // 24 Dec 2026: a yes given while sending was off, or before the restart date, sends nothing.
  if (!/return yesTooOld\(approved\.decided_at, await brandYesFloor\(env, now\)\) \? \{ code: "tlc_yes_too_old", reason: WHY_YES_TOO_OLD \} : null;/.test(sendGuard) || !/return floor === null \|\| !Number\.isFinite\(at\) \|\| at < floor;/.test(sendGuard)) f.push("the send door lets a yes from before sending was on, or before the restart date, send");
  if (!/\} catch \{\s*return \{ code: "tlc_sending_held"/.test(sendGuard)) f.push("an answer the send door cannot read does not hold the email");
  if (!/await brandMailRefusal\(env, request\)/.test(executor)) f.push("the executor no longer asks the brand-mail door");
  if (!/if \(!hers\) return WHY_NOT_HERS;/.test(words) || !/c\.decided_by = \?2/.test(words)) f.push("an email of the plan can go on an approval that is not the owner's");
  if (!/return p\.subject === words\.subject && p\.text === words\.text \? null : WHY_CHANGED;/.test(words)) f.push("words that changed after her approval can still go");
  if (!/if \(deal\?\.contact_email !== request\.destination\) return WHY_ADDRESS_CHANGED;/.test(words)) f.push("her approval can cover an address it did not show");
  // Email 1's yes covers email 1 only: the door refuses a follow-up of the plan, and the drip holds it unfiled.
  if (!/if \(step !== 0\) return WHY_FOLLOW_UP_WAITS;/.test(words)) f.push("a follow-up of the plan can go on email 1's yes");
  if (!/if \(plan && deal\.drip_step > 0\) \{[^}]*?'HELD'[\s\S]{0,500}?WHY_FOLLOW_UP_WAITS\)\.run\(\);[\s\S]{0,80}?continue;/.test(dripBody)) f.push("a follow-up of the plan is drafted instead of held");

  // 8 · Hands off until money or booking (owner, 15 Dec 2026): off unless a partner turns it on; only a plain answer
  // with no price, file or time qualifies; the authorizer re-checks each send against the database.
  if (!/if \(r\.kind && r\.kind !== "ANSWER" && r\.kind !== "REPLY"\) return/.test(handsOff) || !/if \(r\.intent !== "QUESTION"\) return/.test(handsOff) || !/if \(r\.agreed_slot \|\| filled\(r\.offered_slots_json\)\) return/.test(handsOff) || !/if \(filled\(r\.attachments_json\)\) return/.test(handsOff) || !/mentionsMoneyOrCommitment\(r\.draft_body\)/.test(handsOff)) f.push("hands-off mode no longer keeps money, files, times, proposals and yeses waiting for her");
  // 16 Dec 2026: the free samples and times offered for a call may go too; a booked time, a priced or unready samples
  // record, a file on a call and money words in any of the three still wait. Each allowed kind keeps its money check.
  if (!/if \(r\.round === "PARTNERS"\) return[^\n]*\n\s*if \(r\.agreed_slot\) return[^\n]*\n\s*if \(r\.kind === "SAMPLES"\)/.test(handsOff)
    || !/if \(r\.intent !== "YES" \|\| !r\.samples_id\) return/.test(handsOff) || !/if \(r\.samples_free !== 1\) return/.test(handsOff)
    || !/if \(r\.intent !== "CALL" \|\| !filled\(r\.offered_slots_json\)\) return/.test(handsOff)
    || (handsOff.match(/if \(filled\(r\.attachments_json\)\) return/g) ?? []).length < 2
    || (handsOff.match(/mentionsMoneyOrCommitment\(r\.draft_body\) \|\| mentionsMoneyOrCommitment\(r\.draft_subject\)\) return/g) ?? []).length < 3) f.push("hands-off mode lets a booked time, priced or unready samples, a file on a call, or money words through");
  // A SAFETY LINE: the person turning the switch on reads that it never sends a first email (24 Dec 2026).
  if (!/data-testid="tlc-hands-off"[\s\S]{0,900}?First emails always wait for the owner&apos;s yes, with this on or off\./.test(page)) f.push("the hands-off switch does not say that first emails always wait for the owner");
  if (!/return \(await settingValue\(env, HANDS_OFF_SETTING\)\) === "on";/.test(handsOffService) || !/if \(!\(await handsOffOn\(env\)\)\) return \{ ok: false/.test(handsOffService) || !/if \(files\.length > 0 && !samplesPdfOnly\) return \{ ok: false/.test(handsOffService) || !/const samplesPdfOnly = reply\.kind === "SAMPLES" && files\.length === 1 && typeof reply\.samples_pdf_name === "string" && reply\.samples_pdf_name\.length > 0\s*&& files\[0\]!\.filename === reply\.samples_pdf_name && files\[0\]!\.contentType === "application\/pdf";/.test(handsOffService) || !/if \(reply\.kind === "SAMPLES" && !samplesPdfOnly\) return \{ ok: false/.test(handsOffService)) f.push("hands-off coverage no longer requires the partners' switch and no file on the request (but the free samples' own PDF)");
  if (!/if \(card\.decided_by === TLC_HANDS_OFF_POLICY\) \{[\s\S]{0,500}?handsOffCovers\(env, card\.object_id\)/.test(authorize)) f.push("the authorizer takes a hands-off decision without re-checking that the policy covers that email");
  if (!/queueDeal\(env, \{ eventId: ev\.id/.test(volumeService)) f.push("Wynn's list does not go into the drip through queueDeal");
  if (!/export async function addressCleared\([\s\S]{0,700}?neverBounceCheck\(/.test(volumeService)) f.push("the address check does not ask NeverBounce");
  // A worked-out address (owner, 15 Dec 2026): NeverBounce's "catchall" passes email 1 only for the ONE address chosen
  // on a catch-all domain and kept in tlc_address_guess; any other catchall address is refused as before.
  if (!/result === "catchall" && \(await env\.WP_OS_DB\.prepare\("SELECT 1 FROM tlc_address_guess WHERE email = \?1 AND kind = 'CATCHALL'"\)/.test(volumeService)) f.push("a catchall address other than the one chosen guess can receive a first email");
  return f;
}

function load() {
  const src = Object.fromEntries(Object.entries(FILES).map(([k, rel]) => [k, read(rel)]));
  const dir = path.join(ROOT, "migrations");
  src.migrations = readdirSync(dir).filter((x) => x.endsWith(".sql")).map((x) => [x, stripCommentsFor(x, readFileSync(path.join(dir, x), "utf8"))]);
  return src;
}

function selfTest() {
  const good = load();
  const base = check(good);
  if (base.length) {
    console.error(`self-test needs a clean tree first:\n  ${base.join("\n  ")}`);
    process.exit(1);
  }
  const plants = [
    ["switch seeded on", { migration: good.migration.replace("VALUES ('brand_send', 'off'", "VALUES ('brand_send', 'on'") }],
    ["gate reads truthy", { shared: good.shared.replace('settings[BRAND_SEND_SETTING] !== "on") reasons.push', "!settings[BRAND_SEND_SETTING]) reasons.push") }],
    ["outside list dropped", { shared: good.shared.replace("if (!outside.allowed) reasons.push(", "if (false) reasons.push(") }],
    ["gate reads env", { shared: good.shared.replace("if (!outside.allowed) reasons.push(", 'if (env.WP_OS_AI_EMAIL_EXTERNAL !== "enabled") reasons.push(') }],
    ["service skips the one function", { service: good.service.replace("outsideEmailAllowed(env, { job: TLC_BRAND_SALES_JOB })", "({ allowed: true, code: \"ALLOWED\", reason: \"\" })") }],
    ["wrangler sets the retired var", { wrangler: `${good.wrangler}\nWP_OS_AI_EMAIL_EXTERNAL = "enabled"\n` }],
    ["filed before the gate", { service: good.service.replace("if (!gate.open) {", "if (false) {") }],
    ["a second filing path", { service: `${good.service}\nconst y = "INSERT INTO external_effect_request (id) VALUES (1)";\n` }],
    ["direct transport", { service: `${good.service}\nawait sendViaResend(env, {});\n` }],
    ["payment client", { service: `${good.service}\nconst stripe = 1;\n` }],
    ["a spend effect", { service: `${good.service}\nconst x = "effect_type = 'payment.send'";\n` }],
    ["booking rule dropped", { service: good.service.replace("partners, who book and pay. You never book, reserve or pay for anything", "partners.") }],
    ["sponsor row in a migration", { migrations: [...good.migrations, ["9999_x.sql", "INSERT INTO tlc_deal (id) VALUES ('x');"]] }],
    ["drip moved", { shared: good.shared.replace("TLC_DRIP_DAYS = [0, 3, 7, 14] as const", "TLC_DRIP_DAYS = [0, 3, 7, 14, 21] as const") }],
    ["no end after day 14", { shared: good.shared.replace("due > dripEndsAt(firstSentAt) ? null", "false ? null") }],
    ["late follow-up drafted", { service: good.service.replace("if (seatGone || dripWindowClosed(deal.drip_step, deal.first_sent_at", "if (false && dripWindowClosed(deal.drip_step, deal.first_sent_at") }],
    ["follow-up to a brand whose seat is gone", { service: good.service.replace("if (seatGone || dripWindowClosed(", "if (dripWindowClosed(") }],
    ["late follow-up sent", { service: good.service.replace("if (dripWindowClosed(m.step, deal.first_sent_at", "if (false && dripWindowClosed(m.step, deal.first_sent_at") }],
    ["hands-off decides a drip email", { handsOffService: good.handsOffService.replace("if (drip) return", "if (drip && false) return") }],
    ["the drip approves its own first email", { service: `${good.service}\nawait approveByHandsOff(env, cardId, firmScope);\n` }],
    ["authorizer allows silent drip policy", { authorize: good.authorize.replace('return { ok: false, reason: "receipt_policy_not_applicable" };', 'return { ok: true, reason: "receipt_valid_policy_drip_step_2", card };') }],
    ["executor lets a follow-up past the owner check", { executor: good.executor.replace("if (!herApproval && !handsOff) throw", "if (!herApproval && !handsOff && !followUp) throw") }],
    ["complaint ignored", { service: good.service.replace("pauseForSpamComplaint(env,", "noteComplaint(env,") }],
    ["complaint leaves switch on", { spamPause: good.spamPause.replace('putSetting(env, BRAND_SEND_SETTING, "off"', 'putSetting(env, "brand_send_note", "off"') }],
    ["a price typed into the repo", { shared: good.shared.replace('TITLE: { label: "Title sponsor", priceUsd: null', 'TITLE: { label: "Title sponsor", priceUsd: 1_234') }],
    ["a fourth sponsor an evening", { sponsorPlan: good.sponsorPlan.replace("TLC_MAX_SPONSORS_PER_EVENING = 3;", "TLC_MAX_SPONSORS_PER_EVENING = 4;") }],
    ["a third evening sold early", { sponsorPlan: good.sponsorPlan.replace("sold.size >= TLC_EVENINGS_BEFORE_FIRST)", "false)") }],
    ["signed by reply without the rules", { service: good.service.replace("signingRefusalFor(env, deal.id, undefined, by)", "Promise.resolve(null)") }],
    ["signed by a partner without the rules", { service: good.service.replace("signingRefusalFor(ctx.env, deal.id, undefined, ctx.identity?.email)", "Promise.resolve(null)") }],
    ["non-AI gate loosened", { shared: good.shared.replace("TLC_FUNDED_EVENTS_BEFORE_NON_AI = 6;", "TLC_FUNDED_EVENTS_BEFORE_NON_AI = 2;") }],
    ["veto window shortened", { shared: good.shared.replace("TLC_VETO_DAYS = 3;", "TLC_VETO_DAYS = 1;") }],
    ["approval not tied to content", { shared: good.shared.replace('if (stored === current) return "APPROVED";', 'return "APPROVED";') }],
    ["approval not tied to the approved words", { shared: good.shared.replace('words === currentWords || withOwnerOrderedWording(words) === currentWords ? "APPROVED" : "CHANGED"', '"APPROVED"') }],
    ["pitch approval dropped", { shared: good.shared.replace("approvalState(settings, PITCH_APPROVAL_HASH_SETTING, hashes.pitch, hashes.pitchWords)", '"APPROVED"') }],
    ["TLC mail to both partners", { shared: good.shared.replace("TLC_RECIPIENTS: readonly string[] = [TLC_OWNER.email]", "TLC_RECIPIENTS: readonly string[] = PARTNER_EMAILS") }],
    ["Scooter addressed", { service: `${good.service}\nconst to = "scooter@westpeek.ventures";\n` }],
    ["must-pitch after the picks", { service: good.service.replace("handleMustPitch(", "handleMustPitchLater(").replace("for (const b of brands) {", "for (const b of brands) {\n    const late = await handleMustPitch(env);") }],
    ["must-pitch handling removed", { service: good.service.replace("handleMustPitch(", "skipMustPitch(") }],
    ["picks skip the contact check", { service: good.service.replace("await contactReadOffPage(str(b.contact_name), email, source, check, pageText)", "null") }],
    ["must-pitch skips the contact check", { mustPitch: good.mustPitch.replace("await contactReadOffPage(f.contact_name, email, source, check, pageText)", "null") }],
    ["contact check lets a shared inbox through", { mustPitch: good.mustPitch.replace("if (email && isRoleInbox(email)) return", "if (false) return") }],
    ["any catchall address passes email 1", { volumeService: good.volumeService.replace(`result === "catchall" && (await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_address_guess WHERE email = ?1 AND kind = 'CATCHALL'")`, `result === "catchall" && (await env.WP_OS_DB.prepare("SELECT 1")`) }],
    ["contact check stops reading the person off the page", { mustPitch: good.mustPitch.replace('return personOnPage((await pageText(source)) ?? "", name) ? null', "return true ? null") }],
    ["no-address brand dropped", { mustPitch: good.mustPitch.replace("INSERT INTO tlc_way_in", "SELECT 1 FROM tlc_way_in") }],
    ["second deal insert", { service: `${good.service}\nconst q = "INSERT INTO tlc_deal (id) VALUES (1)";\n` }],
    ["way-in contact in a migration", { migrations: [...good.migrations, ["9999_y.sql", "INSERT INTO tlc_way_in (brand_key) VALUES ('x');"]] }],
    ["ten a week raised", { volume: good.volume.replace("TLC_NEW_BRANDS_PER_EVENT_WEEK = 10;", "TLC_NEW_BRANDS_PER_EVENT_WEEK = 50;") }],
    ["catch-all let through", { volume: good.volume.replace('r === "valid";', 'r === "valid" || r === "catchall";') }],
    ["draft without the address check", { service: good.service.replace("const addr = await volume.dripAddressCheck(", "const addr = await volume.skipCheck(") }],
    ["goal stop dropped", { service: good.service.replace("if (await volume.outreachStopped(env, ev)) {", "if (false) {") }],
    ["owner address after a bounce", { volumeService: good.volumeService.replace('if (await addressBounced(env, email)) return { ok: false, refused: "bounced" };', "") }],
    ["owner exception for any source", { service: good.service.replace("deal.contact_source_url.startsWith(OWNER_SUPPLIED_SOURCE))", "true)") }],
    ["bounce forgotten", { service: good.service.replace("recordBounce(env, d.contact_email", "noop(env, d.contact_email") }],
    ["list bypasses queueDeal", { volumeService: good.volumeService.replace("queueDeal(env, { eventId: ev.id", "insertDeal(env, { eventId: ev.id") }],
    ["second deal insert in tlcVolume", { volumeService: `${good.volumeService}\nconst q = "INSERT INTO tlc_deal (id) VALUES (1)";\n` }],
    ["no NeverBounce", { volumeService: good.volumeService.replace("neverBounceCheck(", "pretendCheck(") }],
    ["hands-off sends proposals", { handsOff: good.handsOff.replace('if (r.kind && r.kind !== "ANSWER" && r.kind !== "REPLY") return', "if (false) return") }],
    ["hands-off sends a yes", { handsOff: good.handsOff.replace('if (r.intent !== "QUESTION") return', "if (false) return") }],
    ["hands-off books", { handsOff: good.handsOff.replace("if (r.agreed_slot || filled(r.offered_slots_json)) return", "if (false) return") }],
    ["hands-off sends prices", { handsOff: good.handsOff.replaceAll("mentionsMoneyOrCommitment(r.draft_body)", "false") }],
    ["hands-off sends prices on a call", { handsOff: good.handsOff.replace('if (filled(r.attachments_json)) return "an answer with a file waits for you";\n    if (mentionsMoneyOrCommitment(r.draft_body) || mentionsMoneyOrCommitment(r.draft_subject)) return', 'if (filled(r.attachments_json)) return "an answer with a file waits for you";\n    if (false) return') }],
    ["hands-off books from a samples or call answer", { handsOff: good.handsOff.replace('  if (r.agreed_slot) return "anything that books a time waits for you";\n', "") }],
    ["hands-off sends priced samples", { handsOff: good.handsOff.replace("if (r.samples_free !== 1) return", "if (false) return") }],
    ["hands-off sends samples nobody asked for", { handsOff: good.handsOff.replace('if (r.intent !== "YES" || !r.samples_id) return', "if (false) return") }],
    ["hands-off calls without times offered", { handsOff: good.handsOff.replace('if (r.intent !== "CALL" || !filled(r.offered_slots_json)) return', "if (false) return") }],
    ["template approval without hands-off", { shared: good.shared.replace('if (exact !== "CHANGED" || settings[HANDS_OFF_SETTING] !== "on" || !hashes.pitchTemplate) return exact;', 'if (exact === "APPROVED" || !hashes.pitchTemplate) return exact;') }],
    ["template approval without her own", { shared: good.shared.replace('if (exact !== "CHANGED" || settings[HANDS_OFF_SETTING] !== "on" || !hashes.pitchTemplate) return exact;', 'if (exact === "APPROVED" || settings[HANDS_OFF_SETTING] !== "on" || !hashes.pitchTemplate) return exact;') }],
    ["template approval over a priced month", { shared: good.shared.replace("if (!Array.isArray(hashes.clubWordsWithPrice) || hashes.clubWordsWithPrice.length > 0) return exact;", "") }],
    ["gate ignores the template rule", { shared: good.shared.replace("const pitch = pitchApprovalState(settings, hashes);", "const pitch = pitchApprovalStateLoose(settings, hashes);") }],
    ["the switch text drops the first-email line", { page: good.page.replace("First emails always wait for the owner", "Email 1 goes by itself for the owner") }],
    ["hands-off on by default", { handsOffService: good.handsOffService.replace('return (await settingValue(env, HANDS_OFF_SETTING)) === "on";', "return true;") }],
    ["hands-off sends files", { handsOffService: good.handsOffService.replace("if (files.length > 0 && !samplesPdfOnly) return { ok: false", "if (files.length > 99 && !samplesPdfOnly) return { ok: false") }],
    ["hands-off sends any file on a samples answer", { handsOffService: good.handsOffService.replace("files[0]!.filename === reply.samples_pdf_name", "true") }],
    ["hands-off sends a samples answer without its PDF", { handsOffService: good.handsOffService.replace('if (reply.kind === "SAMPLES" && !samplesPdfOnly) return { ok: false', 'if (false) return { ok: false') }],
    ["authorizer trusts hands-off blindly", { authorize: good.authorize.replace("handsOffCovers(env, card.object_id)", "({ ok: true, reason: \"x\" })") }],
    ["plan path skips brand_send", { shared: good.shared.replace('if (settings[BRAND_SEND_SETTING] !== "on") reasons.push(', 'if (!newPlan && settings[BRAND_SEND_SETTING] !== "on") reasons.push(') }],
    ["plan path skips the restart date", { shared: good.shared.replace("if (restart) reasons.push(restart);", "if (restart && !newPlan) reasons.push(restart);") }],
    ["plan path skips the spam pause", { shared: good.shared.replace("settings[SPAM_PAUSE_SETTING] ?", "settings[SPAM_PAUSE_SETTING] && !newPlan ?") }],
    ["plan path skips the outside list", { shared: good.shared.replace("if (!outside.allowed) reasons.push(", "if (!outside.allowed && !newPlan) reasons.push(") }],
    ["a missing restart date lets brand email go", { shared: good.shared.replace(/return "no restart date[^"]*";/, "return null;") }],
    ["restart date folded into the old-plan block", { shared: good.shared.replace("\n  }\n  if (settings[BRAND_SEND_SETTING]", "\n    if (brandRestartHold(settings, now)) reasons.push(\"late\");\n  }\n  if (settings[BRAND_SEND_SETTING]") }],
    ["plan gate not asked at the send", { service: good.service.replace("if (!(plan ? planGate : gate).open) continue;", "") }],
    ["plan drafted past its gate", { service: good.service.replace("if (!planGate.open) { await holdOnGate(planGate.reasons); continue; }", "") }],
    ["plan send skips NeverBounce", { service: good.service.replace("await dripAddressCheck(env, deal.contact_email, m.step, now, false)", "await dripAddressCheck(env, deal.contact_email, m.step, now, true)") }],
    ["plan draft skips NeverBounce", { service: good.service.replace("const ownerGave = !plan && ", "const ownerGave = ") }],
    ["plan's own rule not asked at the door", { sendGuard: good.sendGuard.replace("await planRefusal(env, request, drip.deal_id, drip.step)", "null") }],
    ["not-the-approved-text let through", { sendGuard: good.sendGuard.replace("|| approved.payload_json !== request.payload_json", "") }],
    ["send door ignores the switch and date", { sendGuard: good.sendGuard.replace("const held = await brandSendingHold(env, now);", "const held = null;") }],
    ["the floor moved earlier", { sendFloor: good.sendFloor.replace("2027-01-05", "2026-01-05") }],
    ["the floor ignored", { shared: good.shared.replace("Math.max(at, floor)", "at") }],
    ["restart date ignored at the door", { sendGuard: good.sendGuard.replace("return brandRestartHold(settings, now) ?? sixBrandHold(env);", "return sixBrandHold(env);") }],
    ["six-brand test not asked at the door", { sendGuard: good.sendGuard.replace(" ?? sixBrandHold(env)", "") }],
    ["another code's six-brand stamp accepted", { sendGuard: good.sendGuard.replace("=== env.WP_OS_WORKER_CODE ? null", "? null") }],
    ["an old yes sends", { sendGuard: good.sendGuard.replace("return yesTooOld(approved.decided_at, await brandYesFloor(env, now))", "return false") }],
    ["a yes counts when no floor can be read", { sendGuard: good.sendGuard.replace("floor === null || ", "") }],
    ["unreadable answer sends", { sendGuard: good.sendGuard.replace('return { code: "tlc_sending_held", reason: "what this', 'return null; return { code: "x", reason: "what this') }],
    ["executor skips the brand door", { executor: good.executor.replace("await brandMailRefusal(env, request)", "null") }],
    ["someone else's approval counts", { words: good.words.replace("if (!hers) return WHY_NOT_HERS;", "") }],
    ["changed words still go", { words: good.words.replace("return p.subject === words.subject && p.text === words.text ? null : WHY_CHANGED;", "return null;") }],
    ["a follow-up goes on email 1's yes", { words: good.words.replace("if (step !== 0) return WHY_FOLLOW_UP_WAITS;", "") }],
    ["a follow-up is drafted, not held", { service: good.service.replace("if (plan && deal.drip_step > 0) {", "if (false) {") }],
    ["old address still written to", { words: good.words.replace("if (deal?.contact_email !== request.destination) return WHY_ADDRESS_CHANGED;", "") }],
    ["file missing", { service: null }],
  ];
  let caught = 0;
  for (const [name, patch] of plants) {
    const out = check({ ...good, ...patch });
    if (out.length === 0) {
      console.error(`self-test FAILED: planted "${name}" was not caught`);
      process.exit(1);
    }
    caught += 1;
  }
  console.log(`learning-club self-test passed: ${caught}/${plants.length} planted violations caught`);
}

if (process.argv.includes("--self-test")) {
  selfTest();
} else {
  const failures = check(load());
  if (failures.length) {
    console.error(`The Learning Club's rules are not wired:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log("Learning Club rules hold: brand send off by default and gated, no spend path, no sponsor data in the repo, the owner's numbers pinned, must-pitch brands first and never dropped, ten a week per club with NeverBounce before every first email.");
}
