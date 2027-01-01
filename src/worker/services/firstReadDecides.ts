import type { Env } from "../env";
import { appendEvent } from "../events";
import { chiefFirstRead, firstReadDecision, type FirstReadDecision, type SeatRead } from "./partnerUnderstood";
import { propertiesIn, sitesListFor, type WebProperty } from "../../shared/intake/webPropertyChange";
import { readStructured, structuredOutput } from "../ai/structuredOutput";
import { loadRegistry } from "./webPropertyRegistry";
import { z } from "zod/v4";
import { sentencesOf, vetoOf } from "../../shared/text/wholeSentence";

/**
 * "HEY PORTER!" IS NOT A HAND-OFF (16 Dec 2026, wc_540eb071). Scooter opened two replies to Porter's own card with
 * "Hey Porter!"; the first read returned handOffTo "Porter", and Scooter got "not handed off" emails twice. Handing
 * a card to the employee who already owns it changes nothing, so it is no hand-off at all: structure (the card's
 * owner), never a word list. Any other name still goes through the ownership path as before.
 */
export function namesItsOwnOwner(handOffTo: string, ownerId: string | null | undefined): boolean {
  const named = handOffTo.trim().toLowerCase().replace(/^@/, "");
  return Boolean(ownerId) && /^aie_/.test(ownerId!) && named.length > 0 && (ownerId === named || ownerId === `aie_${named}` || ownerId === `aie_${named.split(/\s+/)[0]}`);
}

/**
 * THE FIRST READ DECIDES (owner ruling, 19 Nov 2026). Claude's first read of a partner email (partnerUnderstood.ts,
 * its `DECISION:` line) is the authority for what moves a Porter job: land, rebuild, which site, a hand-off refusal,
 * plan approval. The keyword rules are the last-resort fallback, used only when no first read exists once the
 * ten-minute wait the OS already keeps for it (FIRST_READ_WAIT_MINUTES, `claimNextCard`) has passed. The keywords had
 * been overruling it, and the partner tail patched them one phrase at a time (#531, #542, #546).
 *
 * No new queue: the reply is filed by the door as before, and the runner reads the decision when it reaches the card.
 */
export type FirstRead =
  | { state: "READ"; decision: FirstReadDecision; messageId: string }
  /** No email to read (a button on the card), or its read settled without a decision, or the ten minutes passed. */
  | { state: "ABSENT"; messageId: string | null };

/** How far past the moment a reply answered the card its message may have been stored (the door links it after). */
const LINK_SLACK_MS = 2 * 60_000;

/**
 * The first read of the authenticated partner email behind a reply on this card (or the card it was handed on from):
 * the newest one received after `after` and no later than `until` (+ the door's slack). `from` is the partner whose reply
 * is being decided: either may answer a card (13 Dec 2026), so the other one's mail beside it, however new, never
 * decides his. Never throws.
 *
 * THE WAIT IS THE SWEEP'S, ALREADY (`claimNextCard`, 15 Nov 2026): a card with a partner email from the last
 * FIRST_READ_WAIT_MINUTES whose first read has not settled is not started at all. So by the time a runner reads this,
 * the first read is in, settled without a decision (no reader was there), or ten minutes late: the keywords' turn.
 */
