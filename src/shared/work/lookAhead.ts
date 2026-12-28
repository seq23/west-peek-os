/**
 * THE CHIEF'S LOOK-AHEAD, the parts with no database and no model (26 Dec 2026).
 *
 * Her ask: "can walker and wren anticipate our needs? like duet does for claude". Once a week each chief of staff sends
 * their own partner a Monday update nobody asked for (Walker to Scooter, Wren to Sequoia: what changed, what is waiting
 * on them, what is due), and non-urgent OS mail to a partner waits for one afternoon bundle. services/chiefLookAhead.ts gathers, judges and
 * sends; this file says when, what the fact pack looks like and how the note reads. Nothing here decides what a
 * message means.
 */

/** Times are Central, daylight saving included. */
export const ZONE = "America/Chicago";

export interface CentralTime {
  /** YYYY-MM-DD in Central time. */
  day: string;
  hour: number;
}

export function central(at: Date): CentralTime {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24 };
}

const noon = (day: string) => new Date(`${day}T12:00:00Z`);
export const addDays = (day: string, n: number): string => new Date(noon(day).getTime() + n * 86_400_000).toISOString().slice(0, 10);
/** 0 Sunday to 6 Saturday. */
export const weekday = (day: string): number => noon(day).getUTCDay();
export const weekStart = (day: string): string => addDays(day, -((weekday(day) + 6) % 7));

/** The nth (1-based) given weekday of a month, or the last one with n = -1. */
function nthWeekday(year: number, month: number, dow: number, n: number): string {
  const days: string[] = [];
  for (let d = new Date(Date.UTC(year, month - 1, 1, 12)); d.getUTCMonth() === month - 1; d = new Date(d.getTime() + 86_400_000)) {
    if (d.getUTCDay() === dow) days.push(d.toISOString().slice(0, 10));
  }
  return days.at(n < 0 ? n : n - 1)!;
}

/** A holiday on a Saturday is taken on the Friday, one on a Sunday on the Monday. */
function observed(day: string): string {
  return weekday(day) === 6 ? addDays(day, -1) : weekday(day) === 0 ? addDays(day, 1) : day;
}

/** The days a US firm is shut: New Year, Memorial Day, July 4, Labor Day, Thanksgiving and the Friday after, Christmas. */
export function isHoliday(day: string): boolean {
  const year = Number(day.slice(0, 4));
  const thanksgiving = nthWeekday(year, 11, 4, 4);
  return [
    observed(`${year}-01-01`),
    observed(`${year + 1}-01-01`),
    nthWeekday(year, 5, 1, -1),
    observed(`${year}-07-04`),
    nthWeekday(year, 9, 1, 1),
    thanksgiving,
    addDays(thanksgiving, 1),
    observed(`${year}-12-25`),
  ].includes(day);
}

export const isWorkingDay = (day: string): boolean => weekday(day) >= 1 && weekday(day) <= 5 && !isHoliday(day);

/** The Monday update goes from 8 in the morning Central, and never into the evening. */
export const UPDATE_FROM_HOUR = 8;
export const UPDATE_UNTIL_HOUR = 17;
/** Non-urgent mail raised before 3 pm Central waits; the bundle goes at 4 pm. Raised later, it goes as it always did. */
export const HOLD_UNTIL_HOUR = 15;
export const BUNDLE_HOUR = 16;

/**
 * Is a Monday update due now? The first working day of the week from 8 am (a holiday Monday moves it to Tuesday), and
 * only while none has gone, or been found empty, since this week began.
 */
export function updateDue(at: Date, lastCoveredDay: string | null): boolean {
  const now = central(at);
  if (!isWorkingDay(now.day) || now.hour < UPDATE_FROM_HOUR || now.hour >= UPDATE_UNTIL_HOUR) return false;
  return lastCoveredDay === null || lastCoveredDay < weekStart(now.day);
}

