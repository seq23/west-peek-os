import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";

/**
 * A large deck's card says "the deck's reading is added to this card". It was only ever handed to the worker's prompt,
 * so a chief who took the card over got its words and no reading. Made-up company, sender and figures.
 */

const read = vi.hoisted(() => vi.fn());
vi.mock("../src/worker/services/deckReader", async (original) => ({
  ...(await original<typeof import("../src/worker/services/deckReader")>()),
  readDeck: read,
}));

const { handleInboundEmail } = await import("../src/worker/effects/inboundEmail");
const { runDeckReading } = await import("../src/worker/services/deckQueue");
const { scheduleWork } = await import("../src/worker/services/chiefWork");
const { INTAKE_MAILBOX, DEAL_INTAKE_EMPLOYEE, seatId } = await import("../src/shared/intake/emailTriggers");

let t: TestDb;
let env: Env;

beforeAll(async () => {
  // As in oversizeDeckGoesThrough: a workerd global node lacks, and a bucket that buffers a streamed body.
  if (!("FixedLengthStream" in globalThis)) {
    (globalThis as unknown as { FixedLengthStream: unknown }).FixedLengthStream = class {
      readable: ReadableStream;
      writable: WritableStream;
      constructor() {
        const ts = new TransformStream();
        this.readable = ts.readable;
        this.writable = ts.writable;
      }
    };
  }
  t = await createTestDb();
  const bucket = new Proxy(t.docs, {
    get(target, prop, receiver) {
      if (prop === "put") {
        return async (key: string, value: unknown, opts?: R2PutOptions) =>
          target.put(key, (value instanceof ReadableStream ? await new Response(value).arrayBuffer() : value) as ArrayBuffer, opts);
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  env = makeTestEnv(t.db, { WP_OS_DOCUMENTS: bucket });
});

afterAll(async () => {
  await disposeTestDb(t);
});

/** A real MIME message of a few megabytes with one PDF in it. */
function message(subject: string, from: string): Uint8Array {
  const pdf = Buffer.alloc(2_800_000, "%PDF made up ").toString("base64").replace(/.{76}/g, "$&\r\n");
  return new TextEncoder().encode(
    [
      `Subject: ${subject}`, `From: ${from}`, "MIME-Version: 1.0", 'Content-Type: multipart/mixed; boundary="b"', "",
      "--b", "Content-Type: text/plain", "", "Deck attached.", "--b", 'Content-Type: application/pdf; name="deck.pdf"',
      'Content-Disposition: attachment; filename="deck.pdf"', "Content-Transfer-Encoding: base64", "", pdf, "--b--", "",
    ].join("\r\n"),
  );
}

describe("a large emailed deck", () => {
  it("has its reading added to its card, and a chief who takes the card over gets it", async () => {
    const subject = "#wpdealflow Quillfern";
    const from = "founder@quillfern.example";
    const bytes = message(subject, from);
    await handleInboundEmail({ from, to: INTAKE_MAILBOX, headers: new Headers({ subject, from }), raw: new Blob([bytes as BlobPart]).stream(), rawSize: bytes.byteLength }, env);

    read.mockResolvedValue({
      ok: true,
      reading: { company_name: "Quillfern", sector: null, one_liner: null, website: null, stage: null, raising: null, claims: ["12 made-up pilots"], missing: ["Made-up team page"] },
    });
    expect(await runDeckReading(env)).toMatchObject({ read: 1, failed: 0 });
    // The reader was handed the PDF out of the stored message, not the message.
    expect(read.mock.calls[0]![2].dataBase64.startsWith(Buffer.from("%PDF").toString("base64").slice(0, 4))).toBe(true);

    const card = await env.WP_OS_DB.prepare("SELECT id, description FROM work_card WHERE owner_id = ?1 AND title = 'Deck: Quillfern'")
      .bind(seatId(DEAL_INTAKE_EMPLOYEE))
      .first<{ id: string; description: string }>();
    expect(card!.description).toContain("claims: 12 made-up pilots");
    expect(card!.description).toContain("The deck does not say: Made-up team page");

    // A reading that is on record but not in the card's words (read before this, or cut off) still goes with a takeover.
    await env.WP_OS_DB.prepare("UPDATE work_card SET description = 'the old words only' WHERE id = ?1").bind(card!.id).run();
    const taken = await scheduleWork(env, "aie_wren", { op: "take_over", card_id: card!.id, reason: "three tries, no report" });
    expect(taken).toMatchObject({ ok: true });
    const brief = await env.WP_OS_DB.prepare("SELECT request_text FROM partner_session WHERE work_card_id = ?1")
      .bind((taken as { session: string }).session)
      .first<string>("request_text");
    expect(brief).toContain("claims: 12 made-up pilots");
  });
});
