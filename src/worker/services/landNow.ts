/**
 * "LAND IT NOW" IS A TRACKED JOB (26 Dec 2026). A partner was told to reply "land the shut-off now", did, was told
 * "Got it", and nothing in the OS could land one change out of a larger pull request.
 *
 * A MODEL reads that he asked (`landNow` on the first read); only that reading ever approves anything. The job ends
 * where every site job ends: merged, the live check passed, then the confirmation email on his card.
 *   - one card waiting on a preview, all of it: the preview's own approval.
 *   - one part of it: its own card for Porter, a small pull request holding only that part, his yes on that one only.
 *   - anything that cannot be told apart, or no reader: a card for his chief of staff, which approves nothing.
 */
import type { Env } from "../env";
import { partnerByEmail, type Partner } from "../../shared/registry/partners";
import { WEB_PROPERTY_CHANGE_KIND } from "../../shared/work/localJobs";
import { pullFiles, pullRead } from "../effects/githubPullState";
import { systemIdentity } from "./dealIntake";
import { fileWorkCard } from "./workCards";
import { mergeCard, SCRIPT_ACTOR } from "./mergeCards";
import { answerBlock } from "./blocks";
import { chiefFor } from "./partnerUnderstood";
import { propertyNamed } from "./firstReadDecides";
import { loadRegistry } from "./webPropertyRegistry";
import { openWebPropertyChange, PORTER_ID, previewAskStands, previewSentByHand, readParts, readWebPropertyChange } from "./webPropertyChange";

export interface LandNowInput {
  /** Whose words these are, proven by mail authority or a signed-in press. Never taken from the words. */
  partnerEmail: string;
  /** His own words only, quoted history already cut. */
  words: string;
  /** The one part he named, or null when he means all of it. */
  part: string | null;
  /** The same reply twice is one job. */
  messageKey: string;
  cardId: string | null;
  /** The card was born from this very email, so it is folded into the job rather than worked twice. */
  freshCard?: boolean;
  /** The sites the model read him as meaning. With no reply on the preview's own card, only these tie his words to it. */
  sites?: readonly string[] | null;
  /** No model could read the email: it asks nothing and approves nothing, a chief reads it. */
  unread?: boolean;
}

export interface LandNowOutcome {
  kind: "whole" | "part" | "chief" | "merged" | "standing";
  cardId: string;
  folded: boolean;
  /** The larger job one part was cut out of; only set for a part. */
  partOf?: string;
}

const WORD_LIST = /\b(land|ship|publish|push)\b[^.!?\n]{0,80}\b(now|live)\b/i;
/** The fallback when no model answers. It only ever opens a chief's card. */
export const soundsLikeLandNow = (words: string): boolean => WORD_LIST.test(words);

const partKey = (part: string): string => part.toLowerCase().replace(/\s+/g, " ").replace(/^the /, "").replace(/[.!,]+$/, "").trim().slice(0, 120);
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

const note = (env: Env, cardId: string, line: string) =>
  env.WP_OS_DB.prepare(`UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000), updated_at = ${NOW} WHERE id = ?1`)
    .bind(cardId, line.slice(0, 600))
    .run();

interface Source {
  id: string;
  title: string;
  state: string;
  firm_scope: string;
  requested_by_email: string | null;
  phase: string;
  pr_url: string | null;
  land_approved_at: string | null;
}

const SOURCE_SQL = `SELECT w.id, w.title, w.state, w.firm_scope, w.requested_by_email, c.phase, c.pr_url, c.land_approved_at
   FROM web_property_change c JOIN work_card w ON w.id = c.work_card_id`;

/** A preview he was asked about, or work already on its way out. */
async function waitingOnHim(env: Env, s: Source): Promise<boolean> {
  if (s.phase === "LAND" || (await previewAskStands(env, s.id))) return true;
  const row = await readWebPropertyChange(env, s.id);
  return previewSentByHand(s.id, row?.check_green_at ?? null);
}