export async function firstReadOf(env: Env, cardId: string, opts: { after?: string | null; until?: string | null; from?: string | null } = {}): Promise<FirstRead> {
  const until = opts.until ? new Date(Date.parse(opts.until) + LINK_SLACK_MS).toISOString() : null;
  let row: { id: string } | null = null;
  try {
    row = await env.WP_OS_DB.prepare(
      `SELECT m.id FROM inbound_message m
        WHERE m.work_card_id IN (?1, COALESCE((SELECT assigned_from_card_id FROM work_card WHERE id = ?1), ?1))
          AND json_extract(m.mail_authority_json, '$.partner') IS NOT NULL
          AND (?2 IS NULL OR m.received_at > ?2)
          AND (?3 IS NULL OR m.received_at <= ?3)
          AND (?4 IS NULL OR lower(json_extract(m.mail_authority_json, '$.partner')) = ?4)
          -- Words written to somebody else, with this system copied, are nobody's reply to a card.
          AND json_extract(m.mail_authority_json, '$.copied_to') IS NULL
        ORDER BY m.received_at DESC LIMIT 1`,
    )
      .bind(cardId, opts.after ?? null, until, opts.from?.trim().toLowerCase() ?? null)
      .first<{ id: string }>();
  } catch {
    row = null;
  }
  if (!row) return { state: "ABSENT", messageId: null };
  const decision = await firstReadDecision(env, row.id).catch(() => null);
  return decision ? { state: "READ", decision, messageId: row.id } : { state: "ABSENT", messageId: row.id };
}

/**
 * The decision on the record, every time one is taken: what the first read said, or (only when no first read is in)
 * what the word lists said, and which one acted. The word lists are never run beside a first read (22 Nov 2026): a
 * caller passes `keyword: null` when the first read decided, and the line says the first read alone. Returns the line
 * for the card's findings.
 */
export async function logDecision(
  env: Env,
  card: { id: string; firm_scope: string },
  input: { what: string; read: FirstRead; firstRead: string | null; keyword: string | null; by?: "FIRST_READ" | "READ_AGAIN" | "KEYWORD" },
): Promise<string> {
  const used = input.by ?? (input.read.state === "READ" ? "FIRST_READ" : "KEYWORD");
  const line =
    used === "READ_AGAIN"
      ? `Second read decides ${input.what}: ${input.firstRead} (the first read left it open).`
      : used === "FIRST_READ"
      ? input.keyword === null || input.firstRead === input.keyword
        ? `First read decides ${input.what}: ${input.firstRead}.`
        : `First read decides ${input.what}: ${input.firstRead}; the reply reader read ${input.keyword} and was overruled.`
      : `no model answered: keyword fallback (${input.what}: ${input.keyword ?? "nothing"}).`;
  await appendEvent(env, {
    eventType: "partner_reply.first_read_decides",
    actorType: "system",
    actorId: "first_read",
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { what: input.what, used, first_read: input.firstRead, keyword: input.keyword, inbound_message_id: input.read.messageId },
  }).catch(() => undefined);
  if (used === "KEYWORD") console.log(`card ${card.id}: ${line}`);
  return line;
}

const PLAN_READ_EVENT = "partner_reply.plan_read";
export const PLAN_READ_OUTPUT = structuredOutput(
  "plan_read",
  z.object({
    waitForHim: z.boolean().describe("true only when he asks to see, confirm or approve the plan, or to be asked questions, before anything is built"),
    sites: z.array(z.string()).describe("the address, exactly as listed, of every listed site he asks to change"),
  }),
);
export type PlanRead = z.infer<typeof PLAN_READ_OUTPUT.schema>;

/**
 * THE PLAN'S SECOND READ (25 Dec 2026, stuck cards D9). When the first read leaves the plan wait or the sites open,
 * the model reads the request again, with the registered sites shown, before any keyword: a request naming two sites
 * had been planned on one. One answer per inbound message, kept as an event. `read: null` only looks it up.
 * Null when no model has answered; the caller's keyword then decides and says so. Never throws.
 */
