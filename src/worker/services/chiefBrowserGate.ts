/**
 * A CHIEF'S PUBLISH, SUBMIT OR SIGN IN THE BROWSER GOES THROUGH THE SAME OUTGOING GATE AS ITS MAIL (her words,
 * 25 Dec 2026: "i wnat my full agnts to be albe to publish and send"). A social post is one of these.
 *
 *  - Nothing holds it: it goes, with no tap.
 *  - First of its kind, or auto-send off: one partner taps once.
 *  - Money, a lock-in, signing terms or the fund deck (or the check could not read it): BOTH partners tap.
 *  - About an LP or a brokerage: Sequoia taps.
 *
 * `words` is what the page itself holds (read by the browser from the form, never the chief's description of it). A
 * yes covers exactly those words on exactly that control: change either and it is asked again.
 */
import type { Env } from "../env";
import { PARTNERS } from "../../shared/registry/partners";
import { committedLpNamedIn } from "../../shared/ai/contentClass";
import { committedLps } from "../ai/committedLps";
import { appendEvent } from "../events";
import { HOME_FIRM_SCOPE } from "./authorize";
import { kindApproved, readOutbound, UNREAD } from "./outboundGate";
import { autoSendOn, whyTap } from "./chiefReplies";
import { actionHash, canonical, requestChiefApproval, useChiefApproval, type ApprovalKind } from "./chiefApprovals";

/** The browser effects that go out into the world. Everything else keeps its own tap, and paying is never done. */
export const OUTWARD_STEPS = { send: "submit", post: "publish", accept_terms: "sign" } as const;
export type OutwardKind = keyof typeof OUTWARD_STEPS;

/** A partner is shown the whole action, and an approval stores 12,000 characters of it. Longer is refused. */
export const OUTWARD_LIMIT = 11_500;

export interface OutwardStep {
  chief: string; cardId: string | null; kind: OutwardKind;
  /** The browser's record of the step: origin, path, action, target, value, effect. */
  action: { origin: string; path: string } & Record<string, unknown>;
  what: string; words: string; messageId?: string | null;
  /** Part of the page could not be read (a frame, a shadow root): the words are not the whole of it. */
  unread?: boolean;
}

const OWNER_EMAIL = PARTNERS.find((partner) => partner.firstName === "Sequoia")!.email.toLowerCase();
const EVERY_PARTNER = PARTNERS.map((partner) => partner.email.toLowerCase());

interface Asked { hash: string; status: string; expires: string; who: string; both: number | null }

/** Every approval the gate has ever asked for on these words on this site, whatever card or message asked. */
async function askedBefore(env: Env, input: OutwardStep): Promise<Asked[]> {
  // Read from the requests themselves, not chief_browser_gate: a request whose email failed never got a row there. Only
  // this gate writes `for`, and a longer action elsewhere is stored cut, so what is no longer JSON is passed over.
  const { results } = await env.WP_OS_DB.prepare(`SELECT hash, status, expires, json_extract(action, '$.for') AS who, json_extract(action, '$.needs_both') AS both
      FROM (SELECT action_hash AS hash, status, expires_at AS expires, CASE WHEN json_valid(action_json) THEN action_json ELSE '{}' END AS action
              FROM chief_action_approval WHERE chief_id = ?1 AND effect_kind IS NULL)
      WHERE json_extract(action, '$.for') IS NOT NULL AND json_extract(action, '$.origin') = ?2 AND json_extract(action, '$.words') = ?3`)
    .bind(input.chief, input.action.origin, input.words).all<Asked>();
  return results;
}