/** The card this is about: the one he replied on, else his ONE open card waiting on him. Two is never a guess. */
async function findSource(env: Env, partner: Partner, input: LandNowInput): Promise<{ source: Source | null; why: string }> {
  if (input.cardId && !input.freshCard) {
    const tied = await env.WP_OS_DB.prepare(`${SOURCE_SQL} WHERE w.id = ?1`).bind(input.cardId).first<Source>();
    if (tied) return { source: tied.pr_url && tied.state !== "CANCELLED" ? tied : null, why: tied.state === "CANCELLED" ? "that job was dropped" : "that job has no pull request yet" };
  }
  const all = (
    await env.WP_OS_DB.prepare(`${SOURCE_SQL} WHERE w.state NOT IN ('DONE','CANCELLED') AND w.merged_into_card_id IS NULL AND c.pr_url IS NOT NULL`).all<Source>()
  ).results ?? [];
  const waiting: Source[] = [];
  for (const s of all) {
    if (partnerByEmail(s.requested_by_email)?.firmUserId !== partner.firmUserId) continue;
    if (await waitingOnHim(env, s)) waiting.push(s);
  }
  /* One already on its way needs no word from him, so it never makes his word for another ambiguous. */
  const unsaid = waiting.filter((s) => !s.land_approved_at);
  const pick = unsaid.length ? unsaid : waiting;
  return pick.length === 1 ? { source: pick[0]!, why: "" } : { source: null, why: pick.length ? `${pick.length} of his previews are open` : "none of his previews is open" };
}

/** Folds the card born from this email into the job; a refusal is said on the job, never swallowed. */
async function fold(env: Env, input: LandNowInput, into: string): Promise<boolean> {
  if (!input.freshCard || !input.cardId || input.cardId === into) return false;
  const out = await mergeCard(env, { fromCardId: input.cardId, intoCardId: into, actor: SCRIPT_ACTOR, reason: "He asked for this to go live now." });
  if (!out.ok) await note(env, into, `His email opened its own card (${input.cardId}), which could not be folded in: ${out.reason}`);
  return out.ok;
}

async function chiefCard(env: Env, partner: Partner, input: LandNowInput, why: string, source: Source | null): Promise<LandNowOutcome> {
  const made = await fileWorkCard(env, systemIdentity(), {
    title: `Land now${input.unread ? "?" : ""} (${partner.firstName}, ${input.messageKey.slice(-8)}): work out what goes live`,
    description: `${input.unread ? `${partner.firstName}'s email has words like "publish" or "live" in it, and ${why}. Nothing was started.` : `${partner.firstName} asked for something to go live now. It was not started: ${why}.`}${source ? ` The job it looks to be about: ${source.id}.` : ""}\nHis words: ${input.words.slice(0, 2000)}`,
    owner_type: "AI",
    owner_id: chiefFor(input.partnerEmail),
    firm_scope: source?.firm_scope ?? "west-peek",
    next_action: input.unread
      ? "Read his email before doing anything: no model has. It may ask for nothing, or say not to publish. Land nothing unless his own words ask for it."
      : "He asked for this to go live now. Find what he means, get it there, and close this only when it is live and he has heard.",
  });
  const id = made.card.id;
  await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = ?2 WHERE id = ?1").bind(id, input.partnerEmail).run();
  return { kind: "chief", cardId: id, folded: await fold(env, input, id) };
}

async function approveWhole(env: Env, partner: Partner, input: LandNowInput, source: Source, tied: boolean): Promise<LandNowOutcome> {
  if (source.phase === "LAND" || source.land_approved_at) {
    await note(env, source.id, `${partner.firstName} asked again for it to go live now; it is already on its way.`);
    return { kind: "standing", cardId: source.id, folded: await fold(env, input, source.id) };
  }
  /* A reply on the card itself is that preview's own answer: its own reading approves it, so nothing is written here. */
  if (tied) return { kind: "whole", cardId: source.id, folded: false };
  await env.WP_OS_DB.prepare(`UPDATE web_property_change SET land_approved_at = ${NOW}, land_approved_by = ?2, updated_at = ${NOW} WHERE work_card_id = ?1`)
    .bind(source.id, partner.firmUserId)
    .run();
  const out = await answerBlock(env, source.id, partner.firmUserId, { action: "ANSWER", text: input.words.slice(0, 4000) });
  await note(env, source.id, out.ok ? `${partner.firstName} said to put it live now.` : `${partner.firstName} said to put it live now. The card did not take the answer: ${out.said}`);
  return { kind: "whole", cardId: source.id, folded: await fold(env, input, source.id) };
}

