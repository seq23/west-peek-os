import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";

/**
 * WHAT REACHES THE OWNER'S INBOX (26 Dec 2026, owner: "i do not want all these emails i want wren and walker to take
 * care of things themselves and not get my permission for all these typs of things").
 */

const read = vi.fn<(...args: unknown[]) => Promise<{ ok: boolean; text: string }>>(async () => ({ ok: false, text: "" }));
const ring = vi.fn<(...args: unknown[]) => Promise<{ ok: true; card: string }>>(async () => ({ ok: true, card: "wc_ring" }));
vi.mock("../src/worker/services/partnerUnderstood", async (original) => ({ ...(await original<object>()), confidentialSeatRead: (...args: unknown[]) => read(...args) }));
vi.mock("../src/worker/services/workSweep", async (original) => ({ ...(await original<object>()), fileChiefTurnOnce: (...args: unknown[]) => ring(...args) }));

import { OWNER_MAIL, OWNER_ADDRESSES } from "../src/shared/email/ownerMail";
import { REACHES_HER } from "../src/worker/services/ownerAsk";
import { partnerByName } from "../src/shared/registry/partners";
import { HOME_FIRM_SCOPE } from "../src/worker/services/authorize";
import { sendPartnerEmail } from "../src/worker/services/execEmail";
import { GRADER_RING_TO } from "../src/worker/effects/emailTransport";
import { gateOwnerMail, type OwnerGateInput } from "../src/worker/services/ownerMailGate";
import { noticeMailKind } from "../src/worker/services/requestReply";

const HER = partnerByName("Sequoia")!.email;
const HIM = partnerByName("Scooter")!.email;

let t: TestDb;
let env: Env;
const posted: Array<{ to: string[]; cc?: string[]; subject: string }> = [];

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).includes("api.resend.com")) throw new Error(`unexpected fetch in test: ${String(url)}`);
    posted.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ id: `re_${posted.length}` }), { status: 200 });
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

beforeEach(() => {
  posted.length = 0;
  read.mockReset().mockResolvedValue({ ok: false, text: "" });
  ring.mockClear();
});

let n = 0;
const note = (kind: string, over: Partial<OwnerGateInput> = {}): OwnerGateInput => {
  n += 1;
  return { kind, to: [HER], subject: `Walker: test note ${n}`, text: `The words of test note ${n}.`, from: "Walker", objectType: "work_card", objectId: `wc_t${n}`, firmScope: HOME_FIRM_SCOPE, ...over };
};
const onThePage = async (objectId: string) =>
  (await t.db.prepare("SELECT title, body, severity, firm_user_id, dedupe_key FROM notification WHERE object_id = ?1").bind(objectId).all<{ title: string; body: string; severity: string; firm_user_id: string; dedupe_key: string }>()).results ?? [];

const inbox = Object.entries(OWNER_MAIL).filter(([, v]) => v.lane === "inbox").map(([k]) => k);
const notInbox = Object.entries(OWNER_MAIL).filter(([k, v]) => v.lane !== "inbox" && k !== "chief_note" && k !== "stuck_after_ladder").map(([k]) => k);

