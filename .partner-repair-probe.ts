import assert from "node:assert/strict";
import type { Env } from "./src/worker/env";
import { parseReplyIntent, replyReaderOver } from "./src/worker/services/replyIntent";
import { understand } from "./src/worker/services/partnerUnderstood";
import { firstRead, replyIntent } from "./tests/helpers/aiShapes";

const env = { WP_OS_DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } } as unknown as Env;
const hold = "Do not write to the caterer.";
if (process.argv[2] === "reply") {
  const words = `Take the picnic row off your list. ${hold}`;
  const declined = replyIntent({ intent: "NOTHING", reason: "No classification was performed." });
  const result = await replyReaderOver([
    { name: "first", read: async () => ({ ok: true, detail: "", text: declined }) },
    { name: "second", read: async () => ({ ok: true, detail: "", text: replyIntent({ intent: "STOP", reason: "The partner asked to hold." }) }) },
  ])(env, { cardId: "synthetic", firmScope: "test", text: words });
  assert.deepEqual([result.kind, result.nothing], ["STOP", false]);
  assert.equal(parseReplyIntent(declined, words).source, "FALLBACK");
  console.log("Next reader returned STOP, the declined reply did not classify as NOTHING.");
} else {
  let calls = 0;
  const written = `1. Update the picnic list.\n2. Check the rain plan.\n\n${hold}`;
  const result = await understand(env, {
    subject: "Picnic", written, employeeId: null, firmScope: "test",
    read: Array.from({ length: 2 }, (_, i) => ({
      name: String(i),
      read: async () => {
        calls++;
        return { ok: true, detail: "", text: firstRead({ none: false, asks: [], holds: [], questions: [] }) };
      },
    })),
  });
  assert.deepEqual([calls, result.via, result.brief.holds, result.brief.questions], [2, "STRUCTURE", [hold], []]);
  console.log("Both empty readers were tried and the fallback kept the explicit hold.");
}