export async function planReadAgain(
  env: Env,
  card: { id: string; firm_scope: string },
  input: { messageId: string | null; text: string; read: SeatRead | null },
): Promise<PlanRead | null> {
  try {
    const rows = await env.WP_OS_DB.prepare("SELECT payload_json FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = ?2")
      .bind(card.id, PLAN_READ_EVENT)
      .all<{ payload_json: string }>();
    for (const row of rows.results ?? []) {
      const kept = JSON.parse(row.payload_json) as PlanRead & { inbound_message_id: string | null };
      if (kept.inbound_message_id === input.messageId) return { waitForHim: kept.waitForHim, sites: kept.sites };
    }
    if (!input.read) return null;
    const prompt = [
      "A partner asked the firm for website work. Answer from his words only.",
      "waitForHim: true only when he asks to see, confirm or approve the plan, or to be asked questions, before anything is built. false otherwise.",
      "sites: the address of every site in THE SITES that he asks to change, exactly as listed. Two asked about are two entries. Never one that is only a link, a signature, an example or something to copy from.",
      "",
      "THE SITES:",
      sitesListFor(await loadRegistry(env)),
      "",
      "HIS REQUEST:",
      input.text.slice(0, 6000),
    ].join("\n");
    const out = await input.read(env, { prompt, firmScope: card.firm_scope, employeeId: null, purpose: "the plan's second read: does it wait for him, and which sites", output: PLAN_READ_OUTPUT });
    const answer = out.ok ? readStructured(PLAN_READ_OUTPUT, out.text) : null;
    if (!answer) return null;
    await appendEvent(env, { eventType: PLAN_READ_EVENT, actorType: "system", actorId: "first_read", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { ...answer, inbound_message_id: input.messageId } });
    return answer;
  } catch (err) {
    console.error(`card ${card.id}: the plan's second read failed`, err);
    return null;
  }
}

/** The default second reader: the chief of staff's model, as the first read. */
export const PLAN_READER: SeatRead = (env, input) => chiefFirstRead(env, input);

/** The registered property the first read named: its host, an alias or its repo exactly, else the one property its words name. */
export function propertyNamed(named: string | null | undefined, registry: readonly WebProperty[]): WebProperty | null {
  const said = String(named ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!said) return null;
  const exact = registry.find((p) => p.host.toLowerCase() === said || p.repo.toLowerCase() === said || (p.aliases ?? []).some((a) => a.toLowerCase() === said));
  if (exact) return exact;
  const found = propertiesIn(String(named), registry);
  return found.length === 1 ? found[0]! : null;
}

// ── WHAT HIS REPLY SAYS ABOUT THE CARD ITSELF (owner ruling, 19 Nov 2026; built 20 Nov 2026) ─────────────────────────

/** One part of the first read: READ when the decision carries that field, else ABSENT (an older read, or none at all). */
function partOf(read: FirstRead, has: boolean): FirstRead {
  return read.state === "READ" && has ? read : { state: "ABSENT", messageId: read.messageId };
}

/**
 * HAND-OFF, TAKE-BACK, CC AND "BACK ON <DAY>", DECIDED BY THE FIRST READ.
 *
 * These used to be read by keywords at the reply door (emailThread.ts), the moment his email arrived, and the partner
 * tail patched them one phrase at a time ("I don't think Scooter will take it from here" handed the card off). The
 * door now only files the reply; this runs when the first read of that reply is in (partnerUnderstood.ts, right after
 * the brief is saved), so the sweep's wait (`claimNextCard`) already holds the card until it has. Each part follows the
 * first read's DECISION; a part the read did not give (no reader answered within the ten minutes, or an older read)
 * falls back to the keywords, judged by whole sentences (wholeSentence.ts) and logged "no model answered: keyword
 * fallback". Both readings go on the event spine for every part either one mentions.
 *
 * Only a reply on a card's own thread (a `work_steer` row for the message: what the door filed) is read here; a card a
 * developer has taken over is left alone, as at the door. A hand-off or take-back is never the answer to the card's
 * question: when this reply had answered its block, the block is put back before the card changes hands, so it waits
 * on the new primary. Never throws past its own logging.
 */
