import { replyIntent } from "./helpers/aiShapes";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { openAssignmentCard } from "../src/worker/services/dealIntake";
import { recordProfileNotes } from "../src/worker/services/partnerProfile";
import { chiefFor, type Reader } from "../src/worker/services/partnerUnderstood";
import { readReplyIntent, replyReaderOver } from "../src/worker/services/replyIntent";
import { EMAILED_TASK_LIMITS } from "../src/shared/intake/partnerAuthority";

/*
 * THE WRITER'S OWN CHIEF READS THE EMAIL THAT DECIDES WHO WORKS IT (her words 13 Dec 2026: "i thought walker and wren
 * checked every email to os@ first?! as the full agents?!"). The door's read was never told who wrote, so Wren read
 * Scooter's mail, and neither chief had their partner's memory.
 */
let t: TestDb;
let env: Env;
const SCOOTER = "scooter@westpeek.ventures", SEQUOIA = "sequoia@westpeek.ventures";
const NOTE = "prefers one link per update";

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  await t.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_porter', 'aie_walker', 'aie_wren')").run();
  await recordProfileNotes(env, SCOOTER, [NOTE]);
});
afterAll(async () => disposeTestDb(t));

function reader() {
  const seen: Array<{ from: string | null | undefined; prompt: string }> = [];
  const one: Reader = { name: "FIRST_READ", read: async (_e, input) => {
    seen.push({ from: input.from, prompt: input.prompt });
    return { ok: true, text: replyIntent({ intent: "QUESTION", door: "ANSWER", question: "what is next", reason: "a question" }), detail: "ok" };
  } };
  return { seen, read: replyReaderOver([one]) };
}

describe("the door's read is the writer's own chief's", () => {
  it("gives Scooter's new email to Walker once, with Scooter's memory", async () => {
    const r = reader();
    await openAssignmentCard(env, { subject: "quick one", partnerAddress: SCOOTER, chiefOfStaff: "Walker", raw: "What is next for the booth page?", limits: EMAILED_TASK_LIMITS, emlKey: null, readWords: r.read });
    expect(r.seen).toHaveLength(1);
    expect(chiefFor(r.seen[0]!.from)).toBe("aie_walker");
    expect(r.seen[0]!.prompt).toContain(NOTE);
  });

  it("gives Sequoia's to Wren, without Scooter's memory", async () => {
    const r = reader();
    await openAssignmentCard(env, { subject: "quick one", partnerAddress: SEQUOIA, chiefOfStaff: "Wren", raw: "What is next for the booth page?", limits: EMAILED_TASK_LIMITS, emlKey: null, readWords: r.read });
    expect(chiefFor(r.seen[0]!.from)).toBe("aie_wren");
    expect(r.seen[0]!.prompt).not.toContain(NOTE);
  });

  it("reads a reply with no named writer as the chief of the partner the card works for", async () => {
    const id = "wc_reader_card";
    await t.db.prepare("INSERT INTO work_card (id, title, requested_by_email, firm_scope, created_by) VALUES (?1, 'x', ?2, 'west-peek', 'system')").bind(id, SCOOTER).run();
    const r = reader();
    await readReplyIntent(env, { cardId: id, firmScope: "west-peek", text: "looks right" }, r.read);
    expect(r.seen[0]!.from).toBe(SCOOTER);
  });
});