export async function browserOutward(env: Env, input: OutwardStep, now = new Date()) {
  const full = { ...input.action, words: input.words };
  if (canonical({ ...full, for: OWNER_EMAIL, needs_both: true }).length > OUTWARD_LIMIT) return { ok: false, code: "TOO_LONG_TO_CHECK" } as const;
  const kind = input.kind as ApprovalKind;
  const messageId = input.messageId ?? null;
  // Whose yes a step needs is written on every request itself, before any email is tried: a second email that fails
  // must not leave the first partner's tap reading as the whole answer.
  const actionFor = (email: string, both: boolean) => ({ ...full, for: email, ...(both ? { needs_both: true } : {}) });
  const hashFor = (email: string, both: boolean) => actionHash(input.chief, kind, actionFor(email, both), messageId);

  const before = await askedBefore(env, input);
  // A partner's no stands for these words on this site: the gate never talks its way past it.
  if (before.some((row) => row.status === "DECLINED")) return { ok: false, code: "DECLINED_BY_PARTNER" } as const;

  // Already asked about exactly this: whose yes it needs was fixed then. Every one of them, or none is spent.
  const mine = [];
  let bothAsked = false;
  for (const email of EVERY_PARTNER) {
    for (const both of [true, false]) {
      const hash = await hashFor(email, both);
      const all = before.filter((row) => row.hash === hash);
      if (both && all.length) bothAsked = true;
      const rows = all.filter((row) => row.status !== "REFUSED");
      if (rows.length) mine.push({ email, both, rows });
    }
  }
  if (bothAsked) mine.splice(0, mine.length, ...mine.filter((one) => one.both));
  const everyoneAsked = !bothAsked || mine.length === EVERY_PARTNER.length;
  const live = (row: Asked) => row.expires > now.toISOString();
  if (mine.length && everyoneAsked && mine.every((one) => one.rows.some((row) => row.status === "APPROVED" && live(row)))) {
    for (const one of mine) {
      const used = await useChiefApproval(env, { chief: input.chief, kind, action: actionFor(one.email, one.both), messageId }, now);
      if (!used.ok) return { ok: false, code: used.code } as const;
    }
    return { ok: true, how: "approved" } as const;
  }

  let needs = mine.map((one) => one.email);
  let needsBoth = bothAsked;
  let gateKind = "other";
  // Still waiting on a tap for this: ask nothing new (the request below returns the open one), read nothing again.
  const waiting = mine.length > 0 && everyoneAsked && mine.every((one) => one.rows.some((row) => (row.status === "PENDING" || row.status === "APPROVED") && live(row)));
  if (!waiting) {
    const lps = await committedLps(env, HOME_FIRM_SCOPE).catch(() => ({ readable: false as const, names: [] as string[] }));
    const all = `${input.what}\n${input.words}\n${input.action.origin}${input.action.path}`;
    const lpNamed = lps.readable ? committedLpNamedIn([all], lps.names) !== null : false;
    // No words, or only some of them, is not "nothing to worry about": it is unread, and unread needs both.
    const gate = input.words.trim() && !input.unread
      ? await readOutbound(env, { chief: input.chief, to: [input.action.origin], subject: input.what, body: input.words,
        via: { site: `${input.action.origin}${input.action.path}`, step: OUTWARD_STEPS[input.kind] } }, HOME_FIRM_SCOPE)
      : UNREAD;
    const tap = whyTap({ autoSend: await autoSendOn(env, input.chief), aboutLpOrBrokerage: false, lpNamed, lpListReadable: lps.readable,
      words: all, gate, kindApproved: await kindApproved(env, input.chief, gate.kind) });
    const both = !gate.read || gate.both || before.some((row) => row.both || row.who !== OWNER_EMAIL);
    if (!both && tap.why.length === 0) {
      await appendEvent(env, { eventType: "chief.browser_gate_passed", actorType: "ai_employee", actorId: input.chief, objectType: "chief_browser_step",
        objectId: (await hashFor(OWNER_EMAIL, false)).slice(0, 32), payload: { kind: input.kind, gateKind: gate.kind, site: input.action.origin } });
      return { ok: true, how: "gate" } as const;
    }
    needs = both ? EVERY_PARTNER : [OWNER_EMAIL];
    needsBoth = both;
    gateKind = gate.kind;
  }

  let first: string | null = null;
  for (const approver of needs) {
    // Who already said yes is not asked again while the other yes is still out.
    if (mine.some((one) => one.email === approver && one.both === needsBoth && one.rows.some((row) => row.status === "APPROVED" && live(row)))) continue;
    const asked = await requestChiefApproval(env, { chief: input.chief, cardId: input.cardId, kind, action: actionFor(approver, needsBoth),
      what: input.what, messageId, approver }, now);
    if (!asked.ok) return { ok: false, code: "APPROVAL_COULD_NOT_ASK" } as const;
    first ??= asked.approval;
    await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO chief_browser_gate (approval_id, chief_id, kind) VALUES (?1, ?2, ?3)")
      .bind(asked.approval, input.chief, gateKind).run();
  }
  return { ok: false, code: "WAITING_FOR_YOUR_TAP", approval: first! } as const;
}