const DAY_NAME = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAME = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Sat 26 Dec". */
export const shortDay = (day: string): string => `${DAY_NAME[weekday(day)]} ${Number(day.slice(8, 10))} ${MONTH_NAME[Number(day.slice(5, 7)) - 1]}`;

export interface LookAheadFacts {
  /** The Central day of the last roundup the partner got. */
  sinceDay: string;
  today: string;
  /** Mail this OS already sent to the partner since then: sender and subject only, newest first. */
  mail: string[];
  asksOpen: string[];
  asksDone: string[];
  previewsWaiting: string[];
  cardsWaiting: string[];
  cardsDue: string[];
  cardsDone: string[];
  /** Every ask of the partner's own in the pack, as written: a name in one is already theirs. Not a list of its own. */
  herAsks: string[];
  /** Wren's only: one line on the other chief's cards that have not moved. It rides on a note; it never makes one. */
  unmoved?: string;
}

/** The words a note and its prompts use for the partner it is about. */
export function pronouns(subject: "She" | "He") {
  return subject === "She"
    ? { he: "she", him: "her", his: "her", His: "Her" }
    : { he: "he", him: "him", his: "his", His: "His" };
}
type Pronouns = ReturnType<typeof pronouns>;

/** The fact pack stays a few KB: it is never more mail to read. */
export const FACT_PACK_CAP = 7_000;
const PER_LIST = 12;

type ListKey = Exclude<keyof LookAheadFacts, "sinceDay" | "today" | "unmoved" | "herAsks">;
const SECTIONS: ReadonlyArray<[ListKey, (p: Pronouns) => string]> = [
  ["previewsWaiting", (p) => `Emails held for ${p.his} approval`],
  ["cardsWaiting", (p) => `Work stopped until ${p.he} answers`],
  ["cardsDue", () => "Due"],
  ["asksOpen", (p) => `${p.His} asks still open`],
  ["asksDone", (p) => `${p.His} asks marked done since then`],
  ["cardsDone", (p) => `${p.His} cards marked done since then`],
  ["mail", (p) => `Already emailed to ${p.him} since then`],
];

/** Room for a line: enough for what waits on him and the whole link to it. */
export const LINE_CAP = 300;
/** Cut at a word, and never through a link: half a link is not one, so a link across the cut is kept whole. */
export function clip(line: string, cap = LINE_CAP): string {
  if (line.length <= cap) return line;
  const link = [...line.matchAll(/https?:\/\/\S+/g)].find((m) => m.index < cap && m.index + m[0].length > cap);
  if (link) return line.slice(0, link.index + link[0].length);
  const space = line.lastIndexOf(" ", cap);
  return `${line.slice(0, space > 0 ? space : cap).trimEnd()}…`;
}

/**
 * The lists as text. A list too long says how many more there are; the whole pack stays under the cap. `roundup` is
 * false when the partner has never had one, so the pack does not claim they did.
 */
export function renderFacts(facts: LookAheadFacts, subject: "She" | "He", roundup = true): string {
  const p = pronouns(subject);
  const blocks = SECTIONS.map(([key, title]) => {
    const all = facts[key];
    const lines = all.slice(0, PER_LIST).map((l) => `- ${clip(l.replace(/\s+/g, " "))}`);
    if (all.length > PER_LIST) lines.push(`- and ${all.length - PER_LIST} more`);
    return `${title(p)} (${all.length}):\n${lines.join("\n") || "- none"}`;
  });
  const since = roundup ? `The last roundup ${p.he} got was ${shortDay(facts.sinceDay)}.` : `These are the facts since ${shortDay(facts.sinceDay)}.`;
  const pack = [`Today is ${shortDay(facts.today)}. ${since}`, ...blocks].join("\n\n");
  // Over the cap, whole lines are dropped from the end.
  return pack.length <= FACT_PACK_CAP ? pack : pack.slice(0, pack.lastIndexOf("\n", FACT_PACK_CAP));
}

export const isEmptyFacts = (f: LookAheadFacts): boolean => SECTIONS.every(([key]) => f[key].length === 0);

