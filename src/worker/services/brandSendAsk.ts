/**
 * BRAND EMAILS ARE ON BY DEFAULT (owner ruling, 25 Dec 2026). No chief asks a partner to turn brand sending on: the
 * ruling already answers it. A partner turns it off by emailing Wren; a chief reports that in one line and never asks.
 * This file decides only whether a chief may ASK. It sends nothing and changes no gate.
 */
import { z as zv4 } from "zod/v4";
import { BRAND_SEND_SETTING } from "../../shared/tlc/learningClub";
import { appendEvent } from "../events";
import { readStructured, structuredOutput } from "../ai/structuredOutput";
import type { Env } from "../env";

export const BRAND_ON_RULING =
  "also i got an email from wren about option A and B and turning on something i dont care to get these just turn the stuff on and it will be on by default unless i email wren to turn these drip campaigns off";
/** The refusal a session reads back from save_ask and tell_partner: carry on with the work, do not ask. */
export const BRAND_ASK_REFUSED = "BRAND_EMAILS_ARE_ON_BY_DEFAULT";
export const BRAND_ASK_PURPOSE = "chief_brand_ask_read";

export type BrandAsk = { words: string; why?: string | undefined; options?: readonly string[] | undefined };
/** True or false is a model's reading; null is "no model answered". */
export type BrandAskReader = (env: Env, ask: BrandAsk) => Promise<boolean | null>;

const BRAND_ASK_OUTPUT = structuredOutput("brand_send_ask", zv4.object({ turns_brand_sending_on: zv4.boolean() }));

const askText = (ask: BrandAsk) => [ask.words, ask.why, ...(ask.options ?? [])].filter(Boolean).join("\n");

export function brandAskPrompt(ask: BrandAsk): string {
  return [
    "A chief of staff is about to send a partner the message below. Standing ruling: the firm's TLC brand (sponsor) drip emails are ON by default, and a partner turns them off by emailing the chief.",
    "Answer true only when the message asks the partner to decide or approve turning brand or sponsor email sending on, back on, or to start it: that is, when saying yes, or choosing any option it offers, would mean agreeing to that.",
    "Answer false for anything else: a question about another subject, about turning sending OFF or pausing it, about which brand to contact, what an email says or what a sponsor offered, or a statement that only mentions brand emails and asks nothing about switching them on.",
    'Answer with JSON only: {"turns_brand_sending_on": true or false}.',
    "The message:",
    askText(ask),
  ].join("\n");
}

const ladderReader: BrandAskReader = async (env, ask) => {
  const { FIRST_READERS } = await import("./partnerUnderstood");
  for (const r of FIRST_READERS) {
    const out = await r.read(env, { prompt: brandAskPrompt(ask), firmScope: "west-peek", employeeId: null, purpose: BRAND_ASK_PURPOSE, output: BRAND_ASK_OUTPUT })
      .catch(() => null);
    const read = out?.ok ? readStructured(BRAND_ASK_OUTPUT, out.text) : null;
    if (read) return read.turns_brand_sending_on;
  }
  return null;
};
let reader: BrandAskReader = ladderReader;
/** Tests swap in a fake model; null restores the ladder. */
export function setBrandAskReader(fake: BrandAskReader | null): void { reader = fake ?? ladderReader; }

const NOUN = String.raw`(?:brand|sponsor|drip)(?:[\s-]+(?:brand|sponsor|drip))?[\s-]+(?:emails?|email sending|sending|sends|campaigns?)`;
const SHAPES = [
  String.raw`\bbrand_send\b(?!\s*(?:=|:)?\s*['"]?off)`,
  String.raw`\b${NOUN}\s+(?:back\s+)?on(?=\s*(?:[.,;:!?)"'•|]|$))`,
  String.raw`\b(?:turn|switch)(?:ing)?\s+(?:back\s+)?on\s+(?:the\s+)?${NOUN}`,
  String.raw`\b${NOUN}\s+(?:are|is)\s+off\b[\s\S]{0,120}?\b(?:turn|switch)\s+(?:them|it|that)\s+(?:back\s+)?on\b`,
  String.raw`\b(?:resume|restart|re-?enable|enable|unpause)\s+(?:the\s+)?${NOUN}`,
].map((shape) => new RegExp(shape, "im"));

/** ONLY WHEN NO MODEL ANSWERED: the switch named as something to turn on. A structure check, not a reading. */
export function brandSwitchNamed(ask: BrandAsk): boolean {
  const text = askText(ask);
  return SHAPES.some((shape) => shape.test(text));
}

export async function asksToTurnBrandSendingOn(env: Env, ask: BrandAsk): Promise<boolean> {
  const read = await reader(env, ask).catch(() => null);
  if (read !== null) return read;
  const named = brandSwitchNamed(ask);
  await appendEvent(env, { eventType: "chief.brand_ask_read_by_words", actorType: "system", actorId: "brand_send_ask", objectType: "tlc_setting", objectId: BRAND_SEND_SETTING, payload: { refused: named } }).catch(() => undefined);
  return named;
}

/** The one line a chief says instead of asking when the switch is not on; null when it is on. Never claims "on" unread. */
export async function brandOffLine(env: Env): Promise<string | null> {
  try {
    const row = await env.WP_OS_DB.prepare(
      "SELECT t.value, t.set_at, u.full_name FROM tlc_setting t LEFT JOIN firm_user u ON u.id = t.set_by WHERE t.key = ?1",
    ).bind(BRAND_SEND_SETTING).first<{ value: string | null; set_at: string | null; full_name: string | null }>();
    if (row?.value === "on") return null;
    return row?.full_name
      ? `Brand emails are off: switched off by ${row.full_name}${row.set_at ? ` on ${row.set_at.slice(0, 10)}` : ""}.`
      : "Brand emails are off, and no partner is on record as having switched them off.";
  } catch {
    return "Whether brand emails are on could not be read.";
  }
}

/** A partner said stop: the same setting the Learning Club switch writes, under their name. There is no "on" here. */
export async function turnBrandSendingOff(env: Env, firmUserId: string): Promise<void> {
  await env.WP_OS_DB.prepare(`INSERT INTO tlc_setting (key, value, set_by, set_at) VALUES (?1, 'off', ?2, ?3)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, set_by = excluded.set_by, set_at = excluded.set_at`)
    .bind(BRAND_SEND_SETTING, firmUserId, new Date().toISOString()).run();
  await appendEvent(env, {
    eventType: "tlc.setting", actorType: "firm_user", actorId: firmUserId,
    objectType: "tlc_setting", objectId: `${BRAND_SEND_SETTING}_off`, payload: { what: `${BRAND_SEND_SETTING}_off`, hash: null },
  });
}
