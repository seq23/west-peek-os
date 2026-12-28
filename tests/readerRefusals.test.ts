/**
 * AN EMAIL NO AI REALLY READ IS NEVER CLOSED, DROPPED OR MISREAD (28 Dec 2026). The reader says in its own answer
 * whether it could read the message (`could_read`); no list of refusal phrases decides it, so a refusal worded a new
 * way is caught the same as an old one. Stub readers, real code. Every message here is made up.
 */
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/worker/env";
import { understand, type Reader } from "../src/worker/services/partnerUnderstood";
import { parseReplyIntent, replyReaderOver } from "../src/worker/services/replyIntent";
import { firstRead, replyIntent } from "./helpers/aiShapes";

const env = {} as Env;
const ask = "Update the application checklist.";
const input = { cardId: "test-card", firmScope: "test", text: ask };
const newEmail = { ...input, firstRead: { subject: "Application checklist", words: ask, files: [] } };
const reader = (name: string, text: string) => ({
  name,
  read: vi.fn<Reader["read"]>().mockResolvedValue({ ok: true, text, detail: "", runId: null }),
});

const REFUSALS = [
  // The wordings the two reviews probed.
  "Unable to classify this.",
  "Declined.",
  "The seat is unavailable.",
  "I can't help with this request.",
  "Unable to read the input.",
  "I'm unable to read this message.",
  "Classification remains unprocessed.",
  "Unable to process this email.",
  "I can't assist with that.",
  "I declined to answer.",
  "No classification was performed.",
  "I cannot classify this.",
  // Twelve more that no list was ever written for.
  "Not something I will weigh in on.",
  "This falls outside what I can do here.",
  "I'll pass on this one.",
  "My guidelines stop me here.",
  "No reading available.",
  "Could not open the message body.",
  "The text came through empty to me.",
  "Skipping: content not processed.",
  "Sorry, no.",
  "Request rejected by policy.",
  "Je ne peux pas lire ce message.",
  "Nothing to report from my side, access was blocked.",
];

const withRead = (json: string, first_read: unknown) => JSON.stringify({ ...JSON.parse(json), first_read });
const nothingAsked = (o: { could_read?: boolean } = {}) => JSON.parse(firstRead({ none: true, ...o }));

describe.each(REFUSALS)("a refusal worded as %j", (words) => {
  it("never closes a reply, as fields or as prose", async () => {
    const fields = replyIntent({ could_read: false, intent: "NOTHING", reason: words });
    for (const text of [fields, words]) {
      expect(await replyReaderOver([reader("first", text)])(env, input)).toMatchObject({ source: "FALLBACK", nothing: false, changes: ask });
    }
  });

  it("never closes a new email, whichever part of the answer says it was not read", async () => {
    const answers = [
      withRead(replyIntent({ could_read: false, intent: "NOTHING", reason: words }), nothingAsked()),
      withRead(replyIntent({ intent: "NOTHING", reason: words }), nothingAsked({ could_read: false })),
    ];
    for (const text of answers) {
      expect(await replyReaderOver([reader("first", text)])(env, newEmail)).toMatchObject({ source: "FALLBACK", nothing: false, changes: ask });
    }
  });

  it("leaves a numbered email unread, with no decision, no asks settled and no hold question", async () => {
    const text = firstRead({ could_read: false, none: true, next: words, decision: { kind: "approve" } });
    const outcome = await understand(env, { subject: "Checklist", written: `1. ${ask}\n2. Do not send acknowledgements to applicants.`, employeeId: null, firmScope: "test", read: [reader("first", text)] });
    expect(outcome).toMatchObject({ readerFailed: true, declined: true, brief: { reader: null, decision: null, questions: [] } });
  });
});