/** One part: its own small pull request, approved by his words. The larger one stays at its preview. */
async function openPart(env: Env, partner: Partner, input: LandNowInput, source: Source, part: string): Promise<LandNowOutcome> {
  const key = partKey(part);
  const open = await env.WP_OS_DB.prepare(
    `SELECT l.work_card_id AS id FROM work_card_land_now l JOIN work_card w ON w.id = l.work_card_id
      WHERE l.source_card_id = ?1 AND l.part_key = ?2 AND w.state != 'CANCELLED' LIMIT 1`,
  )
    .bind(source.id, key)
    .first<{ id: string }>();
  if (open) {
    await note(env, open.id, `${partner.firstName} asked for this part again.`);
    return { kind: "standing", cardId: open.id, partOf: source.id, folded: await fold(env, input, open.id) };
  }
  const row = (await readWebPropertyChange(env, source.id))!;
  const site = row.property_host ?? row.target_repo;
  const made = await fileWorkCard(env, systemIdentity(), {
    title: `Land now: ${part.slice(0, 80)} (${site})`,
    description: `${partner.firstName} said to put one part live now: ${part}. Only that part, out of ${source.pr_url} (card ${source.id}).\nHis words: ${input.words.slice(0, 2000)}`,
    owner_type: "AI",
    owner_id: PORTER_ID,
    firm_scope: source.firm_scope,
    next_action: "Open a pull request holding only that part; it goes live on his words, then he is told once the live check passes.",
  });
  const id = made.card.id;
  await env.WP_OS_DB.prepare("UPDATE work_card SET kind = ?2, requested_by_email = ?3 WHERE id = ?1").bind(id, WEB_PROPERTY_CHANGE_KIND, input.partnerEmail).run();
  await openWebPropertyChange(env, {
    cardId: id,
    firmScope: source.firm_scope,
    ask: {
      drive_folder_id: row.drive_folder_id,
      drive_folder_url: row.drive_folder_url,
      drive_file_url: null,
      property_host: row.property_host,
      target_repo: row.target_repo,
      site: null,
      ask: `Open a pull request holding only this part of ${source.pr_url}, and nothing else; start from main: ${part}. His words: ${input.words.slice(0, 2000)}`,
      pre_approval: input.words.slice(0, 500),
      force: null,
    },
  });
  await env.WP_OS_DB.prepare(`UPDATE web_property_change SET land_approved_at = ${NOW}, land_approved_by = ?2 WHERE work_card_id = ?1`).bind(id, partner.firmUserId).run();
  await note(env, source.id, `${partner.firstName} said to put only "${part.slice(0, 160)}" live now: card ${id} lands that part. The rest stays here, not live.`);
  return { kind: "part", cardId: id, partOf: source.id, folded: await fold(env, input, id) };
}