describe("the one gate on mail to the owner", () => {
  it("still emails every kind only the owner can act on", async () => {
    // Money, a sign-in, a legal or LP email, both-partner matters, the agents' limits, an outage, their own request.
    expect(inbox).toEqual(expect.arrayContaining(["approval_request", "money_decision", "fund_deck", "brand_lock_in", "credential_needed", "safety_change", "security", "request_unplaced", "request_result", "partner_message", "standing_request", "owner_step"]));
    for (const kind of inbox) {
      const input = note(kind);
      expect(await gateOwnerMail(env, input), kind).toEqual({ to: [HER], cc: [], held: false });
      expect(await onThePage(input.objectId), kind).toHaveLength(0);
    }
  });

  it("holds receipts, progress, questions, nags and check-ins on the page, once", async () => {
    expect(notInbox).toEqual(expect.arrayContaining(["receipt", "progress", "question", "stuck_note", "relay", "reminder", "confirmation", "daily_note", "watch_checkin", "finished_work"]));
    for (const kind of notInbox) {
      const input = note(kind);
      expect((await gateOwnerMail(env, input)).held, kind).toBe(true);
      // The same note again (an hourly sweep) is not written twice and still is not emailed.
      expect((await gateOwnerMail(env, input)).held, kind).toBe(true);
      const rows = await onThePage(input.objectId);
      expect(rows, kind).toHaveLength(1);
      expect(rows[0]).toMatchObject({ title: input.subject, severity: "INFO", firm_user_id: partnerByName("Sequoia")!.firmUserId });
      expect(rows[0]!.body.startsWith("Kept here, not emailed")).toBe(true);
      expect(rows[0]!.body.endsWith(input.text)).toBe(true);
      expect(rows[0]!.dedupe_key.startsWith("ownermail:")).toBe(true);
    }
  });

  it("covers both developer addresses, whatever their case", async () => {
    expect(OWNER_ADDRESSES.length).toBeGreaterThan(1);
    for (const address of OWNER_ADDRESSES) expect((await gateOwnerMail(env, note("receipt", { to: [address.toUpperCase()] }))).held, "owner address").toBe(true);
  });

  it("leaves an email with anyone else on it exactly as written, whatever its kind", async () => {
    for (const [to, cc] of [[[HIM], []], [[HER], [HIM]], [[HIM], [HER]], [[HER, HIM], []]] as const) {
      const input = note("receipt", { to: [...to], cc: [...cc] });
      expect(await gateOwnerMail(env, input)).toEqual({ to, cc, held: false });
      expect(await onThePage(input.objectId)).toHaveLength(0);
    }
  });

  it("emails the note when the page cannot be written, so nothing is lost", async () => {
    const broken = { ...env, WP_OS_DB: { prepare: (sql: string) => { if (/INSERT INTO notification/.test(sql)) throw new Error("D1 is down"); return env.WP_OS_DB.prepare(sql); } } } as unknown as Env;
    expect(await gateOwnerMail(broken, note("receipt"))).toEqual({ to: [HER], cc: [], held: false });
  });

  it("holds a kind nobody registered and tells Wren", async () => {
    const input = note("a_kind_nobody_wrote_down");
    expect((await gateOwnerMail(env, input)).held).toBe(true);
    expect(await onThePage(input.objectId)).toHaveLength(1);
    expect(ring).toHaveBeenCalledTimes(1);
    expect(ring.mock.calls[0]![1]).toBe("aie_wren");
    // Wren's own note never rings Wren about itself.
    ring.mockClear();
    await gateOwnerMail(env, note("a_kind_nobody_wrote_down", { from: "Wren" }));
    expect(ring).not.toHaveBeenCalled();
  });

  it("tells Wren about a held question or a stopped job, and not about a receipt", async () => {
    await gateOwnerMail(env, note("receipt"));
    expect(ring).not.toHaveBeenCalled();
    await gateOwnerMail(env, note("question"));
    await gateOwnerMail(env, note("stuck_note"));
    expect(ring).toHaveBeenCalledTimes(2);
  });

  it("emails a stuck alarm only when nobody but the owner can act, or when no model can say", async () => {
    read.mockResolvedValue({ ok: true, text: "NO" });
    const fixable = note("stuck_after_ladder");
    expect((await gateOwnerMail(env, fixable)).held, "the agents can fix it").toBe(true);
    expect(await onThePage(fixable.objectId)).toHaveLength(1);
    read.mockResolvedValue({ ok: true, text: "YES" });
    expect((await gateOwnerMail(env, note("stuck_after_ladder"))).held, "only the owner can act").toBe(false);
    read.mockResolvedValue({ ok: false, text: "" });
    expect((await gateOwnerMail(env, note("stuck_after_ladder"))).held, "nobody can say: it is never lost").toBe(false);
  });

  it("lets a model read a chief's own words: only the owner can act sends it, anybody can holds it", async () => {
    read.mockResolvedValue({ ok: true, text: "YES" });
    expect((await gateOwnerMail(env, note("chief_note"))).held).toBe(false);
    read.mockResolvedValue({ ok: true, text: "NO." });
    expect((await gateOwnerMail(env, note("chief_note"))).held).toBe(true);
    expect(ring).not.toHaveBeenCalled();
    // One list of what reaches the owner: the reader is given every line of it, the same one the ask gate uses.
    for (const line of Object.values(REACHES_HER)) expect((read.mock.calls.at(-1)![1] as { prompt: string }).prompt).toContain(line);
  });

  it("holds a chief's note no model could read, and rings Wren instead of asking the owner", async () => {
    for (const answer of [async () => ({ ok: false, text: "" }), async () => ({ ok: true, text: "it depends" }), async () => { throw new Error("no lane"); }]) {
      ring.mockClear();
      read.mockImplementation(answer);
      const input = note("chief_note");
      expect((await gateOwnerMail(env, input)).held).toBe(true);
      expect(await onThePage(input.objectId)).toHaveLength(1);
      expect(ring).toHaveBeenCalledTimes(1);
    }
  });

  const send = (kind: keyof typeof OWNER_MAIL, to: string) => {
    n += 1;
    return sendPartnerEmail(env, {
      kind, to,
      email: { employee: "Wren", what: `gate check ${n}`, tldr: "A test note.", sections: [{ label: "What to know", bullets: ["One line."] }, { label: "Your call", bullets: ["Nothing."] }], details: null },
      objectType: "work_card", objectId: `wc_send${n}`, firmScope: HOME_FIRM_SCOPE, actorId: "aie_wren",
    });
  };

  it("at the real send door: the owner's own result arrives once, a receipt does not leave, and a held note counts as sent", async () => {
    expect(await send("receipt", HER)).toMatchObject({ sent: true, held: true });
    expect(posted).toHaveLength(0);
    expect(await send("request_result", HER)).toMatchObject({ sent: true });
    expect(posted.map((p) => p.to)).toEqual([[HER]]);
    expect(await send("receipt", HIM)).toMatchObject({ sent: true });
    expect(posted.at(-1)!.to).toEqual([HIM]);
  });

  it("a held note about a card still joins the owner's next email to that card", async () => {
    await send("receipt", HER);
    const rows = await t.db.prepare("SELECT to_address FROM email_thread WHERE object_id = ?1").bind(`wc_send${n}`).all<{ to_address: string }>();
    expect(rows.results?.map((r) => r.to_address), "without this row her next email opens a second job").toEqual([HER]);
  });

  it("reads a job notice the right way: the finished result goes, got-it, stages and stops do not", () => {
    expect(noticeMailKind({ kind: "DONE", cause: "x" }, "DONE")).toBe("request_result");
    expect(noticeMailKind({ kind: "PREVIEW", cause: "x" }, "BLOCKED")).toBe("request_result");
    expect(noticeMailKind({ kind: "RECEIVED", cause: "x" }, "DONE")).toBe("receipt");
    expect(noticeMailKind({ kind: "PLAN", cause: "fyi:going ahead" }, "BLOCKED")).toBe("progress");
    expect(noticeMailKind({ kind: "PLAN", cause: "needs a pick" }, "BLOCKED")).toBe("question");
    expect(noticeMailKind({ kind: "QUESTION", cause: "x" }, "BLOCKED")).toBe("question");
    expect(noticeMailKind({ kind: "STUCK", cause: "x" }, "BLOCKED")).toBe("stuck_note");
    expect(noticeMailKind(undefined, "DONE")).toBe("request_result");
    expect(noticeMailKind(undefined, "BLOCKED", true)).toBe("stuck_note");
    expect(noticeMailKind(undefined, "BLOCKED", false)).toBe("question");
  });
});