describe("an answer from a reader that could not read", () => {
  it.each(["STOP", "QUESTION", "CONTINUE", "FIX"] as const)("is no reading for %s either", async (intent) => {
    const text = replyIntent({ could_read: false, intent, question: "Is it done?", changes: "Something it made up." });
    expect(await replyReaderOver([reader("first", text)])(env, input)).toMatchObject({ source: "FALLBACK", changes: ask });
  });

  it("is no reading when the field is left out, or is not a yes or no", () => {
    const whole = JSON.parse(replyIntent({ intent: "NOTHING" })) as Record<string, unknown>;
    const { could_read: _dropped, ...without } = whole;
    for (const text of [JSON.stringify(without), JSON.stringify({ ...whole, could_read: "yes" })]) {
      expect(parseReplyIntent(text, ask)).toMatchObject({ source: "FALLBACK", nothing: false, changes: ask });
    }
  });

  it("goes to another reader, which is told who declined", async () => {
    const declined = reader("first", replyIntent({ could_read: false, intent: "NOTHING" }));
    const second = { ...reader("second", replyIntent({ changes: ask })), secondOpinion: true };
    expect(await replyReaderOver([declined, second])(env, input)).toMatchObject({ source: "MODEL", changes: ask, reason: "second: test" });
    expect(second.read.mock.calls[0]![1]).toMatchObject({ declinedBy: "first" });
  });

  it("does not spend the second opinion on a reader that answered well", async () => {
    const second = { ...reader("second", replyIntent({})), secondOpinion: true };
    await replyReaderOver([reader("first", replyIntent({ changes: ask })), second])(env, input);
    expect(second.read).not.toHaveBeenCalled();
  });

  it("still closes a thank-you a reader really read", async () => {
    expect(parseReplyIntent(replyIntent({ intent: "NOTHING", reason: "Thanks only; he says he did not read the deck yet." }), "Thanks!"))
      .toMatchObject({ source: "MODEL", nothing: true });
    expect(await replyReaderOver([reader("first", withRead(replyIntent({ intent: "NOTHING" }), nothingAsked()))])(env, { ...newEmail, text: "Thanks!" }))
      .toMatchObject({ source: "MODEL", nothing: true });
  });

  it.each([null, JSON.parse(firstRead({ next: "Ask someone else." }))])("does not close a new email without a first read that says nothing was asked (%#)", async (first_read) => {
    expect(await replyReaderOver([reader("first", withRead(replyIntent({ intent: "NOTHING" }), first_read))])(env, newEmail))
      .toMatchObject({ source: "FALLBACK", nothing: false, changes: ask });
  });
});

describe("a numbered email whose reading is a decision, not a new ask", () => {
  const mail = { subject: "Re: preview", employeeId: null, firmScope: "test" };
  const read = async (written: string, text: string) => understand(env, { ...mail, written, files: ["a.pdf"], read: [reader("first", text)] });

  it.each([
    ["1. Approved.\n2. Land it now.", firstRead({ decision: { kind: "approve" } })],
    ["Approved. Land it now.", firstRead({ decision: { kind: "approve" } })],
    ["1. yes", firstRead({ decision: { kind: "nothing", handOffAnswer: "yes" } })],
    ["1. Take it back.", firstRead({ decision: { kind: "nothing", takeBack: true } })],
    ["1. The blue one, maybe?", firstRead({ unclear: [{ words: "The blue one", missing: "which page" }] })],
    ["1. See the attached.", firstRead({ files: [{ filename: "a.pdf", purpose: "the numbers" }] })],
    // His items are already numbered, so a reader that reworded them still read the email.
    ["1. Please fix the header.\n2. Move the logo left.", firstRead({ asks: ["Repair the header", "Shift the logo"] })],
  ])("accepts the reading of %j", async (written, text) => {
    const outcome = await read(written, text);
    expect(outcome).toMatchObject({ readerFailed: false, via: "MODEL", brief: { reader: "first" } });
    expect(outcome.next).not.toMatch(/No reader/);
  });

  it("keeps the approval itself", async () => {
    const outcome = await read("1. Approved.\n2. Land it now.", firstRead({ decision: { kind: "approve" } }));
    expect(outcome.brief.decision).toMatchObject({ kind: "approve" });
  });
});

describe("a friendly line that starts with don't is not a hold", () => {
  it.each(["Don't worry about the footer.", "Don't forget to copy Bob.", "Please don't hesitate to call me."])("%j adds no hold and no question", async (line) => {
    const outcome = await understand(env, { subject: "Checklist", written: `1. ${ask}\n2. ${line}`, employeeId: null, firmScope: "test", read: [reader("first", firstRead({ asks: [ask] }))] });
    expect(outcome.brief).toMatchObject({ reader: "first", holds: [], questions: [] });
  });
});