export async function decideReplyWords(
  env: Env,
  input: { inboundId: string; messageId: string | null; receivedAt: string; decision: FirstReadDecision | null },
): Promise<void> {
  if (!input.messageId) return;
  const steer = await env.WP_OS_DB.prepare(
    "SELECT from_card_id, said_by, body, thread_token FROM work_steer WHERE message_id = ?1 AND from_card_id IS NOT NULL ORDER BY created_at LIMIT 1",
  )
    .bind(input.messageId)
    .first<{ from_card_id: string; said_by: string; body: string; thread_token: string | null }>();
  if (!steer) return;
  const card = await env.WP_OS_DB.prepare(
    "SELECT id, firm_scope, state, owner_id, requested_by_email, secondary_partner_email, held_reason, block_answered_at, block_answered_by FROM work_card WHERE id = ?1",
  )
    .bind(steer.from_card_id)
    .first<{ id: string; firm_scope: string; state: string; owner_id: string | null; requested_by_email: string | null; secondary_partner_email: string | null; held_reason: string | null; block_answered_at: string | null; block_answered_by: string | null }>();
  const { partnerByEmail, partnerFor } = await import("../../shared/registry/partners");
  const partner = partnerByEmail(steer.said_by);
  const { isTakenOver } = await import("../../shared/work/takeover");
  if (!card || !partner || isTakenOver(card.held_reason)) return;
  const words = steer.body;
  const read: FirstRead = input.decision ? { state: "READ", decision: input.decision, messageId: input.inboundId } : { state: "ABSENT", messageId: input.inboundId };
  const d = input.decision;
  const trail = async (line: string) => {
    await env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000) WHERE id = ?1").bind(card.id, line.slice(0, 600)).run();
  };

  // CC (0239): the partners he asked to copy on the finished email.
  const { ccAsksIn } = await import("../../shared/work/ccPartners");
  const ccRead = partOf(read, Array.isArray(d?.cc));
  // The word lists run only when the first read gave no cc field.
  const ccKeyword = ccRead.state === "READ" ? null : ccAsksIn(words);
  const cc = ccRead.state === "READ" ? d!.cc! : ccKeyword!;
  if (cc.length) {
    await logDecision(env, card, { what: "the cc", read: ccRead, firstRead: ccRead.state === "READ" ? cc.join(", ") : null, keyword: ccKeyword ? ccKeyword.join(", ") : null });
    if (cc.length) await (await import("./ccPartners")).recordCc(env, card.id, cc, partner.email);
  }

  // BACK ON <DAY> (0302): the partner who asked says when to expect him, so nothing reminds him before then.
  if ((card.requested_by_email ?? "").trim().toLowerCase() === partner.email) {
    const { backByDay, partnerBackIn } = await import("../../shared/work/partnerBackBy");
    const at = new Date(Date.parse(input.receivedAt) || Date.now());
    const backRead = partOf(read, d?.backBy !== undefined);
    const keyword = backRead.state === "READ" ? undefined : partnerBackIn(words, at);
    const back = backRead.state === "READ" ? (d!.backBy ? backByDay(d!.backBy, words.split("\n")[0] ?? words, at) : null) : keyword!;
    if (back) {
      await logDecision(env, card, { what: "when he is back", read: backRead, firstRead: backRead.state === "READ" ? back.back_at : null, keyword: keyword === undefined ? null : back.back_at });
      if (back) await (await import("./blocks")).recordPartnerBack(env, card.id, back, partner.firstName);
    }
  }

  // HAND-OFF AND TAKE-BACK (0241).
  const { ownershipIntentIn } = await import("../../shared/work/partnerOwnership");
  const handOff = await import("./handOff");
  const ownRead = read;
  // The word lists run only when no first read is in.
  const keywordIntent = ownRead.state === "READ" ? null : ownershipIntentIn(words, partner.email);
  const said = (i: ReturnType<typeof ownershipIntentIn>): string =>
    !i ? "no hand-off" : i.kind === "TAKE_BACK" ? "take back" : i.kind === "HAND_OFF" ? `hand to ${i.to?.firstName ?? i.named}` : `unsure: ${i.to.firstName}?`;
  let readIntent: ReturnType<typeof ownershipIntentIn> = null;
  if (d?.takeBack) readIntent = { kind: "TAKE_BACK" };
  else if (d?.handOffTo && !namesItsOwnOwner(d.handOffTo, card.owner_id)) {
    const to = partnerFor(d.handOffTo);
    readIntent = { kind: "HAND_OFF", to, named: to ? to.firstName : d.handOffTo };
    // ANCHORED TO HIS WORDS (replay of #556 on main, 20 Nov): a hand-off only acts at once when the sentence naming that
    // partner stands as said. "If I'm not back by Friday, hand this to Scooter" (a condition), a negation or a report
    // turns the read into Porter's one question ("Did you mean hand this card to Scooter?"), never a hand-off now.
    if (to && sentencesOf(words).some((s) => new RegExp(`\\b(?:${to.firstName}|${to.email.replace(/[.]/g, "\\.")})\\b`, "i").test(s.text) && (vetoOf(s.text, null, ["CONDITIONS", "NEGATES", "REPORTS"]) !== null))) {
      readIntent = { kind: "UNSURE_HAND_OFF", to };
    }
  }
  const intent = ownRead.state === "READ" ? readIntent : keywordIntent;
  if (readIntent || keywordIntent) {
    const line = await logDecision(env, card, { what: "the hand-off", read: ownRead, firstRead: ownRead.state === "READ" ? said(readIntent) : null, keyword: ownRead.state === "READ" ? null : said(keywordIntent) });
    await trail(line);
  }
  const answeredByThis = Boolean(card.block_answered_at) && ["OPEN", "IN_PROGRESS"].includes(card.state) && card.block_answered_by === partner.firmUserId && Date.parse(card.block_answered_at!) >= Date.parse(input.receivedAt) - 2 * 60_000;
  const owned = await handOff.ownershipFromWords(env, {
    cardId: card.id,
    writer: partner.email,
    text: words,
    via: "REPLY",
    ackOnThread: steer.thread_token,
    // His answer to Porter's own "Did you mean…?" is THIS read's field (one read per email); no read → unsure, it stands.
    answer: read.state === "READ" ? (d?.handOffAnswer ?? null) : null,
    intent: read.state === "READ" ? intent : undefined,
    beforeActing: async () => {
      if (answeredByThis) await (await import("./blocks")).restoreBlock(env, card.id, "his reply was about who owns the card, not the answer to its question");
    },
  });
  if (owned && !owned.ok) {
    await handOff.tellPartner(env, { kind: "request_result", cardId: card.id, to: partner, label: "Not changed", line: owned.reason ?? "Not changed.", subjectTail: "not handed off", onThread: steer.thread_token });
    return;
  }
}

