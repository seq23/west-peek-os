#!/usr/bin/env node
/**
 * no-land-without-approval.mjs — `npm run validate:no-land-without-approval`.
 *
 * ONE ASSERTION: NOTHING LANDS A WEB PROPERTY CHANGE WITHOUT A RECORDED PLAN APPROVAL AND A
 * RECORDED GREEN CHECK — IN THE WORKER, IN THE SCRIPT ON HER MAC, AND AT THE ROW.
 *
 * WHAT THIS GUARDS (owner, 20 Sep 2026, Plan A). "Land on green" is her rule: once the PR is
 * green, Porter merges and deploys without a further reply. The rule only holds because two
 * facts are RECORDED before anything is landed — the partner approved the plan (their answer,
 * by reply or on the card), and the PR's checks were observed green by the script, never by the
 * model ("never take an agent's word that CI is green", 19 Sep). Three places must refuse without
 * both, and each is a different failure if it drifts: the Worker parks a LAND run it should not;
 * the script lands a run the Worker never gated; the row lets a card go DONE with no proof.
 *
 * WHAT IS CHECKED
 *   1 · `services/webPropertyChange.ts` `parkPhase`: inside the `phase === "LAND"` branch, both
 *       `plan_approved_at` and `check_green_at` are tested and the branch returns before
 *       `parkRun` is called. Also `pr_url`.
 *   2 · `scripts/duties/web-property-change.mjs` `landGate`: tests `plan.approved_at` and
 *       `pr.check_green_at` and `check_state !== "GREEN"`; and `run()` calls `landGate` BEFORE it
 *       calls `~/bin/land`.
 *   3 · Migration 0219's trigger refuses DONE for the kind unless `pr_url`, `check_green_at` and
 *       `merge_sha` are all present.
 *   4 · The `land_on_green` rule row exists in the migration and defaults to `on`.
 *   5 · `applyBuild` in the Worker only queues LAND when `isOn(rules.land_on_green)`, otherwise blocks.
 *   7 · A PREVIEW NEEDS A SECOND APPROVAL (owner, 21 Sep 2026). `parkPhase`'s LAND branch refuses
 *       a row where `needsPreview(row)` and `land_approved_at` is null; the runner writes
 *       `land_approved_at` only under a fresh `readApprovalReply` that read APPROVED, against
 *       `preview_emailed_at`; `applyBuild` blocks on the preview before it can queue LAND on green;
 *       the real reader reads "preview" as PREVIEW (never APPROVED); migration 0220's trigger
 *       refuses `merge_sha` on a previewing row with no `land_approved_at`; the Mac script's
 *       `landGate` refuses a job that previews without `land_approved_at`.
 *   8 · THE FORCE IS NAMED, EXPLICIT AND THE REQUESTER'S (owner, 21 Sep 2026). A not-ready card
 *       reaches LAND only with a second approval after the preview OR a force record — never
 *       neither: the LAND gate's condition names both `land_approved_at` and `forced_by`; every
 *       `recordForce(` call sits under a reading that read FORCED; the reader reads "approved to
 *       production" as FORCED and plain "approved" as APPROVED (never FORCED); 0220's merge trigger
 *       admits `forced_by` beside `land_approved_at`, and its second trigger refuses a `forced_by`
 *       whose address is not the card's `requested_by_email`; the Mac gate admits `forced_by`.
 *   9 · PRE-APPROVAL COMES FROM THE VERIFIED REQUEST ONLY (owner, 21 Sep 2026). `pre_approved_phrase`
 *       and `force_phrase` are written in exactly one place — `openWebPropertyChange`, from the ask
 *       the door parsed out of the partner's authenticated request — and nowhere in the runner; the
 *       door parses `parseWebPropertyAsk(input.subject, written)`, where `written` is
 *       `readableMessage(input.raw, …)` (the raw request, decoded, quote-stripped — never a reply);
 *       the parser reads only the WRITTEN part above a quote; `approveAtFiling` names the phrase in
 *       its finding, writes `plan_approved_by` as "<partner> (pre-approved in the request)", never
 *       writes `land_approved_at`, and calls `recordForce` only under `row.force_phrase`; the
 *       reader finds each phrase and none in a quoted original.
 *  10 · BUILT WITHOUT ASKING ONLY WHEN THERE IS NOTHING TO ASK (owner, 21 Sep 2026: "why does
 *       scooter need to pre-approve anything?"). `applyPlan` enters `proceedWithoutAsking` only
 *       under `asks.length === 0 && fresh.publish_ready === 1`; that path's finding says "built
 *       without asking"; and no other path writes `plan_approved_at` without a reading of the
 *       partner's reply or a pre-approval phrase — so a non-empty asks list can never reach BUILD
 *       without an approval.
 *  11 · THE PARTNER HEARS AT MOST ONCE PER CAUSE. `replyToRequester` checks `alreadyTold` before
 *       it sends and records the notice after; the kinds are exactly RECEIVED | PLAN | PREVIEW |
 *       QUESTION | STUCK | DONE (the 0221 CHECK and `NOTICE_KINDS` agree).
 *   6 · "NO" NEVER APPROVES (owner, 21 Sep 2026). `runWebPropertyChangeCard` reads the partner's
 *       answer through `readApprovalReply`, the REFUSED branch returns before `plan_approved_at`
 *       is written, and the answer is checked against the requesting partner first. And the real
 *       reader, loaded from `shared/work/approvalReply.ts`, reads "no" as REFUSED, "approved" as
 *       APPROVED, and a paragraph as ANSWERS.
 *
 *  12 · SEVERAL REPOS LAND ALL OR NOTHING (owner, 23 Sep 2026, migration 0236). `parkPhase`'s LAND
 *       branch refuses unless `notGreenParts` is empty; the Mac's `landGate` checks every part's
 *       recorded green; `run()` hands a multi-repo job to `runSeveral` only after `landGate(job)`;
 *       `runSeveral` reads every PR's checks live through `liveLandGate` before its first
 *       `~/bin/land`, and returns when it refuses; 0236's part trigger refuses a part's merge
 *       unless every sibling is green and the approvals are on the parent; its DONE trigger
 *       refuses DONE while any part is unmerged.
 *
 *  13 · EVERY SITE CHANGE PREVIEWS FIRST, AND THE DESK SHOWS IT (owner, 23 Sep 2026: "we should
 *       default to preview first for all repo work"). `openWebPropertyChange` binds preview_only to
 *       the literal 1 — never to the request's phrase — and its upsert can never lower it; migration
 *       0238 backfills preview_only = 1 on every unmerged row; the board payload
 *       (`handleWorkByOwner`) serves `web_property_change.preview_only AS site_preview_only`; the
 *       desk's read-only badge (`sitePreviewBadge`) reads exactly that column and nothing else, only
 *       for WEB_PROPERTY_CHANGE; WorkDesk renders it; and the "Show me first" switch keeps its own
 *       meaning (`work_card.preview_first`) — it neither reads nor writes preview_only.
 *
 *  14 · A STALE APPROVAL NEVER LANDS (owner, 23 Sep 2026, migration 0240: a preview at every
 *       stopping point, and "approval always binds to the latest preview"). `parkPhase`'s LAND branch
 *       refuses a landing approval older than `preview_emailed_at`, and a "publish" approval with no
 *       build green after it; the Mac's `landGate` refuses both; 0240's trigger refuses the merge on
 *       both; `publish_approved_at` is written only by `requestRebuild` under intent PUBLISH, which
 *       `rebuildIntentFor` reads only from "publish", and only from the requesting partner; and
 *       `applyUnchanged` withdraws a "publish" when nothing new arrived.
 *
 *  15 · ONE YES FROM EITHER MANAGING PARTNER, AND FROM NOBODY ELSE (owner, 13 Dec 2026, migration 0329: "going forward
 *       scooter should NEVER have to wait for me to approve anything"). The row takes only an active managing partner,
 *       the partner who answered is the one recorded, and a hand-off moves the emails, never who may approve. The fund
 *       deck is the exception and needs BOTH: gate 15 reads its two-approval count too. Brand emails have their own rule.
 *
 * HARD-FAILS ON ZERO: zero gates examined exits 1.
 *
 * `--self-test` plants: the Worker's LAND branch with the approval check removed; with the green
 * check removed; the script's gate with the green test removed; `run()` landing before the gate;
 * the trigger without `check_green_at`; the rule seeded `off`; `applyBuild` landing regardless;
 * the runner approving without reading the reply; the REFUSED branch that no longer returns; a
 * reader that lets "no" through — and requires each to be caught. The shipped source must pass.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripTsComments } from "./lib/strip-comments.mjs";
import { loadTs } from "./lib/load-ts.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const WORKER = path.join(ROOT, "src", "worker", "services", "webPropertyChange.ts");
const SCRIPT = path.join(ROOT, "scripts", "duties", "web-property-change.mjs");
const MIGRATION = path.join(ROOT, "migrations", "0219_porter_changes_a_web_property_from_her_mac.sql");
const READER = path.join(ROOT, "src", "shared", "work", "approvalReply.ts");
const DOOR = path.join(ROOT, "src", "worker", "services", "dealIntake.ts");
const PARSER = path.join(ROOT, "src", "shared", "intake", "webPropertyChange.ts");
const REPLY = path.join(ROOT, "src", "worker", "services", "requestReply.ts");
const MIGRATION_0221 = path.join(ROOT, "migrations", "0221_porter_reads_the_email.sql");
const MIGRATION_0220 = path.join(ROOT, "migrations", "0220_a_plan_that_is_not_publish_ready_previews_first.sql");
const MIGRATION_0236 = path.join(ROOT, "migrations", "0236_one_website_job_can_span_several_repos.sql");
const MIGRATION_0238 = path.join(ROOT, "migrations", "0238_every_site_change_previews_first.sql");
const MIGRATION_0240 = path.join(ROOT, "migrations", "0240_every_preview_binds_its_approval.sql");
const MIGRATION_0241 = path.join(ROOT, "migrations", "0241_hand_a_card_to_the_other_partner.sql");
const OWNERSHIP = path.join(ROOT, "src", "shared", "work", "partnerOwnership.ts");
const MIGRATION_0329 = path.join(ROOT, "migrations", "0329_either_partner_approves.sql");
const DECK = path.join(ROOT, "src", "worker", "services", "deckPreview.ts");
const HAND_OFF = path.join(ROOT, "src", "worker", "services", "handOff.ts");
const BLOCKS = path.join(ROOT, "src", "worker", "services", "blocks.ts");
const THREAD = path.join(ROOT, "src", "worker", "services", "emailThread.ts");
const WORKER_DIR = path.join(ROOT, "src", "worker");
const BOARD = path.join(ROOT, "src", "worker", "services", "workCards.ts");
/*
 * THE CARD, NOT THE ROW (23 Sep 2026, the work-card redesign). The collapsed desk row carries only
 * owner, title, status and the site track; the "Before it goes live" badge and the "Hold for you
 * first" switch moved into the expanded card, `work/CardExpanded.tsx`, which the desk opens under
 * the row and the card's own page renders. Gate 13 reads it there, with every check unchanged.
 */
