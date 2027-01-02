/**
 * WHAT STILL REACHES THE OWNER'S INBOX (26 Dec 2026, owner: "i do not want all these emails i want wren and walker to
 * take care of things themselves and not get my permission for all these typs of things").
 *
 * Every notice that can be addressed to the owner is one of these kinds, named by the code that writes it. The lane
 * decides where it goes: `inbox` is emailed as before; `page` is recorded on the Notifications page and not emailed;
 * `friday` is recorded the same way and counted in one note on Friday (services/stuckLadder.ts). A kind that is not here is
 * treated as `page` and rung to Wren. The gate is services/ownerMailGate.ts; nothing here ever changes what a partner other than the
 * owner receives.
 */
import { partnerByName } from "../registry/partners";
import { DEVELOPER_ALARM_TO } from "../work/stuckAlarm";

export type OwnerLane = "inbox" | "page" | "friday";

export const OWNER_MAIL = {
  approval_request: { lane: "inbox", why: "An approval only the owner can give: an email to an outsider, an outreach, a pause on one." },
  money_decision: { lane: "inbox", why: "Spending or moving money, or price talks." },
  fund_deck: { lane: "inbox", why: "The fund deck needs both partners." },
  brand_lock_in: { lane: "inbox", why: "A brand or name lock-in needs both partners." },
  files_needed: { lane: "inbox", why: "Files only the owner has, for a job the owner asked for." },
  credential_needed: { lane: "inbox", why: "A sign-in, password, code or secret only the owner has." },
  safety_change: { lane: "inbox", why: "A change to the agents' own limits or safety checks." },
  security: { lane: "inbox", why: "A security problem, or a site or app that is down: at once." },
  request_unplaced: { lane: "inbox", why: "The owner's own email cannot be placed or started without their answer." },
  // Her words 27 Dec 2026, on five of these at 06:20: "fix it so i don't get them again they should be taken care of".
  stuck_after_ladder: { lane: "page", why: "Still stuck after the agents tried: a model reads whether only the owner can act on it." },
  request_result: { lane: "inbox", why: "The finished result of something the owner wrote in for, once." },
  partner_message: { lane: "inbox", why: "A partner's own words to the owner: a message they asked to be sent, their reply, or a job they hand over." },
  standing_request: { lane: "inbox", why: "Something the owner asked to be sent on a schedule: the Monday club roundup." },
  friday_note: { lane: "inbox", why: "One short count, Friday at 16:00 Central, of the finished work that was not emailed." },
  owner_step: { lane: "inbox", why: "A step in the world only the owner may take, that the work waits on: asking a venue in the club's name." },
  inbox_roundup: { lane: "inbox", why: "Replies to the firm inbox that wait for a partner's yes: one a day at most, and 'stop' ends it." },
  monday_update: { lane: "inbox", why: "The partner's Monday update: one a week at most, and 'stop' ends it." },

  receipt: { lane: "page", why: "Got it, received." },
  progress: { lane: "page", why: "A stage, a plan or a hand-off line on work in hand." },
  question: { lane: "page", why: "A clarifying question, or one about something that can be undone." },
  stuck_note: { lane: "page", why: "Something is stuck and the agents are still on it." },
  relay: { lane: "page", why: "A note passed along from an agent or a partner." },
  reminder: { lane: "page", why: "A nag about something already asked." },
  confirmation: { lane: "page", why: "Confirms something the owner just did." },
  daily_note: { lane: "page", why: "A chief's note about today, or new mail." },
  watch_checkin: { lane: "page", why: "A watch or a check reporting in." },
  chief_note: { lane: "page", why: "A chief's own words: a model reads whether only the owner can act on it." },

  finished_work: { lane: "friday", why: "Work the agents finished that the owner did not ask for." },
} as const satisfies Record<string, { lane: OwnerLane; why: string }>;

export type OwnerMailKind = keyof typeof OWNER_MAIL;

/** The lane a kind goes to, or null when nobody registered it. */
export function ownerLane(kind: string): OwnerLane | null {
  return Object.prototype.hasOwnProperty.call(OWNER_MAIL, kind) ? OWNER_MAIL[kind as OwnerMailKind].lane : null;
}

export const OWNER_ADDRESSES: readonly string[] = [...new Set([partnerByName("Sequoia")!.email, ...DEVELOPER_ALARM_TO].map((a) => a.toLowerCase()))];

export function isOwnerAddress(address: string): boolean {
  return OWNER_ADDRESSES.includes(address.trim().toLowerCase());
}