// ── A REPLY THAT BELONGS TO ANOTHER OF HIS JOBS (1 Dec 2026, #621) ─────────────────────────────────────────────────────

/** One of the partner's other open jobs, as the first read is shown it. */
export interface OtherJob {
  id: string;
  title: string;
  state: string;
  preview: string | null;
}

const OTHER_JOBS_MAX = 8;

/**
 * HIS OTHER OPEN JOBS: the cards an employee is working for this partner (he asked, or is the second partner on it),
 * not finished, not merged away, newest first, excluding this one. The first read is shown these only when his email is
 * a reply on a card's thread (a `work_steer` row for the message on that card), so it can say which part is for which.
 * Never throws.
 */
export async function otherOpenJobs(env: Env, cardId: string, partnerEmail: string): Promise<OtherJob[]> {
  try {
    const rows = await env.WP_OS_DB.prepare(
      `SELECT id, title, state, block_needed FROM work_card
        WHERE id != ?1 AND owner_type = 'AI' AND state IN ('OPEN', 'IN_PROGRESS', 'BLOCKED') AND merged_into_card_id IS NULL
          AND (lower(requested_by_email) = ?2 OR lower(secondary_partner_email) = ?2)
        ORDER BY updated_at DESC LIMIT ?3`,
    )
      .bind(cardId, partnerEmail.trim().toLowerCase(), OTHER_JOBS_MAX)
      .all<{ id: string; title: string; state: string; block_needed: string | null }>();
    return (rows.results ?? []).map((r) => ({ id: r.id, title: r.title.slice(0, 160), state: r.state, preview: /https:\/\/[^\s·]+\.pages\.dev/.exec(r.block_needed ?? "")?.[0] ?? null }));
  } catch {
    return [];
  }
}

