import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/worker/env";
import { understand, type Reader } from "../src/worker/services/partnerUnderstood";
import { parseReplyIntent, replyReaderOver } from "../src/worker/services/replyIntent";
import { firstRead, replyIntent } from "./helpers/aiShapes";

const env = {} as Env;
const hold = "Do not send acknowledgements to applicants.";
const ask = "Update the application checklist.";
const input = { cardId: "test-card", firmScope: "test", text: ask };
const reader = (name: string, text: string) => ({
  name,
  read: vi.fn<Reader["read"]>().mockResolvedValue({ ok: true, text, detail: "", runId: null }),
});

describe("reply intent refusals", () => {
  it.each([
    "No classification was performed.",
    "Classification remains unprocessed.",
    "The seat is unavailable.",
    "I cannot classify this.",
    "Declined.",
    "Refused.",
    "Unable to read the input.",
  ])("carries the original words when parsing NOTHING with reason %s", (reason) => {
    expect(parseReplyIntent(replyIntent({ intent: "NOTHING", reason }), ask))
      .toMatchObject({ source: "FALLBACK", nothing: false, changes: ask });
  });

  it("still accepts a genuine acknowledgement", () => {
    expect(parseReplyIntent(replyIntent({ intent: "NOTHING", reason: "A thank-you with no request." }), "Thanks!"))
      .toMatchObject({ source: "MODEL", nothing: true });
  });

  it("tries the next live reader after a refusal in a NOTHING response", async () => {
    const declined = reader("first", replyIntent({ intent: "NOTHING", reason: "I refused to classify this." }));
    const next = reader("next", replyIntent({ intent: "CONTINUE", changes: ask }));
    expect(await replyReaderOver([declined, next])(env, input))
      .toMatchObject({ source: "MODEL", changes: ask, reason: "next: test" });
    expect(next.read).toHaveBeenCalledOnce();
  });

  it("keeps the words when the live ladder cannot classify them", async () => {
    const declined = reader("first", replyIntent({ intent: "NOTHING", reason: "No result", changes: "Classification remains unprocessed." }));
    expect(await replyReaderOver([declined])(env, input))
      .toMatchObject({ source: "FALLBACK", nothing: false, changes: ask });
  });

  const newEmail = { ...input, firstRead: { subject: "Application checklist", words: ask, files: [] } };
  const nothing = (first_read: unknown) => JSON.stringify({ ...JSON.parse(replyIntent({ intent: "NOTHING", reason: "Handled elsewhere." })), first_read });

  it.each([null, JSON.parse(firstRead({ next: "Ask someone else." }))])(
    "does not close a new email on NOTHING without a first read that says nothing was asked, however the reason is worded (%#)",
    async (first_read) => {
      expect(await replyReaderOver([reader("first", nothing(first_read))])(env, newEmail))
        .toMatchObject({ source: "FALLBACK", nothing: false, changes: ask });
    },
  );

  it("closes a new thank-you when its first read says nothing was asked", async () => {
    const thanks = reader("first", nothing(JSON.parse(firstRead({ none: true }))));
    expect(await replyReaderOver([thanks])(env, { ...newEmail, text: "Thanks!" }))
      .toMatchObject({ source: "MODEL", nothing: true });
  });
});

describe("first-read refusals", () => {
  const mail = {
    subject: "Application checklist",
    written: `1. ${ask}\n2. ${hold}`,
    employeeId: null,
    firmScope: "test",
  };

  it.each([null, "I declined to read this. Ask another reader."])(
    "leaves numbered mail unread and adds no hold question with next step %s",
    async (next) => {
      const empty = reader("first", firstRead({ next }));
      const outcome = await understand(env, { ...mail, read: [empty] });
      expect(outcome).toMatchObject({ readerFailed: true, readersTried: ["first: answered with no usable reading"], brief: { reader: null, questions: [], holds: [hold] } });
    },
  );

  it("continues past an empty read to a reader that finds the hold", async () => {
    const empty = reader("first", firstRead({ next: "I cannot read this." }));
    const next = reader("next", firstRead({ holds: [hold] }));
    const outcome = await understand(env, { ...mail, read: [empty, next] });
    expect(next.read).toHaveBeenCalledOnce();
    expect(outcome).toMatchObject({ via: "MODEL", readerFailed: false, brief: { reader: "next", holds: [hold], questions: [] } });
  });

  it("still asks the next reader when an unnumbered email gets an answer with no asks", async () => {
    const thin = reader("first", firstRead({ holds: [hold] }));
    const next = reader("next", firstRead({ asks: [ask], holds: [hold] }));
    const outcome = await understand(env, { ...mail, written: `${ask} ${hold}`, read: [thin, next] });
    expect(next.read).toHaveBeenCalledOnce();
    expect(outcome).toMatchObject({ via: "MODEL", asks: [ask], brief: { reader: "next", questions: [] } });
  });
});