/*
 * THE SENDER REGISTRY. A kind is required by the type of every send door, so a new note without one does not compile.
 * What the type cannot see is a new way out of the building that skips the doors. This reads the source for that.
 */
describe("every sender that can reach the owner is registered", () => {
  const root = join(__dirname, "..", "src");
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => { const path = join(dir, name); return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : []; });
  const source = new Map(files(root).map((path) => [path.slice(root.length + 1), readFileSync(path, "utf8")]));

  it("only three files can put mail on a wire", () => {
    const wire = [...source].filter(([, text]) => /^import [^\n]*\bsendVia(Resend|Cloudflare)\b/m.test(text) || /await import\([^)]*(resendClient|cloudflareEmailClient)/.test(text)).map(([path]) => path).sort();
    // executor.ts: an approved external effect. previewApproval.ts: the release of an approved preview. execEmail.ts: the doors.
    expect(wire).toEqual(["worker/effects/executor.ts", "worker/services/execEmail.ts", "worker/services/previewApproval.ts"]);
  });

  it("every send door asks the gate, but the one a person presses and the grader's TEST to its fixed address", () => {
    const doors = source.get("worker/services/execEmail.ts")!.split(/^export async function /m).slice(1).map((chunk) => ({ name: chunk.slice(0, chunk.indexOf("(")), body: chunk.slice(0, chunk.indexOf("\n}\n")) })).filter((f) => f.name.startsWith("send"));
    expect(doors.map((d) => d.name).sort()).toEqual(["sendDeveloperAlarm", "sendDeveloperNotice", "sendFirmUserCopy", "sendGraderRing", "sendPartnerEmail", "sendPartnersEmail", "sendPartnersLetter"]);
    expect(doors.filter((d) => !d.body.includes("gateOwnerMail(env")).map((d) => d.name).sort()).toEqual(["sendFirmUserCopy", "sendGraderRing"]);
    // The grader's door skips the gate only because it cannot reach her: its one address is fixed in code, takes no recipient, and is not hers.
    const ringDoor = doors.find((d) => d.name === "sendGraderRing")!.body;
    expect(ringDoor).toContain("const payload = { to: GRADER_RING_TO, ");
    expect(ringDoor).toContain("input: { employee: string; nonce: string; word: string }");
    expect(OWNER_ADDRESSES.map((a) => a.toLowerCase())).not.toContain(GRADER_RING_TO);
  });

  it("every registered kind says where it goes and why", () => {
    for (const [kind, rule] of Object.entries(OWNER_MAIL)) {
      expect(["inbox", "page", "friday"], kind).toContain(rule.lane);
      expect(rule.why.length, kind).toBeGreaterThan(10);
    }
  });
});