/** The lines the first read is given about his other open jobs (empty when there are none). */
export function otherJobsText(jobs: readonly OtherJob[], thisTitle: string): string {
  if (!jobs.length) return "";
  return [
    `THIS CARD: "${thisTitle.slice(0, 160)}". HIS OTHER OPEN JOBS (give elsewhere for any part of his email that is about one of these instead):`,
    ...jobs.map((j) => `- ${j.id}: "${j.title}"${j.preview ? ` (its preview: ${j.preview})` : ""}`),
  ].join("\n");
}

/**
 * SEND EACH PART WHERE IT BELONGS. The door filed his reply on the thread's card; when the first read says a part of it
 * is about another of his open jobs, that part is given to that job the way the door would have: the answer to its
 * question when it is BLOCKED on him (`answerBlock`, so the sweep resumes it with his words), otherwise a note its loop
 * reads, plus a steer for that card. When NOTHING in the email was about the thread's card (`aboutThisCard: false`),
 * the email itself moves: the stored message, its first read and the steer point at the job it is for (so that job's
 * first read decides it and the thread's card never builds it), the thread card's block is put back when this reply had
 * answered it, and the thread card gets a note that it is not its work. Only his own open jobs are accepted (the list he
 * was read against, re-read now); a job a developer has taken over gets a note and nothing more. Returns the job the
 * whole email moved to, or null. Never throws past its own logging.
 */