/** What the chief judged worth saying. */
export interface LookAheadNote {
  notLive: string[];
  todo: string[];
  changed: string[];
  due: string[];
}

const PER_SECTION = 6;
const tidy = (items: readonly string[], facts: string): string[] =>
  items
    .map((i) => i.replace(/\s+/g, " ").trim())
    // A link the facts never held is not ours to hand him.
    .map((i) => i.replace(/https?:\/\/[^\s)]*[^\s).,;:!?]/g, (u) => (facts.includes(u) ? u : "(link in the OS)")))
    .filter(Boolean)
    .slice(0, PER_SECTION)
    .map((i) => clip(i));

export const hasSomething = (n: LookAheadNote): boolean => n.notLive.length + n.todo.length + n.changed.length + n.due.length > 0;

/** The first one opens by saying what it is and how to end it (her correction, 26 Dec 2026). No permission question. */
export const FIRST_NOTE_LINE = 'This is a new Monday update from me, so you do not have to read back through the pile. Reply "stop" and it ends.';
export const LATER_NOTE_LINE = 'Reply "stop" to end these.';

/** Said to the writer and the reader alike: what a "marked done" heading lets a line say, and what it does not. */
export const FACTS_ARE_RECORDS = 'The facts are the records of the OS itself. A heading that says "marked done" is that record: it supports saying it is done, and nothing about how it turned out.';

/** The email a person reads on a phone: what needs him first, then what changed, then what is due. */
export function renderNote(input: { note: LookAheadNote; partnerFirstName: string; sinceDay: string; first: boolean; signer: string; facts: string; after?: { title: string; line: string } }): { subject: string; text: string; added: string[] } {
  const notLive = tidy(input.note.notLive, input.facts);
  const todo = tidy(input.note.todo, input.facts);
  const changed = tidy(input.note.changed, input.facts);
  const due = tidy(input.note.due, input.facts);
  const waiting = notLive.length + todo.length;
  const subject = waiting
    ? `ACTION REQUIRED: your Monday update, ${waiting} waiting on you`
    : `Your Monday update: what changed since ${shortDay(input.sinceDay)}`;
  // The lines the system writes itself, so the reader is told they are not the chief's claims.
  const greeting = `${input.partnerFirstName},`;
  const frame = input.first ? FIRST_NOTE_LINE : LATER_NOTE_LINE;
  const added = [subject, greeting, frame];
  const section = (title: string, items: string[]) => {
    if (!items.length) return "";
    added.push(title);
    return `${title}\n${items.map((i) => `- ${i}`).join("\n")}`;
  };
  const text = [
    greeting,
    input.first ? FIRST_NOTE_LINE : "",
    section("(A) NOT LIVE UNTIL YOU REPLY", notLive),
    section("(B) YOUR TO-DO", todo),
    section(`CHANGED SINCE ${shortDay(input.sinceDay).toUpperCase()}`, changed),
    section("DUE", due),
    input.after ? section(input.after.title, [input.after.line]) : "",
    input.first ? "" : LATER_NOTE_LINE,
    input.signer,
  ].filter(Boolean).join("\n\n");
  return { subject, text, added: [...added, input.signer] };
}

/** One letter holding the afternoon's non-urgent mail, each piece whole. */
export function renderBundle(input: { partnerFirstName: string; signer: string; items: ReadonlyArray<{ from: string; subject: string; body: string }> }): { subject: string; text: string } {
  const n = input.items.length;
  const subject = `${n} updates from the team, none urgent`;
  const text = [
    `${input.partnerFirstName},`,
    `None of these is urgent, so here they are in one email. Reply to this and I will pick it up.`,
    input.items.map((i, x) => `${x + 1}. ${i.subject} (from ${i.from})`).join("\n"),
    ...input.items.map((i, x) => `----- ${x + 1}. ${i.subject} -----\n\n${i.body.trim()}`),
    input.signer,
  ].join("\n\n");
  return { subject, text };
}