/** Did the model read him as meaning this job's site? A site we do not have, or none named, is no. */
async function namesSource(env: Env, input: LandNowInput, source: Source): Promise<boolean> {
  const row = await readWebPropertyChange(env, source.id);
  const registry = await loadRegistry(env);
  const hosts = String(row?.property_host ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  return (input.sites ?? []).some((site) => {
    const named = propertyNamed(site, registry);
    return Boolean(named && hosts.includes(named.host.toLowerCase()));
  });
}

async function route(env: Env, partner: Partner, input: LandNowInput): Promise<LandNowOutcome> {
  if (input.unread) return chiefCard(env, partner, input, "no model could read the email", null);
  const { source, why } = await findSource(env, partner, input);
  const tied = Boolean(source) && !input.freshCard && source!.id === input.cardId;
  const part = input.part?.trim() || null;
  if (!source) {
    /* A reply on a site job with nothing built yet, all of it: that job's own flow takes the words. */
    const own = input.cardId && !input.freshCard ? await readWebPropertyChange(env, input.cardId) : null;
    if (own && !own.pr_url && !part) return { kind: "whole", cardId: input.cardId!, folded: false };
    return chiefCard(env, partner, input, why, null);
  }
  /* His one open preview is not proof he meant it: "publish it now" on another card put an unrelated site live. */
  if (source.id !== input.cardId && source.phase !== "LAND" && !source.land_approved_at && !(await namesSource(env, input, source))) {
    return chiefCard(env, partner, input, "his words do not say which job, and one of his previews is open", source);
  }
  if (part && (await readParts(env, source.id)).length > 1) return chiefCard(env, partner, input, "that job spans several repos, so one part cannot be cut out of it by rule", source);
  if (part && (await pullRead(env.WP_OS_RUNNER_DISPATCH_TOKEN, source.pr_url!)).state === "MERGED") {
    /* Merged meanwhile: there is no part left to cut out. The job goes on to its live check as it stands. */
    await note(env, source.id, `${partner.firstName} asked for one part to go live now; its pull request is already merged, so there is nothing to cut out. The live check still has to say it is live.`);
    return { ...(await approveWhole(env, partner, input, source, tied)), kind: "merged" };
  }
  return part ? openPart(env, partner, input, source, part) : approveWhole(env, partner, input, source, tied);
}

export async function takeLandNow(env: Env, input: LandNowInput): Promise<LandNowOutcome | null> {
  const partner = partnerByEmail(input.partnerEmail);
  if (!partner || !input.words.trim()) return null;
  const claim = await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO work_card_land_now (message_key, asked_by) VALUES (?1, ?2)")
    .bind(input.messageKey, partner.firmUserId)
    .run();
  if (!claim.meta?.changes) return null;
  try {
    const out = await route(env, partner, input);
    await env.WP_OS_DB.prepare("UPDATE work_card_land_now SET work_card_id = ?2, source_card_id = ?3, part_key = ?4 WHERE message_key = ?1")
      .bind(input.messageKey, out.cardId, out.partOf ?? null, out.partOf && input.part ? partKey(input.part) : null)
      .run();
    /* The card the word list opened while no model could read this email is answered by the job. */
    const waited = input.unread
      ? null
      : await env.WP_OS_DB.prepare("SELECT work_card_id AS id FROM work_card_land_now WHERE message_key = ?1").bind(`unread:${input.messageKey}`).first<{ id: string | null }>();
    if (waited?.id && waited.id !== out.cardId) await mergeCard(env, { fromCardId: waited.id, intoCardId: out.cardId, actor: SCRIPT_ACTOR, reason: "The email was read after all." });
    return out;
  } catch (err) {
    /* A claim with no job would swallow the same reply for ever. */
    await env.WP_OS_DB.prepare("DELETE FROM work_card_land_now WHERE message_key = ?1").bind(input.messageKey).run();
    throw err;
  }
}

/** A model has now read the email and it asks for no landing: the chief's card the word list opened is folded away. */
export async function closeUnreadLandNow(env: Env, messageKey: string, intoCardId: string | null): Promise<void> {
  const waited = await env.WP_OS_DB.prepare(
    "SELECT w.id FROM work_card_land_now l JOIN work_card w ON w.id = l.work_card_id WHERE l.message_key = ?1 AND w.state NOT IN ('DONE','CANCELLED')",
  ).bind(`unread:${messageKey}`).first<{ id: string }>();
  if (!waited || waited.id === intoCardId) return;
  const why = "The email was read after all: it asks for nothing to go live.";
  const out = intoCardId ? await mergeCard(env, { fromCardId: waited.id, intoCardId, actor: SCRIPT_ACTOR, reason: why }) : null;
  // Where it cannot be folded in, the instruction still must not stand.
  if (!out?.ok) {
    await env.WP_OS_DB.prepare(`UPDATE work_card SET state = 'CANCELLED', next_action = ?2, updated_at = ${NOW} WHERE id = ?1 AND state NOT IN ('DONE','CANCELLED')`).bind(waited.id, why).run();
    await note(env, waited.id, why);
  }
}

export async function isLandNow(env: Env, cardId: string): Promise<boolean> {
  return Boolean(await env.WP_OS_DB.prepare("SELECT 1 AS x FROM work_card_land_now WHERE work_card_id = ?1 LIMIT 1").bind(cardId).first());
}

/**
 * HIS YES WAS FOR ONE PART. A part card whose pull request is not visibly narrower than the one it came from (or cannot
 * be read) loses that yes and asks him with an ordinary preview. True when the yes was taken back.
 */
export async function holdWidePart(env: Env, cardId: string, prUrl: string): Promise<boolean> {
  const link = await env.WP_OS_DB.prepare(
    `SELECT c.pr_url AS source_pr FROM work_card_land_now l JOIN web_property_change c ON c.work_card_id = l.source_card_id
      WHERE l.work_card_id = ?1 AND l.part_key IS NOT NULL LIMIT 1`,
  )
    .bind(cardId)
    .first<{ source_pr: string | null }>();
  if (!link) return false;
  const token = env.WP_OS_RUNNER_DISPATCH_TOKEN;
  const [mine, theirs] = link.source_pr && link.source_pr !== prUrl ? await Promise.all([pullFiles(token, prUrl), pullFiles(token, link.source_pr)]) : [null, null];
  const narrower = Boolean(mine && theirs && mine.files.length > 0 && mine.files.every((f) => theirs.files.includes(f)) && mine.lines < theirs.lines);
  if (narrower) return false;
  await env.WP_OS_DB.prepare("UPDATE web_property_change SET land_approved_at = NULL, land_approved_by = NULL WHERE work_card_id = ?1").bind(cardId).run();
  await note(env, cardId, "This pull request could not be shown to hold only the part asked for, so it does not go live on those words: the preview asks first.");
  return true;
}