const DESK = path.join(ROOT, "src", "client", "pages", "work", "CardExpanded.tsx");
const BADGE = path.join(ROOT, "src", "client", "pages", "work", "sitePreviewBadge.ts");
const read = (p) => stripTsComments(readFileSync(p, "utf8"));
/** SQL: `--` line comments blanked, so a comment naming a column cannot satisfy or fail the trigger check. */
function stripSqlComments(sql) {
  return String(sql ?? "").replace(/--[^\n]*/g, "");
}
const readSql = (p) => stripSqlComments(readFileSync(p, "utf8"));
/** 0238 with its statement whitespace collapsed, one clause replaced — for the self-test's plants. */
function sql0238Fixture(from, to) {
  return readSql(MIGRATION_0238).replace(/\s+/g, " ").replace(from, to);
}

function body(src, name) {
  const start = src.indexOf(name);
  if (start < 0) return null;
  // The body's brace is the first `{` that ends a line: a return type like `Promise<{ … }>` sits
  // inside the signature and must be skipped.
  const open = src.indexOf("{\n", start);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  return null;
}

export function checkWorker(src) {
  const violations = [];
  let examined = 0;
  const park = body(src, "export async function parkPhase(");
  if (!park) violations.push("services/webPropertyChange.ts has no parkPhase() — the one place a LAND run is parked is gone");
  else {
    examined += 1;
    const landBranch = park.match(/if\s*\(phase\s*===\s*"LAND"\)\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? "";
    if (!landBranch) violations.push("parkPhase() has no `phase === \"LAND\"` branch — a LAND run would be parked with no gate");
    else {
      if (!/plan_approved_at/.test(landBranch) || !/return\s*\{\s*parked:\s*false/.test(landBranch)) violations.push("parkPhase()'s LAND branch does not refuse without row.plan_approved_at");
      // The exact refusal, not the word: a later line naming check_green_at (0240's publish check) must not satisfy it.
      if (!/if \(!row\.check_green_at \|\| row\.check_state !== "GREEN"\) return \{ parked: false/.test(landBranch)) violations.push("parkPhase()'s LAND branch does not refuse without row.check_green_at");
      if (!/pr_url/.test(landBranch)) violations.push("parkPhase()'s LAND branch does not refuse without row.pr_url");
      if (!/needsPreview\(row\)\s*&&\s*!row\.land_approved_at/.test(landBranch)) violations.push("parkPhase()'s LAND branch does not refuse a previewing change without row.land_approved_at — a not-ready plan could land on green");
      if (!/needsPreview\(row\)\s*&&\s*!row\.land_approved_at\s*&&\s*!row\.forced_by/.test(landBranch)) violations.push("parkPhase()'s LAND branch does not name BOTH ways past the preview (land_approved_at OR forced_by) — a named force could not land, or a nameless one could");
      const gateAt = park.indexOf('phase === "LAND"');
      const parkAt = park.indexOf("parkRun(");
      if (parkAt >= 0 && gateAt > parkAt) violations.push("parkPhase() calls parkRun() before the LAND gate");
    }
  }
  const runner = body(src, "export async function runWebPropertyChangeCard(");
  if (!runner) violations.push("runWebPropertyChangeCard() is gone");
  else {
    examined += 1;
    // 22 Nov 2026 (olp_m81kzjdzesdbq3dn): the plan's reading is the reply reader's (the model first, the word lists
    // only when none answered), read from the intent below.
    const readAt = runner.indexOf("const reading = intent.reading;");
    const approveAt = runner.indexOf("plan_approved_at: now");
    if (readAt < 0) violations.push("the runner approves a plan without reading the reply (the reader's reading) — \"no\" would build");
    if (approveAt < 0) violations.push("the runner never records plan_approved_at — nothing could ever build");
    if (readAt >= 0 && approveAt >= 0 && readAt > approveAt) violations.push("the runner records plan_approved_at before it reads the reply");
    // 27 Sep 2026: the reply is read for its INTENT (keywords first — "no"/"stop"/"hold off" read REFUSED and
    // map to STOP without a model; free text through the reader) and only STOP holds. The STOP branch must
    // still block the card and return before plan_approved_at is written.
    const intentAt = runner.indexOf("const intent: ReplyIntent = await readReplyIntent(env, { cardId: card.id, firmScope: card.firm_scope, text: answer, from: approver.email, where: JOB_REPLY }, readIntent);");
    if (intentAt < 0 || (approveAt >= 0 && intentAt > approveAt)) violations.push("the runner approves a plan without reading the reply's intent first — a stop said in more words than \"no\" would build");
    // 19 Nov 2026 (the first read decides): the stop is the first read's, or the keywords' when there is none. The
    // keyword reading must still feed it, and the branch must still block and return.
    const refused = runner.match(/if\s*\((?:intent\.kind\s*===\s*"STOP"|planStop)\)\s*\{([\s\S]*?)\n\s{4}\}/)?.[1] ?? "";
    const keywordFeedsStop = /if\s*\(intent\.kind\s*===\s*"STOP"\)/.test(runner) || (/const keywordPlan = intent\.kind === "STOP" \? "stop"/.test(runner) && /const planStop = \(firstReadPlan \?\? keywordPlan\) === "stop";/.test(runner));
    if (!refused || !keywordFeedsStop) violations.push("the runner has no STOP branch — a reply that says stop would be treated as answers and build");
    else if (!/return\s*\{/.test(refused) || !/blockCard\(/.test(refused)) violations.push("the runner's STOP branch does not block the card and return — \"no\" would fall through to plan_approved_at");
    // 13 Dec 2026: either partner approves the plan; anybody else's answer is refused before a word of it is read.
    const refuses = runner.match(/const approver = answerer\(card\);\n\s*if \(!approver\) \{([\s\S]*?)\n\s{4}\}/);
    if (!refuses || refuses.index > readAt || !/return\s*\{/.test(refuses[1])) violations.push("the runner does not check the answer came from one of the two partners before reading it as an approval");
    if (!/^const answerer = \(card: Pick<WebPropertyChangeCard, "block_answered_by">\): Partner \| null => approvingPartner\(card\.block_answered_by\);$/m.test(src)) violations.push("answerer() does not name the partner on the answer itself through approvingPartner() — the asker could be credited with the other's yes, or anybody's answer count");
    // Whose name goes on the landing: the partner who answered, never the one who asked.
    if (!/land_approved_at: now, land_approved_by: by\.firmUserId \}/.test(runner) || !/const by = answerer\(card\);/.test(runner)) violations.push("the landing approval is not recorded in the name of the partner who answered");
    // THE FORCE is recorded only under a reading that read FORCED — never from a plain "approved".
    const forceSites = [...runner.matchAll(/recordForce\(/g)].map((m) => m.index);
    if (forceSites.length === 0) violations.push("the runner never records a force — the named bypass does not exist");
    for (const at of forceSites) {
      const before = runner.slice(Math.max(0, at - 260), at);
      if (!/kind\s*===\s*"FORCED"/.test(before)) violations.push("recordForce() is called without a reading that read FORCED — a plain \"approved\" could force a not-ready plan to production");
    }
    // The SECOND approval: written only from a fresh reading of a reply after the preview email.
    const landAt = runner.indexOf("land_approved_at: now");
    if (landAt < 0) violations.push("the runner never records land_approved_at — a previewing change could never land");
    else {
      // Structural, not a character window (0240 put the decision and rebuild readings in between):
      // the answer is read since the preview email, nothing re-reads it, and a non-APPROVED reading
      // returns before the landing approval is written.
      // 13 Dec 2026: previewShownAt is the later of the preview email and the last rebuild asked for, so a failed
      // rebuild after "approved" never lands the old preview.
      const readAt = runner.lastIndexOf("const answer = answerSince(card, previewShownAt(row));", landAt);
      const between = readAt >= 0 ? runner.slice(readAt + 10, landAt) : "";
      // 27 Sep 2026: a free-form reply read as CONTINUE lands too (`landsByIntent`) — only from one of the two
      // partners (checked below) and only through the one switch, `freeReplyLandsPreview(rules)`.
      if (readAt < 0 || /const answer\s*=/.test(between) || !/if \(!by \|\| \(landReading\?\.kind !== "APPROVED" && !landsByIntent\)\) \{/.test(between)) violations.push("land_approved_at is not read against the preview email's time — an earlier 'approved' (the plan's) would count as the second");
      if (readAt >= 0 && !/landsByIntent = freeReplyLandsPreview\(rules\);/.test(between)) violations.push("a free-form reply lands the preview without the one switch (freeReplyLandsPreview) deciding it");
      if (readAt >= 0 && (between.match(/(?<!let )landsByIntent = /g) ?? []).length !== 1) violations.push("landsByIntent is set in more than one place — a second writer is a landing nobody approved");
      if (!/landReading\?\.kind\s*!==\s*"APPROVED"/.test(between)) violations.push("land_approved_at is written without requiring the reply to read APPROVED — 'preview' or 'no' after the preview would land");
      if (!/const replyRead = answer && fromPartner \? await readReplyIntent\([^\n]*\) : null;\n\s*const landReading = replyRead\?\.reading \?\? null;/.test(between)) violations.push("the second approval is not checked to be one of the two partners'");
    }
  }
  // PRE-APPROVAL: written only at the door's open, from the verified request.
  const opener = body(src, "export async function openWebPropertyChange(");
  // A WRITE: SQL `pre_approved_phrase = …` or an object literal `pre_approved_phrase: <value>` — not the row type's `: string | null`.
  const WRITE = /pre_approved_phrase\s*(?:=(?!=)|:\s*(?![\s]*string\b))/g;
  const writes = [...src.matchAll(WRITE)].length;
  const inOpener = opener ? [...opener.matchAll(WRITE)].length : 0;
  if (!opener || inOpener === 0) violations.push("openWebPropertyChange() no longer writes pre_approved_phrase — pre-approval has no source");
  if (writes > inOpener) violations.push(`pre_approved_phrase is written in ${writes - inOpener} place(s) outside openWebPropertyChange() — a later message or the other partner could pre-approve`);
  const filing = body(src, "async function approveAtFiling(");
  if (!filing) violations.push("approveAtFiling() is gone — a pre-approved plan would block for an answer that never comes, or worse, not");
  else {
    examined += 1;
    if (!/\(pre-approved in the request\)/.test(filing)) violations.push("approveAtFiling() does not record plan_approved_by as '(pre-approved in the request)'");
    if (!/appendFinding\([^;]*row\.pre_approved_phrase/.test(filing)) violations.push("approveAtFiling()'s finding does not name the pre-approval phrase");
    if (/land_approved_at/.test(filing)) violations.push("approveAtFiling() touches land_approved_at — a pre-approval would count as the preview's second approval");
    const forceAt = filing.indexOf("recordForce(");
    if (forceAt >= 0 && !/row\.force_phrase/.test(filing.slice(Math.max(0, forceAt - 400), forceAt))) violations.push("approveAtFiling() forces without the request's own force phrase");
  }
  // BUILT WITHOUT ASKING: only on asks=[] AND publish-ready, and said so.
  const plan = body(src, "async function applyPlan(");
  if (!plan) violations.push("applyPlan() is gone");
  else {
    examined += 1;
    const at = plan.indexOf("proceedWithoutAsking(");
    if (at < 0) violations.push("applyPlan() never proceeds without asking — a change with nothing to ask would still email the partner for approval");
    else if (!/if\s*\(asks\.length\s*===\s*0\s*&&\s*fresh\.publish_ready\s*===\s*1\)\s*return proceedWithoutAsking\(/.test(plan)) {
      violations.push("applyPlan() proceeds without asking on a condition other than asks=[] AND publish_ready — a card with a partner's decision, or placeholders, could build unasked");
    }
  }
  const proceed = body(src, "async function proceedWithoutAsking(");
  if (!proceed) violations.push("proceedWithoutAsking() is gone");
  else {
    examined += 1;
    if (!/built without asking/.test(proceed)) violations.push("proceedWithoutAsking() does not record 'built without asking' on the card");
    if (/land_approved_at|recordForce\(/.test(proceed)) violations.push("proceedWithoutAsking() touches the landing approval or the force — it may only approve the plan");
  }
  // Every plan_approved_at write is one of: the partner's reading, the pre-approval at filing, nothing-to-ask,
  // or (27 Sep 2026) approved by the request — every ask carried a recommendation (`approveByRequest`).
  const approvalWrites = [...src.matchAll(/update\(env, card\.id, \{[^}]*plan_approved_at:\s*now/g)].length;
  if (approvalWrites !== 4) violations.push(`plan_approved_at is written in ${approvalWrites} place(s); exactly four are allowed (the partner's reply, pre-approval at filing, nothing to ask, every ask recommended) — a fifth is an approval nobody gave`);
  const byRequest = body(src, "async function approveByRequest(");
  examined += 1;
  if (!byRequest) violations.push("approveByRequest() is gone — a plan whose every ask carries a recommendation would wait again");
  else {
    if (!/plan_approved_by: approvedBy/.test(byRequest) || !/const approvedBy = requestApprover\(card\.id\);/.test(byRequest)) violations.push("approveByRequest() records the approval in something other than the request's own name — 0241's primary-only trigger would read a partner who did not approve");
    if (/land_approved_at|recordForce\(/.test(byRequest)) violations.push("approveByRequest() touches the landing approval or the force — it may only approve the plan");
  }
  for (const m of src.matchAll(/if \(everyAskRecommended\(asks\)\) return approveByRequest\(/g)) examined += Number(Boolean(m));
  if ((src.match(/return approveByRequest\(/g) ?? []).length !== 2) violations.push("approveByRequest() is reached from somewhere other than the plan's filing and the runner's PLAN branch");
  const build = body(src, "async function applyBuild(");
  if (!build) violations.push("applyBuild() is gone");
  else {
    examined += 1;
    if (!/isOn\(rules\.land_on_green\)/.test(build)) violations.push("applyBuild() no longer reads the land_on_green rule before queueing LAND");
    const previewAt = build.indexOf("needsPreview(fresh) && !fresh.land_approved_at");
    const greenAt = build.indexOf("isOn(rules.land_on_green)");
    if (previewAt < 0) violations.push("applyBuild() does not stop a previewing change at the preview — land-on-green would land a plan that ships placeholders");
    else if (greenAt >= 0 && previewAt > greenAt) violations.push("applyBuild() reads land-on-green before the preview stop — the rule would override the preview");
    if (!/blockCard\(/.test(build)) violations.push("applyBuild() never blocks when land_on_green is off — it would land regardless");
  }
  return { violations, examined };
}

export function checkScript(src) {
  const violations = [];
  let examined = 0;
  const gate = body(src, "export function landGate(");
  if (!gate) violations.push("web-property-change.mjs has no landGate()");
  else {
    examined += 1;
    if (!/plan\??\.approved_at/.test(gate)) violations.push("landGate() does not test plan.approved_at");
    if (!/check_green_at/.test(gate)) violations.push("landGate() does not test pr.check_green_at");
    if (!/check_state\s*!==\s*"GREEN"/.test(gate)) violations.push("landGate() does not require check_state GREEN");
    // The exact refusal, not the word: 0240's stale-approval line also names land_approved_at.
    if (!/if \(needsPreview && !job\?\.pr\?\.land_approved_at && !job\?\.pr\?\.forced_by\) return \{ ok: false/.test(gate) || !/publish_ready|preview_only/.test(gate)) violations.push("landGate() does not refuse a previewing job without land_approved_at");
    if (!/forced_by/.test(gate)) violations.push("landGate() does not admit a named force — a forced landing would be refused on the Mac, or the Mac would ignore the force record");
  }
  const run = body(src, "async function runPhase(");
  if (!run) violations.push("web-property-change.mjs exports no run()");
  else {
    examined += 1;
    const gateAt = run.indexOf("landGate(job)");
    const landAt = run.search(/"bin",\s*"land"/);
    if (gateAt < 0) violations.push("run() never calls landGate(job)");
    if (landAt < 0) violations.push("run() never runs ~/bin/land — LAND does nothing");
    if (gateAt >= 0 && landAt >= 0 && gateAt > landAt) violations.push("run() reaches ~/bin/land before landGate(job)");
  }
  // 13 Dec 2026: every landing runs behind the merge gate (merge-gate.mjs), which asks West Peek OS for the yes again in
  // the second before the merge. The only other call of land is `--check`, which merges nothing.
  examined += 1;
  const landings = [...src.matchAll(/sh\(land, \[([^\]]*)\], \{([^}]*)\}/g)].filter((m) => !m[1].includes("--check"));
  if (landings.length !== 1 || !/env: gated\.env/.test(landings[0][2]) || !/const gated = landEnv\(process\.env, jobDir, ctx\.land \?\? \{\}\);/.test(src)) violations.push("a landing runs ~/bin/land without the yes being asked again at the merge (landEnv) — a stop said while it lands would go live");
  return { violations, examined };
}

/** 12 · several repos land all or nothing — in the Worker, on the Mac, and at the row (0236). */
export function checkSeveral(worker, script, sql) {
  const violations = [];
  let examined = 0;
  const park = body(worker, "export async function parkPhase(");
  const landBranch = park?.match(/if\s*\(phase\s*===\s*"LAND"\)\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? "";
  examined += 1;
  if (!/notGreenParts\(/.test(landBranch) || !/blocking\.length\)\s*return\s*\{\s*parked:\s*false/.test(landBranch)) violations.push("parkPhase()'s LAND branch does not refuse a multi-repo job while any part is not green");
  const gate = body(script, "export function landGate(") ?? "";
  examined += 1;
  if (!/isSeveral\(job\)/.test(gate) || !/job\.parts\.filter\([\s\S]*check_green_at[\s\S]*check_state === "GREEN"/.test(gate) || !/notGreen\.length\)\s*return\s*\{\s*ok:\s*false/.test(gate)) violations.push("landGate() does not require EVERY part's PR recorded green for a multi-repo job");
  const run = body(script, "async function runPhase(") ?? "";
  examined += 1;
  const gateAt = run.indexOf("landGate(job)");
  const handAt = run.indexOf("runSeveral(job");
  if (handAt < 0) violations.push("run() never hands a multi-repo job to runSeveral — it would run as one repo");
  else if (gateAt < 0 || gateAt > handAt) violations.push("run() hands a multi-repo job to runSeveral before landGate(job)");
  const several = body(script, "async function runSeveral(") ?? "";
  examined += 1;
  const liveAt = several.indexOf("liveLandGate(states)");
  const refuseAt = several.search(/if \(!live\.ok\) return/);
  const landAt = several.search(/await landOne\(\{ land,/);
  if (!several) violations.push("web-property-change.mjs has no runSeveral()");
  else if (landAt < 0) violations.push("runSeveral() never runs ~/bin/land — a multi-repo LAND does nothing");
  else if (liveAt < 0 || refuseAt < 0 || liveAt > landAt || refuseAt > landAt) violations.push("runSeveral() reaches ~/bin/land before the live all-green gate refuses");
  const live = body(script, "export function liveLandGate(") ?? "";
  examined += 1;
  if (!/!s\.merged && s\.state !== "GREEN"/.test(live)) violations.push("liveLandGate() does not refuse on any unmerged PR that is not GREEN right now");
  const partTrigger = sql.match(/CREATE TRIGGER trg_web_property_change_part_lands_all_or_none[\s\S]*?END;/)?.[0] ?? "";
  examined += 1;
  if (!partTrigger) violations.push("0236 has no trg_web_property_change_part_lands_all_or_none — a part could be recorded merged while a sibling is red");
  else {
    if (!/s\.check_green_at IS NULL/.test(partTrigger) || !/s\.check_state IS NOT 'GREEN'/.test(partTrigger)) violations.push("the 0236 part trigger does not require every sibling part green");
    if (!/w\.plan_approved_at IS NOT NULL/.test(partTrigger)) violations.push("the 0236 part trigger does not require the plan approval");
    if (!/w\.land_approved_at IS NOT NULL/.test(partTrigger) || !/w\.forced_by IS NOT NULL/.test(partTrigger)) violations.push("the 0236 part trigger does not require the second approval (or a named force) on a previewing job");
    if (!/RAISE\(ABORT/.test(partTrigger)) violations.push("the 0236 part trigger does not abort");
  }
  const doneTrigger = sql.match(/CREATE TRIGGER trg_web_property_change_done_needs_every_part[\s\S]*?END;/)?.[0] ?? "";
  examined += 1;
  if (!doneTrigger || !/p\.merge_sha IS NULL/.test(doneTrigger) || !/RAISE\(ABORT/.test(doneTrigger)) violations.push("0236 does not refuse DONE while a part is unmerged");
  return { violations, examined };
}

export function checkMigration(sql) {
  const violations = [];
  let examined = 0;
  const trigger = sql.match(/CREATE TRIGGER trg_web_property_change_done_needs_proof([\s\S]*?)END;/)?.[1];
  if (!trigger) violations.push("0219 has no trg_web_property_change_done_needs_proof trigger");
  else {
    examined += 1;
    for (const col of ["pr_url", "check_green_at", "merge_sha"]) {
      if (!new RegExp(`w\\.${col}\\s+IS NOT NULL`).test(trigger)) violations.push(`the DONE trigger does not require ${col}`);
    }
    if (!/RAISE\(ABORT/.test(trigger)) violations.push("the DONE trigger does not abort");
  }
  const rule = sql.match(/\('WEB_PROPERTY_CHANGE',\s*'land_on_green',[^)]*\)/)?.[0];
  if (!rule) violations.push("0219 seeds no land_on_green rule row");
  else {
    examined += 1;
    if (!/'on',\s*1,/.test(rule)) violations.push("land_on_green is not seeded ON and editable — her decision of 20 Sep 2026");
  }
  return { violations, examined };
}

export function checkDoor(door, parser) {
  const violations = [];
  let examined = 0;
  if (!/export async function openAssignmentCard\(/.test(door)) violations.push("openAssignmentCard() is gone");
  else {
    examined += 1;
    /*
     * THE ASK IS PARSED FROM THE WRITTEN PART OF THE REQUEST'S OWN TEXT BODY — never a later
     * message. Until 0226 (22 Sep 2026) `openAssignmentCard` decoded `input.raw` inline
     * (the parsed message's `text` then `splitQuoted().written`); it now calls the shared `readableMessage()`
     * (also `dealIntake.ts`, so a single door cannot drift from its own decode), which does the
     * identical two steps under one name — `raw.slice(0, 4000)` used to be typed out separately in
     * three doors, and one shared reader is the fix. Checked in two parts so a `readableMessage`
     * that quietly stopped decoding, or a door that stopped calling it, is caught either way.
     */
    // 0253: the parse may take the registry as its third argument — and when it does, that registry must
    // be the Worker's own table read (`loadRegistry(env)`), never something the email supplied.
    const doorChain = /const written = (?:fenceQuoted\()?(?:await )?readableMessage\(input\.raw[\s\S]*?parseWebPropertyAsk\(input\.subject,\s*written(?:,\s*registry)?\)/.test(door);
    if (!doorChain) violations.push("the door does not parse the web ask from the partner's own raw request (readableMessage(input.raw) → parseWebPropertyAsk) — pre-approval could come from elsewhere");
    if (/parseWebPropertyAsk\(input\.subject,\s*written,\s*registry\)/.test(door) && !/registry = await loadRegistry\(env\)/.test(door)) violations.push("the door hands parseWebPropertyAsk a registry that did not come from loadRegistry(env) — the list of repos must be the table, never the email");
    const readerChain = /function readableMessage\([^)]*\)[^{]*\{\s*const mail = await mailOf\(raw[\s\S]{0,600}?const text = mail\.text;[\s\S]*?splitQuoted\(text\)\.written/.test(door);
    if (!readerChain) violations.push("readableMessage() no longer decodes the parsed message (mailOf → mail.text) → splitQuoted().written — the door's request text would be undecoded or would include the quoted original");
  }
  const parse = body(parser, "export function parseWebPropertyAsk(");
  if (!parse) violations.push("parseWebPropertyAsk() is gone");
  else {
    examined += 1;
    if (!/const typed = splitQuoted\(written\)\.written;/.test(parse) || !/preApprovalIn\(typed\)/.test(parse) || !/forcePhraseIn\(typed\)/.test(parse)) violations.push("parseWebPropertyAsk() reads the pre-approval or force phrase from the whole text, not only what the partner wrote above a quote");
  }
  return { violations, examined };
}

export function checkNotices(reply, sql0221) {
  const violations = [];
  let examined = 0;
  const start = reply.indexOf("export async function replyToRequester(");
  const fn = start < 0 ? null : reply.slice(start, reply.indexOf("\nexport ", start + 10) < 0 ? undefined : reply.indexOf("\nexport ", start + 10));
  if (!fn) violations.push("replyToRequester() is gone");
  else {
    examined += 1;
    const told = fn.indexOf("alreadyTold(");
    const send = fn.indexOf("sendOrPreview(");
    const rec = fn.indexOf("recordNotice(");
    if (told < 0 || send < 0 || told > send) violations.push("replyToRequester() does not check alreadyTold before it sends — the same cause could email twice");
    if (rec < 0 || rec < send) violations.push("replyToRequester() does not record the notice after sending");
  }
  const kindsTs = reply.match(/export type NoticeKind = ([^;]+);/)?.[1]?.match(/"([A-Z]+)"/g)?.map((k) => k.replace(/"/g, "")) ?? [];
  const kindsSql = sql0221.match(/kind\s+TEXT NOT NULL CHECK \(kind IN \(([^)]+)\)\)/)?.[1]?.match(/'([A-Z]+)'/g)?.map((k) => k.replace(/'/g, "")) ?? [];
  examined += 1;
  const want = ["RECEIVED", "PLAN", "PREVIEW", "QUESTION", "STUCK", "DONE"];
  if (kindsTs.join(",") !== want.join(",")) violations.push(`NoticeKind is ${kindsTs.join("|") || "(none)"}; the reply kinds are exactly ${want.join("|")}`);
  if (kindsSql.join(",") !== want.join(",")) violations.push(`0221's work_card_notice CHECK admits ${kindsSql.join("|") || "(none)"}; it must be exactly ${want.join("|")}`);
  if (!/UNIQUE \(work_card_id, kind, cause\)/.test(sql0221)) violations.push("0221 has no UNIQUE (work_card_id, kind, cause) — the row would allow a second email for the same cause");
  return { violations, examined };
}

export function checkMigration0220(sql) {
  const violations = [];
  let examined = 0;
  const trigger = sql.match(/CREATE TRIGGER trg_web_property_change_preview_needs_second_approval([\s\S]*?)END;/)?.[1];
  if (!trigger) violations.push("0220 has no trg_web_property_change_preview_needs_second_approval trigger");
  else {
    examined += 1;
    if (!/NEW\.publish_ready\s*=\s*0/.test(trigger) || !/NEW\.preview_only\s*=\s*1/.test(trigger)) violations.push("the 0220 trigger does not cover both a not-ready plan and a preview-only one");
    if (!/NEW\.land_approved_at IS NULL/.test(trigger)) violations.push("the 0220 trigger does not require land_approved_at");
    if (!/NEW\.forced_by IS NULL/.test(trigger)) violations.push("the 0220 merge trigger does not admit a named force beside the second approval");
    if (!/RAISE\(ABORT/.test(trigger)) violations.push("the 0220 trigger does not abort");
  }
  return { violations, examined };
}

/** 14 · A stale approval never lands. */
export function checkStaleApproval({ worker, script, sql0240 }) {
  const violations = [];
  let examined = 0;
  const park = body(worker, "export async function parkPhase(");
  const landBranch = park?.match(/if\s*\(phase\s*===\s*"LAND"\)\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? "";
  examined += 1;
  if (!/row\.land_approved_at\s*<\s*row\.preview_emailed_at\)\s*return \{ parked: false/.test(landBranch)) violations.push("parkPhase()'s LAND branch does not refuse a landing approval older than the latest preview — a stale \"approved\" could land a superseded build");
  if (!/row\.publish_approved_at && \(!row\.check_green_at \|\| row\.check_green_at <= row\.publish_approved_at\)\)\s*return \{ parked: false/.test(landBranch)) violations.push("parkPhase()'s LAND branch does not refuse a \"publish\" approval with no green build after it — the preview she saw would land without the new materials");
  const gate = body(script, "export function landGate(");
  examined += 1;
  if (!gate || !/job\.pr\.land_approved_at < job\.pr\.preview_emailed_at\) return \{ ok: false/.test(gate)) violations.push("the Mac's landGate() does not refuse a landing approval older than the latest preview");
  if (!gate || !/job\?\.pr\?\.publish_approved_at && !\(job\?\.pr\?\.check_green_at && job\.pr\.check_green_at > job\.pr\.publish_approved_at\)\) return \{ ok: false/.test(gate)) violations.push("the Mac's landGate() does not refuse a \"publish\" approval with no green build after it");
  const trig = sql0240?.match(/CREATE TRIGGER trg_web_property_change_approval_binds_latest_preview([\s\S]*?)END;/)?.[1];
  examined += 1;
  if (!trig) violations.push("0240 has no trg_web_property_change_approval_binds_latest_preview — the row would take a merge on a stale approval");
  else {
    if (!/NEW\.land_approved_at < NEW\.preview_emailed_at/.test(trig)) violations.push("the 0240 trigger does not compare the landing approval with the latest preview");
    if (!/NEW\.check_green_at <= NEW\.publish_approved_at/.test(trig)) violations.push("the 0240 trigger does not require a green build after a \"publish\" approval");
    if (!/RAISE\(ABORT/.test(trig)) violations.push("the 0240 trigger does not abort");
  }
  examined += 1;
  const writes = [...worker.matchAll(/publish_approved_at:\s*now/g)].length;
  const rebuild = body(worker, "async function requestRebuild(");
  if (writes !== 1 || !rebuild || !/if \(intent === "PUBLISH" && by\) Object\.assign\(patch, \{ land_approved_at: now, land_approved_by: by, publish_approved_at: now/.test(rebuild)) violations.push(`publish_approved_at is written ${writes} time(s); exactly once, in requestRebuild() under intent PUBLISH — anything else is a landing approval nobody gave`);
  const intentFn = body(worker, "export function rebuildIntentFor(");
  if (!intentFn || !/if \(r\.kind === "PUBLISH"\) return "PUBLISH";/.test(intentFn)) violations.push("rebuildIntentFor() reads PUBLISH from something other than the reader's \"publish\"");
  if (!/const wordRebuild = landReading\?\.kind === "APPROVED" \|\| !fromPartner \|\| !answer \|\| !landReading \? null : rebuildIntentFor\(answer, landReading\);/.test(worker)) violations.push("the preview wait takes a rebuild (and a \"publish\") from somebody who is not a partner");
  // 27 Sep 2026: free text to a preview is read for its intent (CONTINUE lands, CONTINUE+changes rebuilds) — from the two partners only.
  examined += 1;
  if (!/if \(answer && fromPartner && replyRead && \(landReading\?\.kind === "ANSWERS" \|\| \(landReading\?\.kind === "CHANGES" && !keywordRebuild\)\)\) \{\s*freeIntent = replyRead;/.test(worker)) violations.push("the preview wait reads a free-form reply's intent from somebody who is not a partner — anybody's \"looks great\" would land it");
  const unchanged = body(worker, "async function applyUnchanged(");
  if (!unchanged || !/if \(wasPublish\) Object\.assign\(patch, \{ land_approved_at: null, land_approved_by: null, publish_approved_at: null/.test(unchanged)) violations.push("applyUnchanged() keeps a \"publish\" approval when nothing new arrived — the old preview would land as if filled in");
  return { violations, examined };
}

/** 13 · Preview first on every site change, and one truth for it on the desk. */
export function checkPreviewDefault({ worker, sql0238, board, desk, badge }) {
  const violations = [];
  let examined = 0;
  const opener = body(worker, "export async function openWebPropertyChange(");
  if (!opener) violations.push("openWebPropertyChange() is gone — nothing writes the preview default");
  else {
    examined += 1;
    const bind = opener.match(/INSERT INTO web_property_change \([^)]*\bpreview_only\)[\s\S]*?\.bind\(([^;]*?)\)\s*\.run\(\)/)?.[1];
    if (!bind) violations.push("openWebPropertyChange() no longer inserts preview_only — a site change would open without its preview");
    else {
      const last = bind.split(",").pop().trim();
      if (last !== "1") violations.push(`openWebPropertyChange() binds preview_only to \`${last}\`, not the literal 1 — a site change could open without a preview (owner, 23 Sep 2026: preview first for all repo work)`);
    }
    if (/preview_first/.test(opener)) violations.push("openWebPropertyChange() reads preview_first — the request's phrase no longer decides the preview; it is always on");
    if (!/preview_only\s*=\s*MAX\(web_property_change\.preview_only,\s*excluded\.preview_only\)/.test(opener)) violations.push("openWebPropertyChange()'s upsert no longer keeps preview_only at MAX(old, new) — a re-read could clear the preview");
  }
  if (!sql0238) violations.push("migration 0238 is missing — site changes already in flight keep preview_only = 0");
  else {
    examined += 1;
    if (!/UPDATE\s+web_property_change\s+SET\s+preview_only\s*=\s*1\b[\s\S]*?WHERE\s+merge_sha\s+IS\s+NULL/.test(sql0238)) violations.push("0238 does not set preview_only = 1 on every unmerged web_property_change row");
  }
  examined += 1;
  // Read inside handleWorkByOwner() itself, not anywhere in the file: since 23 Sep the single-card
  // route serves the same column too, and a whole-file match would let the board lose it unseen.
  const boardFn = body(board, "export async function handleWorkByOwner(") ?? "";
  if (!/LEFT JOIN web_property_change wpc ON wpc\.work_card_id = wc\.id/.test(boardFn) || !/wpc\.preview_only AS site_preview_only/.test(boardFn)) violations.push("handleWorkByOwner() does not serve web_property_change.preview_only as site_preview_only — the desk cannot show the site's preview gate");
  const fn = body(badge, "export function sitePreviewBadge(");
  if (!fn) violations.push("sitePreviewBadge() is gone — the desk shows no site preview gate");
  else {
    examined += 1;
    if (!/card\.site_preview_only\s*===\s*1/.test(fn)) violations.push("sitePreviewBadge() does not read site_preview_only — the badge would not show the site's real gate");
    if (/preview_first/.test(fn)) violations.push("sitePreviewBadge() reads preview_first — two flags again; the badge must read the site gate only");
    if (!/card\.kind\s*!==\s*WEB_PROPERTY_CHANGE_KIND\)\s*return null/.test(fn)) violations.push("sitePreviewBadge() is not limited to WEB_PROPERTY_CHANGE cards");
  }
  examined += 1;
  if (!/const sitePreview = sitePreviewBadge\(c\)/.test(desk) || !/\{sitePreview\.text\}/.test(desk)) violations.push("the expanded card (CardExpanded) does not render sitePreviewBadge() — the site's preview gate is invisible on the desk");
  if (!/const previewOn = c\.preview_first === 1;/.test(desk)) violations.push("the desk's \"Show me first\" switch no longer reads work_card.preview_first — its meaning (hold the result for her) changed");
  const toggle = body(desk, "async function togglePreviewFirst(");
  if (!toggle || /preview_only/.test(toggle) || !/preview_first:\s*next/.test(toggle)) violations.push("togglePreviewFirst() no longer writes only preview_first — the switch could turn off a site's preview gate, a land bypass nobody named");
  return { violations, examined };
}

export async function checkReader(mod) {
  const violations = [];
  let examined = 0;
  const cases = [
    ["no", "REFUSED"], ["No.", "REFUSED"], ["not approved", "REFUSED"], ["stop", "REFUSED"], ["hold off", "REFUSED"], ["Hold off until Monday", "REFUSED"], ["Don't build it yet", "REFUSED"],
    // 27 Sep 2026: "changes: …" is instructions, never a hold; a reply that merely STARTS with "no" is
    // free text the runner reads for its intent — "No problem, looks great" was read as a refusal.
    ["changes: use blue", "CHANGES"], ["No, keep the old logo", "ANSWERS"], ["No problem, looks great", "ANSWERS"],
    ["approved", "APPROVED"], ["Approved!", "APPROVED"], ["approve", "APPROVED"], ["yes", "APPROVED"], ["go", "APPROVED"], ["land it", "APPROVED"],
    ["1. keep black and white. 2. yes remove it.", "ANSWERS"], ["nothing on 1, and drop the second logo", "ANSWERS"],
    ["preview", "PREVIEW"], ["Preview only", "PREVIEW"], ["preview first", "PREVIEW"],
    ["approved to production", "FORCED"], ["Approved to production.", "FORCED"], ["force production", "FORCED"], ["ship it anyway", "FORCED"], ["land anyway", "FORCED"],
    ["approved", "APPROVED"], ["approved!", "APPROVED"],
  ];
  for (const [text, want] of cases) {
    examined += 1;
    const got = mod.readApprovalReply(text)?.kind;
    if (got !== want) violations.push(`readApprovalReply(${JSON.stringify(text)}) reads ${got}, expected ${want}`);
  }
  if (mod.approvedAnswers([{ question: "q", recommended: "r" }])[0]?.includes("r") !== true) violations.push("approvedAnswers does not take the recommended default");
  if (mod.readApprovalReply("preview")?.kind === "APPROVED") violations.push("readApprovalReply reads \"preview\" as APPROVED — a preview request would land");
  if (mod.readApprovalReply("approved")?.kind === "FORCED") violations.push("readApprovalReply reads plain \"approved\" as FORCED — a plain approval would skip the preview");
  for (const phrase of ["your call", "you decide", "no need to ask", "just do it", "pick everything", "no options"]) {
    examined += 1;
    if (mod.preApprovalIn(`Update the site with the package. ${phrase}, thanks.`) !== phrase) violations.push(`preApprovalIn does not find "${phrase}"`);
  }
  if (mod.preApprovalIn("please update the team page") !== null) violations.push("preApprovalIn pre-approves a request that said nothing of the kind");
  if (mod.forcePhraseIn("your call, and approved to production please") !== "approved to production") violations.push("forcePhraseIn does not find the force phrase in a request");
  return { violations, examined };
}

/** Every .ts file under src/worker, by path relative to the repo, comments stripped. */
/** "Land it now" (26 Dec 2026) writes approvals too: only a model's reading of a partner's own words may reach them. */
export function checkLandNow(landNow, understood) {
  const violations = [];
  const route = landNow.slice(landNow.indexOf("async function route("));
  const unreadAt = route.indexOf("if (input.unread) return chiefCard(");
  const writeAt = route.search(/openPart\(|approveWhole\(/);
  if (unreadAt < 0 || writeAt < 0 || unreadAt > writeAt) violations.push("landNow.ts can approve a landing from words no model read — an unread email must stop at the chief's card first");
  const calls = understood.match(/takeLandNow\(env, \{.*?\}\)/g) ?? [];
  if (!calls.some((c) => /unread: true/.test(c))) violations.push("partnerUnderstood.ts no longer marks the word-list path unread — the word list would approve a landing");
  if (calls.some((c) => !/unread: true/.test(c) && !/part: understood\.brief\.decision\.landNow\.part/.test(c))) violations.push("partnerUnderstood.ts opens a land-now job without the model's reading");
  return { examined: 1, violations };
}

function workerSources() {
  const out = {};
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".ts")) out[path.relative(ROOT, full)] = read(full);
    }
  };
  walk(WORKER_DIR);
  return out;
}

const SEQUOIA_ADDR = "sequoia@westpeek.ventures";
const SCOOTER_ADDR = "scooter@westpeek.ventures";

/**
 * Gate 15 — one yes from EITHER managing partner, in the name of whoever gave it, and from nobody else (0329, her ruling
 * 13 Dec 2026). Who holds the card decides the emails, never who may approve. THE FUND DECK IS THE EXCEPTION: both.
 */
export function checkOwnership({ sql0241, sql0329, rules, handOff, blocks, thread, deck, sources }) {
  const violations = [];
  let examined = 0;
  // 1 · The row: the recorded approver or forcer is an ACTIVE managing partner; the primary-only triggers are gone.
  const trig = (name) => sql0241.match(new RegExp(`CREATE TRIGGER IF NOT EXISTS ${name}([\\s\\S]*?)END;`))?.[1] ?? null;
  for (const [name, col, by] of [["force_is_a_partner", "forced_by", "forced_by"], ["plan_approval_is_a_partner", "plan_approved_at", "plan_approved_by"], ["land_approval_is_a_partner", "land_approved_at", "land_approved_by"]]) {
    const t = sql0329.match(new RegExp(`CREATE TRIGGER trg_web_property_change_${name}([\\s\\S]*?)END;`))?.[1] ?? null;
    examined += 1;
    if (!t) { violations.push(`0329 has no trg_web_property_change_${name} trigger — anybody's ${col} could be recorded`); continue; }
    if (!new RegExp(`BEFORE UPDATE OF [a-z_, ]*\\b${col}\\b[a-z_, ]* ON web_property_change`).test(t)) violations.push(`the 0329 ${name} trigger does not fire on ${col}`);
    if (!/role_managing_partner/.test(t) || !/f\.status = 'ACTIVE'/.test(t) || !new RegExp(`NEW\\.${by}`).test(t) || !/NOT EXISTS/.test(t)) violations.push(`the 0329 ${name} trigger does not require ${by} to be an active managing partner`);
    if (!/RAISE\(ABORT/.test(t)) violations.push(`the 0329 ${name} trigger does not abort`);
  }
  for (const old of ["force_is_the_requester", "plan_approval_is_the_primary", "land_approval_is_the_primary"]) {
    examined += 1;
    if (!new RegExp(`DROP TRIGGER IF EXISTS trg_web_property_change_${old};`).test(sql0329)) violations.push(`0329 leaves trg_web_property_change_${old} in place — the other partner's yes would abort`);
  }
  const same = trig("trg_work_card_secondary_is_not_the_primary");
  examined += 1;
  if (!same || !/RAISE\(ABORT/.test(same)) violations.push("0241 has no trg_work_card_secondary_is_not_the_primary trigger — one partner could be both, and the other shut out");
  // 2 · The rules, run.
  examined += 1;
  const handed = { requested_by_email: SCOOTER_ADDR, secondary_partner_email: SEQUOIA_ADDR };
  const only = { requested_by_email: SEQUOIA_ADDR, secondary_partner_email: null };
  for (const [who, id] of [[SEQUOIA_ADDR, "fu_sequoia_taylor"], [SCOOTER_ADDR, "fu_scooter_taylor"], ["fu_sequoia_taylor", "fu_sequoia_taylor"], ["fu_scooter_taylor", "fu_scooter_taylor"]]) {
    if (rules.approvingPartner(who)?.firmUserId !== id) violations.push(`approvingPartner() does not take ${who} — a partner would wait for the other one`);
  }
  for (const nobody of ["bob@example.com", "scooter@westpeek.ventures.example.com", "Scooter", "aie_porter", "tail:fu_sequoia_taylor", "work_sweep", "", null]) {
    if (rules.approvingPartner(nobody) !== null) violations.push(`approvingPartner() takes "${nobody}" — somebody who is not one of the two partners could approve`);
  }
  if (rules.decideHandOff(handed, SEQUOIA_ADDR, "Sequoia").ok !== false) violations.push("decideHandOff() lets the secondary hand the card on");
  if (rules.decideHandOff(only, "bob@example.com", "Scooter").ok !== false) violations.push("decideHandOff() lets a non-partner hand a card off");
  if (rules.decideHandOff(only, SEQUOIA_ADDR, "bob@example.com").ok !== false) violations.push("decideHandOff() hands a card to a non-partner");
  if (rules.decideTakeBack(handed, SCOOTER_ADDR).ok !== false || rules.decideTakeBack(only, SCOOTER_ADDR).ok !== false) violations.push("decideTakeBack() lets someone other than the current secondary take the card");
  // 3 · The hand-off moves the column every guard reads, and is the only writer of the secondary.
  const change = body(handOff, "export async function changeOwnership(");
  examined += 1;
  if (!change) violations.push("services/handOff.ts has no changeOwnership() — the one writer of a card's primary and secondary is gone");
  else if (!/SET requested_by_email = \?2,\s*secondary_partner_email = \?3/.test(change)) violations.push("changeOwnership() does not move requested_by_email with the secondary — the emails would still go to the ex-primary");
  for (const [file, src] of Object.entries(sources)) {
    if (file.endsWith(path.join("services", "handOff.ts"))) continue;
    if (/secondary_partner_email\s*=\s*(?!=)/.test(src.replace(/secondary_partner_email\s*=\s*=|===\s*secondary_partner_email/g, ""))) violations.push(`${file} writes secondary_partner_email — only services/handOff.ts may`);
  }
  // 4 · The doors.
  const unblock = body(blocks, "export async function handleUnblockWorkCard(");
  examined += 1;
  if (!unblock || !/answerBlock\(ctx\.env, cardId, ctx\.identity\.id,/.test(unblock)) violations.push("handleUnblockWorkCard() does not record the signed-in person as the one who answered — approvingPartner() reads that name");
  const steerAt = thread.indexOf("export async function steerFromReply(");
  const steer = steerAt >= 0 ? thread.slice(steerAt) : "";
  examined += 1;
  // The ONE answerBlock() in steerFromReply answers as the authenticated writer, and only when that is a partner.
  const gateAt = steer.indexOf('} else if (cardRow && partner && cardRow.state === "BLOCKED") {');
  const answerAt = steer.indexOf("await answerBlock(env, cardRow.id, partner.firmUserId,");
  if (!/const partner = partnerByEmail\(authority\.partnerAddress\);/.test(steer) || gateAt < 0 || answerAt < gateAt || steer.split("await answerBlock(").length !== 2) violations.push("steerFromReply() answers a block as somebody other than the authenticated partner who wrote — a stranger's \"approved\" by reply could approve");
  // 5 · THE FUND DECK NEEDS BOTH (her words, 13 Dec 2026: "fund deck still should need both of us!!!!").
  const deckApproval = body(deck, "async function recordApproval(");
  examined += 1;
  if (!deckApproval || !/const waitingOn = PARTNERS\.filter\(\(x\) => !approvers\.includes\(x\.firstName\)\)/.test(deckApproval) || !/if \(waitingOn\.length === 0 && !twice\) return finishDeck\(/.test(deckApproval)) violations.push("the fund deck no longer waits for BOTH partners' \"approved\" before its final PDF");
  if (/yourYesIsEnough|approvingPartner/.test(deck)) violations.push("the fund deck uses the one-yes-is-enough rule — it needs both partners");
  return { violations, examined };
}

async function selfTest() {
  let failed = 0;
  const say = (ok, what) => {
    if (!ok) failed += 1;
    console.log(`${ok ? "✓" : "✗"} ${what}`);
  };
  const worker = read(WORKER);
  const script = read(SCRIPT);
  const sql = readSql(MIGRATION);
  const reader = await loadTs(READER);
  const sql0220 = readSql(MIGRATION_0220);
  const door = read(DOOR);
  const parser = read(PARSER);
  const reply = read(REPLY);
  const sql0221 = readSql(MIGRATION_0221);
  const sql0236 = readSql(MIGRATION_0236);
  const pd = { worker, sql0238: readSql(MIGRATION_0238), board: read(BOARD), desk: read(DESK), badge: read(BADGE) };
  const st = { worker, script, sql0240: readSql(MIGRATION_0240) };
  const real = [checkWorker(worker), checkScript(script), checkMigration(sql), checkMigration0220(sql0220), await checkReader(reader), checkDoor(door, parser), checkNotices(reply, sql0221), checkSeveral(worker, script, sql0236), checkPreviewDefault(pd), checkStaleApproval(st)];
  say(real.every((r) => r.violations.length === 0) && real.reduce((n, r) => n + r.examined, 0) >= 8, `shipped source passes (${real.reduce((n, r) => n + r.examined, 0)} gates): ${real.flatMap((r) => r.violations).join("; ")}`);

  const unaskedWithAsks = worker.replace("if (asks.length === 0 && fresh.publish_ready === 1) return proceedWithoutAsking(", "if (fresh.publish_ready === 1) return proceedWithoutAsking(");
  say(checkWorker(unaskedWithAsks).violations.some((v) => /condition other than asks=\[\]/.test(v)), "a plan that builds unasked with a partner's decision on it is caught");
  const unaskedNotReady = worker.replace("if (asks.length === 0 && fresh.publish_ready === 1) return proceedWithoutAsking(", "if (asks.length === 0) return proceedWithoutAsking(");
  say(checkWorker(unaskedNotReady).violations.some((v) => /condition other than asks=\[\]/.test(v)), "a plan that builds unasked while not publish-ready is caught");
  const fourthApproval = worker.replace("await update(env, card.id, { merge_sha: report.merge_sha,", "await update(env, card.id, { plan_approved_at: now, merge_sha: report.merge_sha,");
  say(checkWorker(fourthApproval).violations.some((v) => /exactly four are allowed/.test(v)), "a fifth plan_approved_at write (an approval nobody gave) is caught");
  const byRequestForces = worker.replace("const approvedBy = requestApprover(card.id);", "const approvedBy = card.requested_by_email ?? \"\";");
  say(checkWorker(byRequestForces).violations.some((v) => /something other than the request's own name/.test(v)), "an approve-by-request recorded in a partner's name is caught");
  const freeLandsWithoutSwitch = worker.replace("landsByIntent = freeReplyLandsPreview(rules);", "landsByIntent = true;");
  say(checkWorker(freeLandsWithoutSwitch).violations.some((v) => /without the one switch/.test(v)), "a free-form landing that bypasses the switch is caught");
  const twiceReply = reply.replace("if (notice && (await alreadyTold(env, card.id, notice.kind, notice.cause))) {", "if (false) {");
  say(checkNotices(twiceReply, sql0221).violations.some((v) => /email twice/.test(v)), "a reply path that no longer checks alreadyTold is caught");
  const extraKind = sql0221.replace("'STUCK', 'DONE'", "'STUCK', 'NUDGE', 'DONE'");
  say(checkNotices(reply, extraKind).violations.some((v) => /must be exactly/.test(v)), "a notice kind outside the six is caught");
  const laterPreApproval = worker.replace("await update(env, card.id, { land_approved_at: now, land_approved_by:", "await update(env, card.id, { pre_approved_phrase: answer, land_approved_at: now, land_approved_by:");
  say(checkWorker(laterPreApproval).violations.some((v) => /outside openWebPropertyChange/.test(v)), "a runner that writes pre_approved_phrase from a later message is caught");
  const filingLands = worker.replace('plan_approved_by: approvedBy,\n    phase: "BUILD",', 'plan_approved_by: approvedBy,\n    land_approved_at: now,\n    phase: "BUILD",');
  say(checkWorker(filingLands).violations.some((v) => /touches land_approved_at/.test(v)), "a pre-approval that also approves the landing is caught");
  const noPhrase = worker.replace('("${row.pre_approved_phrase}"): every decision', "(pre-approved): every decision");
  say(checkWorker(noPhrase).violations.some((v) => /does not name the pre-approval phrase/.test(v)), "a finding that hides the phrase is caught");
  const doorFromElsewhere = door.replace("parseWebPropertyAsk(input.subject, written, registry)", "parseWebPropertyAsk(input.subject, laterReply, registry)");
  say(checkDoor(doorFromElsewhere, parser).violations.some((v) => /partner's own raw request/.test(v)), "a door that parses something other than the verified request is caught");
  const quotedPreApproval = parser.replace("preApprovalIn(typed)", "preApprovalIn(text)");
  say(checkDoor(door, quotedPreApproval).violations.some((v) => /above a quote/.test(v)), "a parser that reads a quoted 'your call' is caught");
  const forwardedPreApproval = parser.replace("const typed = splitQuoted(written).written;", "const typed = written;");
  say(checkDoor(door, forwardedPreApproval).violations.some((v) => /above a quote/.test(v)), "a parser that reads a forwarded 'your call' is caught");

  const noSecondGate = worker.replace(/if \(needsPreview\(row\) && !row\.land_approved_at && !row\.forced_by\) return \{ parked: false[^\n]*\n/, "");
  say(checkWorker(noSecondGate).violations.some((v) => /previewing change without row\.land_approved_at/.test(v)), "a LAND gate that forgets the second approval is caught");
  const secondFromPlan = worker.replace("const answer = answerSince(card, previewShownAt(row));", "const answer = answerSince(card, row.plan_filed_at);");
  say(checkWorker(secondFromPlan).violations.some((v) => /preview email's time/.test(v)), "a second approval read against the plan's time (the first 'approved' counting twice) is caught");
  const previewLands = worker.replace('if (!by || (landReading?.kind !== "APPROVED" && !landsByIntent)) {', "if (false) {");
  say(checkWorker(previewLands).violations.some((v) => /without requiring the reply to read APPROVED/.test(v)), "a runner that lands on any reply after the preview is caught");
  const greenOverridesPreview = worker.replace("if (needsPreview(fresh) && !fresh.land_approved_at && !fresh.forced_by) {", "if (false) {");
  say(checkWorker(greenOverridesPreview).violations.some((v) => /stop a previewing change at the preview/.test(v)), "land-on-green overriding the preview is caught");
  const previewReader = { ...reader, readApprovalReply: (t) => (String(t).trim().toLowerCase() === "preview" ? { kind: "APPROVED" } : reader.readApprovalReply(t)) };
  say((await checkReader(previewReader)).violations.some((v) => /"preview"/.test(v)), "a reader that lets \"preview\" approve a landing is caught");
  const triggerLoose0220 = sql0220.replace("AND NEW.land_approved_at IS NULL", "");
  say(checkMigration0220(triggerLoose0220).violations.some((v) => /land_approved_at/.test(v)), "a 0220 trigger that no longer requires the second approval is caught");
  const forceAnywhere = worker.replace('if (landReading?.kind === "FORCED" && by) {', "if (landReading && by) {");
  say(checkWorker(forceAnywhere).violations.some((v) => /recordForce\(\) is called without a reading that read FORCED/.test(v)), "a runner that forces on any reply after the preview is caught");
  const gateNoForce = worker.replace("if (needsPreview(row) && !row.land_approved_at && !row.forced_by) return { parked: false", "if (needsPreview(row) && !row.land_approved_at) return { parked: false");
  say(checkWorker(gateNoForce).violations.some((v) => /BOTH ways past the preview/.test(v)), "a LAND gate that does not name the force is caught");
  const plainForces = { ...reader, readApprovalReply: (t) => (String(t).trim().toLowerCase() === "approved" ? { kind: "FORCED" } : reader.readApprovalReply(t)) };
  say((await checkReader(plainForces)).violations.some((v) => /plain "approved" as FORCED|"approved"\) reads FORCED/.test(v)), "a reader that lets plain \"approved\" force production is caught");
  const scriptNoSecond = script.replace(/if \(needsPreview && !job\?\.pr\?\.land_approved_at && !job\?\.pr\?\.forced_by\)[^\n]*\n/, "");
  say(checkScript(scriptNoSecond).violations.some((v) => /previewing job without land_approved_at/.test(v)), "a Mac gate that lands a previewing job without the second approval is caught");

  const noReading = worker.replace("const reading = intent.reading;", "const reading = { kind: \"APPROVED\" };");
  say(checkWorker(noReading).violations.some((v) => /without reading the reply|before it reads the reply/.test(v)), "a runner that approves without reading the reply is caught");
  const noRefusal = worker.replace(/if \((?:intent\.kind === "STOP"|planStop)\) \{[\s\S]*?\n    \}\n/, "");
  say(checkWorker(noRefusal).violations.some((v) => /no STOP branch/.test(v)), "a runner whose STOP branch is gone is caught");
  const keywordStopIgnored = worker.replace('const keywordPlan = intent.kind === "STOP" ? "stop"', 'const keywordPlan = false ? "stop"');
  say(checkWorker(keywordStopIgnored).violations.some((v) => /no STOP branch/.test(v)), "a runner whose stop no longer reads the keywords when there is no first read is caught");
  const noIntent = worker.replace("const intent: ReplyIntent = await readReplyIntent(env, { cardId: card.id, firmScope: card.firm_scope, text: answer, from: approver.email, where: JOB_REPLY }, readIntent);", "const intent: ReplyIntent = { kind: \"CONTINUE\", changes: null, question: null, reading: { kind: \"APPROVED\" }, source: \"KEYWORD\", reason: \"\", aiRunId: null };");
  say(checkWorker(noIntent).violations.some((v) => /without reading the reply's intent/.test(v)), "a runner that approves without reading the reply's intent is caught");
  const anybody = worker.replace("    if (!approver) {", "    if (false) {");
  say(checkWorker(anybody).violations.some((v) => /one of the two partners before/.test(v)), "a runner that lets anybody approve the plan is caught");
  const creditsTheAsker = worker.replace("=> approvingPartner(card.block_answered_by);", "=> approvingPartner(card.requested_by_email);");
  say(checkWorker(creditsTheAsker).violations.some((v) => /asker could be credited/.test(v)), "an approval credited to the asker instead of the partner who answered is caught");
  const oldPreviewLands = worker.replace("const answer = answerSince(card, previewShownAt(row));", "const answer = answerSince(card, row.preview_emailed_at);");
  say(checkWorker(oldPreviewLands).violations.length > 0, "an approval from before a rebuild was asked for is caught");
  const leakyReader = { ...reader, readApprovalReply: (t) => (String(t).trim().toLowerCase() === "no" ? { kind: "ANSWERS", text: t } : reader.readApprovalReply(t)) };
  say((await checkReader(leakyReader)).violations.some((v) => /"no"\) reads ANSWERS/.test(v)), "a reader that lets \"no\" through as answers is caught");

  const noApproval = worker.replace(/if \(!row\.plan_approved_at\) return \{ parked: false[^\n]*\n/, "");
  say(checkWorker(noApproval).violations.some((v) => /plan_approved_at/.test(v)), "Worker LAND branch without the approval check is caught");
  const noGreen = worker.replace(/if \(!row\.check_green_at \|\| row\.check_state !== "GREEN"\) return \{ parked: false[^\n]*\n/, "");
  say(checkWorker(noGreen).violations.some((v) => /check_green_at/.test(v)), "Worker LAND branch without the green check is caught");
  const landsRegardless = worker.replace("if (isOn(rules.land_on_green)) {", "if (true) {");
  say(checkWorker(landsRegardless).violations.some((v) => /land_on_green/.test(v)), "applyBuild ignoring the land_on_green rule is caught");

  const scriptNoGreen = script.replace(/if \(!job\?\.pr\?\.check_green_at \|\| job\.pr\.check_state !== "GREEN"\)[^\n]*\n/, "");
  say(checkScript(scriptNoGreen).violations.some((v) => /check_green_at|GREEN/.test(v)), "script gate without the green test is caught");
  const gateLate = script.replace("const gate = landGate(job);", "const gate = { ok: true };").replace(/return \{ phase, status: "ok", merge_sha: mergeSha,/, "landGate(job); return { phase, status: \"ok\", merge_sha: mergeSha,");
  say(checkScript(gateLate).violations.some((v) => /before landGate/.test(v)), "run() landing before the gate is caught");

  const triggerLoose = sql.replace("AND w.check_green_at IS NOT NULL", "");
  say(checkMigration(triggerLoose).violations.some((v) => /check_green_at/.test(v)), "a DONE trigger that no longer requires check_green_at is caught");
  const ruleOff = sql.replace("'land_on_green', 'Land on green', 'on', 1,", "'land_on_green', 'Land on green', 'off', 1,");
  say(checkMigration(ruleOff).violations.some((v) => /seeded ON/.test(v)), "land_on_green seeded OFF is caught");

  // 12 · several repos, all or nothing (0236).
  const parkNoParts = worker.replace("if (blocking.length) return { parked: false,", "if (false) return { parked: false,");
  say(checkSeveral(parkNoParts, script, sql0236).violations.some((v) => /any part is not green/.test(v)), "a Worker LAND gate that parks a multi-repo job with a red part is caught");
  const gateNoParts = script.replace("if (notGreen.length) return { ok: false,", "if (false) return { ok: false,");
  say(checkSeveral(worker, gateNoParts, sql0236).violations.some((v) => /EVERY part's PR/.test(v)), "a Mac gate that lands several repos without every part green is caught");
  const handEarly = script.replace("if (isSeveral(job)) return runSeveral(job, ctx);", "").replace("const phase = job.phase;\n", "const phase = job.phase;\n  if (isSeveral(job)) return runSeveral(job, ctx);\n");
  say(checkSeveral(worker, handEarly, sql0236).violations.some((v) => /before landGate/.test(v)), "run() handing a multi-repo LAND to runSeveral before the gate is caught");
  const noLive = script.replace("if (!live.ok) return", "if (false) void");
  say(checkSeveral(worker, noLive, sql0236).violations.some((v) => /live all-green gate/.test(v)), "runSeveral() landing without the live all-green refusal is caught");
  const liveLoose = script.replace('!s.merged && s.state !== "GREEN"', '!s.merged && s.state === "RED"');
  say(checkSeveral(worker, liveLoose, sql0236).violations.some((v) => /right now/.test(v)), "a live gate that lets a PENDING PR through is caught");
  const trigLoose = sql0236.replace("s.check_green_at IS NULL OR ", "");
  say(checkSeveral(worker, script, trigLoose).violations.some((v) => /every sibling part green/.test(v)), "a part trigger that no longer requires every sibling green is caught");
  const trigNoPreview = sql0236.replace(" OR w.land_approved_at IS NOT NULL", "");
  say(checkSeveral(worker, script, trigNoPreview).violations.some((v) => /second approval/.test(v)), "a part trigger that forgets the preview's second approval is caught");
  const noDone = sql0236.replace(/CREATE TRIGGER trg_web_property_change_done_needs_every_part[\s\S]*?END;/, "");
  say(checkSeveral(worker, script, noDone).violations.some((v) => /DONE while a part is unmerged/.test(v)), "a missing every-part DONE trigger is caught");

  const pdCaught = (patch, re, what) => say(checkPreviewDefault({ ...pd, ...patch }).violations.some((v) => re.test(v)), what);
  pdCaught({ worker: worker.replace("input.ask.force ?? null, 1)", "input.ask.force ?? null, input.ask.preview_first ? 1 : 0)") }, /not the literal 1/, "an opener that previews only on the request's phrase is caught");
  pdCaught({ worker: worker.replace("preview_only = MAX(web_property_change.preview_only, excluded.preview_only)", "preview_only = excluded.preview_only") }, /MAX\(old, new\)/, "an upsert that can clear the preview is caught");
  pdCaught({ sql0238: sql0238Fixture("WHERE merge_sha IS NULL", "WHERE phase = 'PLAN'") }, /unmerged/, "a 0238 that misses in-flight rows is caught");
  pdCaught({ sql0238: "" }, /0238 is missing/, "a missing 0238 is caught");
  pdCaught({ board: pd.board.replaceAll("wpc.preview_only AS site_preview_only", "wc.preview_first AS site_preview_only") }, /site_preview_only/, "a board that serves preview_first as the site gate is caught");
  pdCaught({ badge: pd.badge.replace("card.site_preview_only === 1", "card.preview_first === 1") }, /site_preview_only|preview_first/, "a badge that reads preview_first is caught");
  pdCaught({ badge: pd.badge.replace("if (card.kind !== WEB_PROPERTY_CHANGE_KIND) return null;", "") }, /limited to WEB_PROPERTY_CHANGE/, "a badge shown on every kind is caught");
  pdCaught({ desk: pd.desk.replace("{sitePreview.text}", "") }, /does not render sitePreviewBadge/, "a desk that never draws the badge is caught");
  pdCaught({ desk: pd.desk.replace("const previewOn = c.preview_first === 1;", "const previewOn = c.site_preview_only === 1;") }, /Show me first/, "a switch repointed at the site gate is caught");
  pdCaught({ desk: pd.desk.replace("body: { preview_first: next },", "body: { preview_first: next, preview_only: next },") }, /land bypass/, "a switch that writes preview_only is caught");

  const stCaught = (patch, re, what) => say(checkStaleApproval({ ...st, ...patch }).violations.some((v) => re.test(v)), what);
  stCaught({ worker: worker.replace("row.land_approved_at < row.preview_emailed_at) return { parked: false", "false) return { parked: false") }, /older than the latest preview/, "a Worker gate that lands a stale approval is caught");
  stCaught({ worker: worker.replace("if (row.publish_approved_at && (!row.check_green_at || row.check_green_at <= row.publish_approved_at)) return { parked: false", "if (false) return { parked: false") }, /no green build after it/, "a Worker gate that lands a publish with no rebuild is caught");
  stCaught({ script: script.replace("job.pr.land_approved_at < job.pr.preview_emailed_at) return { ok: false", "false) return { ok: false") }, /Mac's landGate\(\) does not refuse a landing approval older/, "a Mac gate that lands a stale approval is caught");
  stCaught({ sql0240: st.sql0240.replace("NEW.land_approved_at < NEW.preview_emailed_at", "0") }, /compare the landing approval/, "a trigger blind to stale approvals is caught");
  stCaught({ sql0240: "" }, /no trg_web_property_change_approval_binds_latest_preview/, "a missing 0240 trigger is caught");
  stCaught({ worker: worker.replace("if (r.kind === \"PUBLISH\") return \"PUBLISH\";", "if (r.kind === \"ANSWERS\") return \"PUBLISH\";") }, /rebuildIntentFor/, "a publish read from any answer is caught");
  stCaught({ worker: worker.replace("const wordRebuild = landReading?.kind === \"APPROVED\" || !fromPartner || !answer || !landReading ? null : rebuildIntentFor(answer, landReading);", "const wordRebuild = landReading?.kind === \"APPROVED\" || !answer || !landReading ? null : rebuildIntentFor(answer, landReading);") }, /somebody who is not a partner/, "a publish from a stranger is caught");
  stCaught({ worker: worker.replace("if (answer && fromPartner && replyRead && (landReading?.kind === \"ANSWERS\"", "if (answer && replyRead && (landReading?.kind === \"ANSWERS\"") }, /free-form reply's intent from somebody who is not a partner/, "a free-form landing from a stranger is caught");
  stCaught({ worker: worker.replace("if (wasPublish) Object.assign(patch, { land_approved_at: null, land_approved_by: null, publish_approved_at: null", "if (false) Object.assign(patch, { land_approved_at: null, land_approved_by: null, publish_approved_at: null") }, /applyUnchanged/, "a publish kept when nothing new arrived is caught");


  const ow = { sql0241: readSql(MIGRATION_0241), sql0329: readSql(MIGRATION_0329), deck: read(DECK), rules: await loadTs(OWNERSHIP), handOff: read(HAND_OFF), blocks: read(BLOCKS), thread: read(THREAD), sources: workerSources() };
  const owCaught = (patch, re, what) => say(checkOwnership({ ...ow, ...patch }).violations.some((v) => re.test(v)), what);
  say(checkOwnership(ow).violations.length === 0, "the shipped hand-off passes gate 15");
  owCaught({ sql0329: ow.sql0329.replace(/CREATE TRIGGER trg_web_property_change_land_approval_is_a_partner[\s\S]*?END;/, "") }, /no trg_web_property_change_land_approval_is_a_partner/, "a missing landing-approval trigger is caught");
  owCaught({ sql0329: ow.sql0329.replace("DROP TRIGGER IF EXISTS trg_web_property_change_land_approval_is_the_primary;", "") }, /leaves trg_web_property_change_land_approval_is_the_primary/, "the old primary-only trigger left in place is caught");
  owCaught({ sql0329: ow.sql0329.replaceAll("f.status = 'ACTIVE'", "1") }, /to be an active managing partner/, "a trigger that takes an inactive partner is caught");
  owCaught({ sql0241: ow.sql0241.replace(/CREATE TRIGGER IF NOT EXISTS trg_work_card_secondary_is_not_the_primary[\s\S]*?END;/, "") }, /secondary_is_not_the_primary/, "a missing secondary-is-not-primary trigger is caught");
  owCaught({ rules: { ...ow.rules, approvingPartner: () => ow.rules.approvingPartner(SEQUOIA_ADDR) } }, /does not take scooter/, "rules that make Scooter wait are caught");
  owCaught({ rules: { ...ow.rules, approvingPartner: (w) => ow.rules.approvingPartner(w) ?? ow.rules.approvingPartner(SEQUOIA_ADDR) } }, /could approve/, "rules that take a stranger's yes are caught");
  owCaught({ rules: { ...ow.rules, decideTakeBack: () => ({ ok: true }) } }, /decideTakeBack/, "rules that let anyone take a card back are caught");
  owCaught({ rules: { ...ow.rules, decideHandOff: () => ({ ok: true }) } }, /decideHandOff/, "rules that let anyone hand a card anywhere are caught");
  owCaught({ handOff: ow.handOff.replace("SET requested_by_email = ?2,", "SET preview_first = preview_first, ignored = ?2,") }, /does not move requested_by_email/, "a hand-off that leaves the requester guards with the ex-primary is caught");
  owCaught({ sources: { ...ow.sources, "src/worker/services/sneaky.ts": "await db.prepare(\"UPDATE work_card SET secondary_partner_email = ?2 WHERE id = ?1\")" } }, /sneaky\.ts writes secondary_partner_email/, "a second writer of the secondary is caught");
  owCaught({ blocks: ow.blocks.replace("answerBlock(ctx.env, cardId, ctx.identity.id,", "answerBlock(ctx.env, cardId, owner.id,") }, /record the signed-in person/, "a card button that answers in somebody else's name is caught");
  owCaught({ thread: ow.thread.replace("await answerBlock(env, cardRow.id, partner.firmUserId,", "await answerBlock(env, cardRow.id, asked.firmUserId,") }, /steerFromReply\(\) answers a block as somebody other/, "a reply credited to somebody who did not write it is caught");
  owCaught({ thread: ow.thread.replace('} else if (cardRow && partner && cardRow.state === "BLOCKED") {', '} else if (cardRow && cardRow.state === "BLOCKED") {') }, /steerFromReply\(\) answers a block as somebody other/, "a reply door that takes a stranger's yes is caught");
  owCaught({ deck: ow.deck.replace("if (waitingOn.length === 0 && !twice) return finishDeck(", "if (!twice) return finishDeck(") }, /fund deck no longer waits for BOTH/, "a fund deck finished on one yes is caught");
  owCaught({ deck: `${ow.deck}\nconst line = yourYesIsEnough(to);` }, /fund deck uses the one-yes/, "a fund deck told that one yes is enough is caught");
  const asksNothing = script.replace("run: async () => {", "run: () => sh(land, []), old: async () => {").replace("env: gated.env,", "env: process.env,");
  say(checkScript(asksNothing).violations.some((v) => /asked again at the merge/.test(v)), "a landing that never asks for the yes again at the merge is caught");

  const ln = read("src/worker/services/landNow.ts");
  const under = read("src/worker/services/partnerUnderstood.ts");
  say(checkLandNow(ln, under).violations.length === 0, "the shipped land-now passes");
  say(checkLandNow(ln.replace("if (input.unread) return chiefCard(", "if (input.unread) void chiefCard("), under).violations.length > 0, "a land-now that approves unread words is caught");
  say(checkLandNow(ln, under.replace("unread: true", "unread: false")).violations.length > 0, "a word-list path not marked unread is caught");

  if (failed > 0) process.exit(1);
  console.log("SELF-TEST PASSED: every planted defect above is caught; the shipped source passes.");
}

if (process.argv.includes("--self-test")) {
  await selfTest();
} else {
  const results = [checkWorker(read(WORKER)), checkLandNow(read("src/worker/services/landNow.ts"), read("src/worker/services/partnerUnderstood.ts")), checkScript(read(SCRIPT)), checkMigration(readSql(MIGRATION)), checkMigration0220(readSql(MIGRATION_0220)), await checkReader(await loadTs(READER)), checkDoor(read(DOOR), read(PARSER)), checkNotices(read(REPLY), readSql(MIGRATION_0221)), checkSeveral(read(WORKER), read(SCRIPT), readSql(MIGRATION_0236)), checkPreviewDefault({ worker: read(WORKER), sql0238: existsSync(MIGRATION_0238) ? readSql(MIGRATION_0238) : "", board: read(BOARD), desk: read(DESK), badge: read(BADGE) }), checkStaleApproval({ worker: read(WORKER), script: read(SCRIPT), sql0240: existsSync(MIGRATION_0240) ? readSql(MIGRATION_0240) : "" }), checkOwnership({ sql0241: existsSync(MIGRATION_0241) ? readSql(MIGRATION_0241) : "", sql0329: existsSync(MIGRATION_0329) ? readSql(MIGRATION_0329) : "", deck: read(DECK), rules: await loadTs(OWNERSHIP), handOff: read(HAND_OFF), blocks: read(BLOCKS), thread: read(THREAD), sources: workerSources() })];
  const examined = results.reduce((n, r) => n + r.examined, 0);
  const violations = results.flatMap((r) => r.violations);
  if (examined === 0) {
    console.error("NO-LAND-WITHOUT-APPROVAL SCAN FAILED — examined 0 gates. An empty loop reporting success is the defect this repo calls Rule 0.");
    process.exit(1);
  }
  if (violations.length > 0) {
    console.error("NO-LAND-WITHOUT-APPROVAL SCAN FAILED — something could land without a recorded approval and a recorded green:");
    for (const v of violations) console.error(`  ✗ ${v}`);
    process.exit(1);
  }
  console.log(`NO-LAND-WITHOUT-APPROVAL SCAN PASSED: ${examined} gates examined — the Worker refuses to park LAND, the Mac script refuses to run it, and the row refuses DONE, each without a recorded plan approval and a recorded green check; land_on_green is seeded ON; a reply starting with "no" never approves, "preview" never lands, a previewing change needs a second approval after the preview email OR a named force ("approved to production") — never neither — pre-approval comes only from the partner's own verified request, either managing partner gives any of them and nobody else does, a job over several repos lands every PR or none, every site change previews first with the desk showing that gate from its own column, an approval binds to the latest preview — a stale "approved" or a "publish" with no rebuild never lands — the yes is asked for again right before the merge, the partner who answered is the one on the record, and the fund deck still needs both.`);
}