export async function sendPartsWhereTheyBelong(
  env: Env,
  input: { inboundId: string; messageId: string | null; receivedAt: string; decision: FirstReadDecision | null },
): Promise<string | null> {
  const parts = input.decision?.elsewhere ?? [];
  if (!parts.length || !input.messageId) return null;
  const steer = await env.WP_OS_DB.prepare(
    "SELECT id, from_card_id, said_by, body, card_kind, thread_token, firm_scope FROM work_steer WHERE message_id = ?1 AND from_card_id IS NOT NULL ORDER BY created_at LIMIT 1",
  )
    .bind(input.messageId)
    .first<{ id: string; from_card_id: string; said_by: string; body: string; card_kind: string; thread_token: string | null; firm_scope: string }>();
  if (!steer) return null;
  const { partnerByEmail } = await import("../../shared/registry/partners");
  const { isTakenOver } = await import("../../shared/work/takeover");
  const partner = partnerByEmail(steer.said_by);
  if (!partner) return null;
  const from = await env.WP_OS_DB.prepare("SELECT id, title, state, held_reason, block_answered_at, block_answered_by FROM work_card WHERE id = ?1")
    .bind(steer.from_card_id)
    .first<{ id: string; title: string; state: string; held_reason: string | null; block_answered_at: string | null; block_answered_by: string | null }>();
  if (!from || isTakenOver(from.held_reason)) return null;
  const mine = new Map((await otherOpenJobs(env, from.id, partner.email)).map((j) => [j.id, j]));
  const valid = parts.filter((p) => mine.has(p.card) && p.card !== from.id);
  if (!valid.length) return null;
  const whole = input.decision?.aboutThisCard === false;
  const { answerBlock, restoreBlock } = await import("./blocks");
  const note = (cardId: string, body: string) =>
    env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(`wcn_${crypto.randomUUID()}`, cardId, partner.firmUserId, body.slice(0, 8000), steer.firm_scope)
      .run();
  const trail = (cardId: string, line: string) =>
    env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000) WHERE id = ?1").bind(cardId, line.slice(0, 600)).run();

  // The thread card first: a block this reply answered is put back before anything else moves.
  if (whole) {
    const answeredByThis = Boolean(from.block_answered_at) && ["OPEN", "IN_PROGRESS"].includes(from.state) && from.block_answered_by === partner.firmUserId && Date.parse(from.block_answered_at!) >= Date.parse(input.receivedAt) - 2 * 60_000;
    if (answeredByThis) await restoreBlock(env, from.id, "his reply was for another of his jobs, not the answer to this card's question");
  }

  for (const part of valid) {
    const to = mine.get(part.card)!;
    const target = await env.WP_OS_DB.prepare("SELECT state, held_reason, kind FROM work_card WHERE id = ?1").bind(to.id).first<{ state: string; held_reason: string | null; kind: string | null }>();
    if (!target) continue;
    const words = whole && valid.length === 1 ? steer.body : part.words;
    if (whole && part === valid[0]) {
      await env.WP_OS_DB.prepare("UPDATE work_steer SET from_card_id = ?2, card_kind = COALESCE(?3, card_kind) WHERE id = ?1").bind(steer.id, to.id, target.kind).run();
      await env.WP_OS_DB.prepare("UPDATE inbound_message SET work_card_id = ?2 WHERE id = ?1").bind(input.inboundId, to.id).run();
      await env.WP_OS_DB.prepare("UPDATE partner_understood SET work_card_id = ?2 WHERE inbound_message_id = ?1").bind(input.inboundId, to.id).run();
    } else {
      await env.WP_OS_DB.prepare(
        "INSERT OR IGNORE INTO work_steer (id, card_kind, from_card_id, said_by, body, thread_token, firm_scope, message_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
      )
        .bind(`wst_${crypto.randomUUID()}`, target.kind ?? steer.card_kind, to.id, steer.said_by, words, steer.thread_token, steer.firm_scope, input.messageId)
        .run();
    }
    let how: string;
    if (isTakenOver(target.held_reason)) {
      await note(to.id, words);
      how = "filed as a note (a developer has this card)";
    } else if (target.state === "BLOCKED") {
      const out = await answerBlock(env, to.id, partner.firmUserId, { action: "ANSWER", text: words });
      how = out.ok ? "answered its question, so it resumes" : `filed as a note (${out.said})`;
      if (!out.ok) await note(to.id, words);
    } else {
      await note(to.id, `${partner.firstName} asked, in a reply on another job's thread: ${words}`);
      how = "filed as a note its next run reads";
    }
    await trail(to.id, `${partner.firstName}'s reply on the thread of "${from.title.slice(0, 80)}" was for this job: ${how}.`);
    await appendEvent(env, {
      eventType: "partner_reply.sent_where_it_belongs",
      actorType: "system",
      actorId: "first_read",
      objectType: "work_card",
      objectId: to.id,
      firmScope: steer.firm_scope,
      payload: { from_card_id: from.id, whole, inbound_message_id: input.inboundId, how, words: words.slice(0, 300) },
    }).catch(() => undefined);
  }
  const names = valid.map((p) => `"${mine.get(p.card)!.title.slice(0, 80)}" (${p.card})`).join(", ");
  await note(
    from.id,
    whole
      ? `NOT THIS JOB: ${partner.firstName}'s reply on this thread was for ${names}, and it was moved there. Do not build it here, and do not report it as done or not done on this job.`
      : `PART OF ${partner.firstName.toUpperCase()}'S REPLY IS NOT THIS JOB: ${valid.map((p) => `"${p.words.slice(0, 300)}" is for ${mine.get(p.card)!.title.slice(0, 80)} (${p.card})`).join("; ")}. It was moved there; do not build it here or report on it in this job.`,
  );
  await trail(from.id, whole ? `${partner.firstName}'s reply was for ${names}; moved there.` : `Part of ${partner.firstName}'s reply was for ${names}; moved there.`);
  return whole ? valid[0]!.card : null;
}
