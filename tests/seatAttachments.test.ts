import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import type { Actor } from "../src/worker/services/authorize";
import { runAi, type RunAiInput } from "../src/worker/ai/runAi";
import { claimRun, reapSeatRuns, recordHeartbeat, reportRun, type Seat, type SeatRunRow } from "../src/worker/ai/subscriptionSeats";
import { attachmentCapability, attachmentRefusal, capabilitiesAllow, MAX_ATTACHMENT_BYTES, safeLabel } from "../src/worker/ai/seatAttachments";
import { handleSubscriptionSeatAttachment, handleSubscriptionSeatClaim } from "../src/worker/services/subscriptionSeats";
import {
  attachmentNote,
  capabilitiesFromProof,
  claudeAttachArgs,
  codexAttachArgs,
  mergeProof,
  missingCapability,
  PROOF_MAX_AGE_MS,
  readProof,
  safeFileName,
  writeProof,
} from "../scripts/lib/seat-attachments.mjs";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";

/**
 * A SUBSCRIPTION SEAT MAY BE HANDED A PICTURE OR A DOCUMENT — BUT ONLY BY A CLAIMER THAT PROVED IT CAN READ ONE (0249, 1 Oct 2026).
 *
 * Why: the owner's rule is that when Claude Code is out of usage, Codex takes the work — any work. Work carrying a deck
 * was the exception, because the queue carries text and an adapter that dropped a file would answer confidently about
 * something it never saw. The transport is built here; routing to a seat for files only switches on where the Mac's own
 * probe proved the seat can read that kind, and the claimer declares exactly that from the proof file the probe writes.
 *
 * PROVEN HERE (local D1, a fake R2 bucket, a simulated claimer): who is offered a file and who is not; that the bytes
 * reach only the device holding the run; that the files are gone when the run ends; that oversize and wrong-type files
 * are refused before anything is stored; and that the Mac-side proof file turns into capabilities only when fresh and true.
 *
 * NOT PROVEN HERE, labelled in the ledger: that `codex exec -i` or `claude -p` actually read a file on the owner's Mac
 * (the probe does that), and anything about how large a real deck behaves against the queue's timings.
 */

let t: TestDb;
const MP_ACTOR: Actor = { type: "HUMAN", firmUserId: "fu_scooter_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] };
const DECK = { mediaType: "application/pdf", dataBase64: btoa("%PDF-1.4 a small deck"), label: "Q3 deck.pdf" };
// Real PNG signature bytes, so the byte check passes and the capability tests test capabilities (review of #575).
const PICTURE = { mediaType: "image/png", dataBase64: btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13) + "IHDR a small picture"), label: "screenshot.png" };

function fakeBucket() {
  const store = new Map<string, Uint8Array>();
  return {
    store,
    put: async (key: string, body: ArrayBuffer | Uint8Array | string) => {
      store.set(key, typeof body === "string" ? new TextEncoder().encode(body) : body instanceof Uint8Array ? body : new Uint8Array(body));
      return { key };
    },
    get: async (key: string) => {
      const b = store.get(key);
      return b ? { arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) } : null;
    },
    delete: async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
  };
}
let bucket = fakeBucket();
const env = (): Env => makeTestEnv(t.db, { OPENROUTER_API_KEY: "or", WP_ANTHROPIC_API_KEY: "ant", GEMINI_API_KEY: "g", OPENAI_API_KEY: "o", WP_OS_DOCUMENTS: bucket as never } as Partial<Env>);

/** A seat that checked in, declaring exactly these capabilities. */
const awake = (seat: Seat, capabilities: string[]): Promise<void> => recordHeartbeat(env(), { seat, deviceId: "mac-test", hostname: "her-mac", capabilities });

/*
 * PUBLIC content (3 Nov 2026): Codex on her ChatGPT plan sees public content only, so the capability
 * gate is exercised on a call declared public. The same call marked confidential is proved below never
 * to reach the Codex seat at all.
 */
const DOC_CALL = (documents = [DECK], images?: Array<typeof PICTURE>, confidential = false): RunAiInput => ({
  purpose: "read the event flyer",
  actor: MP_ACTOR,
  inputs: ["Summarise this flyer."],
  sensitivity: "INTERNAL" as never,
  documents,
  ...(images ? { images } : {}),
  budgetContext: confidential ? { expectedOutputTokens: 200, judgement: true, confidential: true } : { expectedOutputTokens: 200, judgement: true, publicModelApproved: true },
  routing: { category: "OPERATIONS" as const, taskClass: "employee-work" },
});

function claimerThatReads(seats: Seat[], opts: { answer?: string } = {}): { stop: () => Promise<void>; handled: SeatRunRow[]; seenBytes: string[] } {
  const handled: SeatRunRow[] = [];
  const seenBytes: string[] = [];
  let live = true;
  const loop = (async () => {
    while (live) {
      const run = await claimRun(env(), "mac-test", seats, new Date(), ["ANSWER"], false);
      if (!run) {
        await new Promise((r) => setTimeout(r, 20));
        continue;
      }
      handled.push(run);
      // Fetch the files exactly as the real claimer does: through the download route, as the holding device.
      for (const a of JSON.parse(run.attachments_json ?? "[]") as Array<{ n: number }>) {
        const res = await download(run.id, "mac-test", a.n);
        seenBytes.push(res.status === 200 ? new TextDecoder().decode(await res.arrayBuffer()) : `HTTP ${res.status}`);
      }
      await reportRun(env(), { runId: run.id, deviceId: "mac-test", outputText: opts.answer ?? `SEAT READ THE FILE (${run.seat})` });
    }
  })();
  return { handled, seenBytes, stop: async () => { live = false; await loop; } };
}

async function download(runId: string, deviceId: string, n: number, email = SUBSCRIPTION_CLAIMER_EMAIL): Promise<Response> {
  return handleSubscriptionSeatAttachment({
    env: env(),
    request: new Request(`https://os.test/api/subscription-seats/attachment?run_id=${runId}&device_id=${deviceId}&n=${n}`),
    identity: { email, roles: [], firmUserId: "fu_claimer", firmScopes: ["west-peek"] },
  } as never);
}

const rows = async () => ((await t.db.prepare("SELECT * FROM subscription_seat_run ORDER BY created_at").all()).results ?? []) as unknown as SeatRunRow[];

async function setLever(lever: "FREE_ONLY" | "MODERATE"): Promise<void> {
  await t.db
    .prepare(
      `INSERT INTO budget_policy (id, firm_scope, cost_mode, privacy_mode, daily_cap_usd, per_run_cap_usd, honours_pins, prefers_frontier, spend_lever, defer_non_critical, set_by)
       VALUES (?1, 'west-peek', 'NORMAL', 'FRONTIER', 500, 500, 1, 0, ?2, 0, 'fu_sequoia_taylor')`,
    )
    .bind(`bp_seatfiles_${crypto.randomUUID()}`, lever)
    .run();
}

beforeAll(async () => {
  t = await createTestDb();
  // FRONTIER privacy, so a private call is routed to real lanes (the default test policy is LOCKDOWN, which answers locally).
  await setLever("MODERATE");
});
afterAll(async () => {
  await disposeTestDb(t);
});
beforeEach(async () => {
  bucket = fakeBucket();
  await t.db.prepare("DELETE FROM subscription_seat_device").run();
  await t.db.prepare("DELETE FROM subscription_seat_run").run();
  await t.db.prepare("DELETE FROM provider_lane_health").run();
  // Each case starts with an empty run log: the router re-ranks a duty kind's lanes from it (13 Nov 2026).
  await t.db.prepare("DELETE FROM ai_run_routing").run();
  // Her agy/Codex switch starts OFF, as in production (her rulings 10 Dec 2026).
  await backupSwitch(false);
});
/** Her agy and Codex switch on the AI controls page. Off: Codex is never in a row; on: it comes last. */
const backupSwitch = (on: boolean) => t.db.prepare("UPDATE owner_operating_control SET backup_lanes = ?1, backup_lanes_changed_at = datetime('now') WHERE id = 1").bind(on ? 1 : 0).run();

describe("the pure rules", () => {
  it("a capability is declared per seat and kind, and an unreadable declaration means no", () => {
    expect(attachmentCapability("codex", "image")).toBe("read_image:codex");
    expect(capabilitiesAllow(JSON.stringify(["web_search", "read_document:codex"]), "codex", "document")).toBe(true);
    expect(capabilitiesAllow(JSON.stringify(["read_document:codex"]), "claude_code", "document"), "another seat's proof is not this seat's").toBe(false);
    expect(capabilitiesAllow("not json", "codex", "image")).toBe(false);
    expect(capabilitiesAllow(null, "codex", "image")).toBe(false);
  });

  it("a file name cannot climb out of a directory or look like a flag", () => {
    expect(safeLabel("../../etc/passwd", 0, "application/pdf")).toBe("1-passwd.pdf");
    expect(safeLabel("--dangerous.png", 1, "image/png")).toBe("2-dangerous.png");
    expect(safeFileName("../../../.ssh/id_rsa", 0)).toBe("id_rsa");
    expect(safeFileName("-rf", 0)).toBe("rf");
    expect(safeFileName("", 2)).toBe("file-3");
  });

  it("size, count and type are bounded before anything is stored", () => {
    const big = "A".repeat(Math.ceil(((MAX_ATTACHMENT_BYTES + 10) * 4) / 3));
    expect(attachmentRefusal([{ kind: "document", mediaType: "application/pdf", dataBase64: big }])).toMatch(/over 8 MB/);
    expect(attachmentRefusal([{ kind: "document", mediaType: "application/vnd.ms-powerpoint", dataBase64: "QQ==" }])).toMatch(/document type/);
    expect(attachmentRefusal([{ kind: "image", mediaType: "image/tiff", dataBase64: "QQ==" }])).toMatch(/image type/);
    expect(attachmentRefusal(Array.from({ length: 6 }, () => ({ kind: "image" as const, mediaType: "image/png", dataBase64: "QQ==" })))).toMatch(/more than 5/);
    expect(attachmentRefusal([{ kind: "document", mediaType: "application/pdf", dataBase64: DECK.dataBase64 }])).toBeNull();
  });
});

describe("the Mac side: a seat declares only what its own probe proved", () => {
  const now = Date.parse("2026-10-02T12:00:00Z");

  const E = (ok: boolean, at = "2026-10-02T11:00:00Z") => ({ ok, at });

  it("a fresh proof becomes capabilities, per seat and kind", () => {
    const proof = { at: "2026-10-02T11:00:00Z", seats: { codex: { image: E(true), pdf: E(false) }, claude_code: { image: E(true), pdf: E(true) } } };
    expect(capabilitiesFromProof(proof, now).sort()).toEqual(["read_document:claude_code", "read_image:claude_code", "read_image:codex"]);
  });

  it("no proof, an unreadable proof, a stale entry, an unstamped entry and an entry from the future declare nothing", () => {
    expect(capabilitiesFromProof(null, now)).toEqual([]);
    expect(capabilitiesFromProof({ seats: { codex: { image: true } } } as never, now), "the old boolean shape earns nothing").toEqual([]);
    expect(capabilitiesFromProof({ at: "x", seats: { codex: { image: E(true, new Date(now - PROOF_MAX_AGE_MS - 1000).toISOString()) } } }, now)).toEqual([]);
    expect(capabilitiesFromProof({ at: "x", seats: { codex: { image: { ok: true } } } } as never, now)).toEqual([]);
    expect(capabilitiesFromProof({ at: "x", seats: { codex: { image: E(true, new Date(now + 3_600_000).toISOString()) } } }, now)).toEqual([]);
  });

  it("each seat-and-kind ages on its OWN clock: re-probing one never freshens another", () => {
    const old = new Date(now - PROOF_MAX_AGE_MS + 3_600_000).toISOString(); // 29 days and 23 hours old
    const first = mergeProof(null, [{ seat: "codex", kind: "pdf", status: "PROVEN" }], now - PROOF_MAX_AGE_MS + 3_600_000);
    const second = mergeProof(first, [{ seat: "codex", kind: "image", status: "PROVEN" }, { seat: "codex", kind: "pdf", status: "UNTESTED" }], now);
    expect(second.seats.codex!.pdf!.at, "the untested entry keeps its own age").toBe(old);
    expect(second.seats.codex!.image!.at).toBe(new Date(now).toISOString());
    const twoHoursLater = now + 2 * 3_600_000;
    expect(capabilitiesFromProof(second, twoHoursLater), "the pdf proof has expired by itself; the image proof has not").toEqual(["read_image:codex"]);
  });

  it("a probe run is folded in: PROVEN sets, FAILED withdraws, UNTESTED changes nothing", () => {
    const first = mergeProof(null, [{ seat: "codex", kind: "image", status: "PROVEN" }, { seat: "codex", kind: "pdf", status: "PROVEN" }], now);
    expect(first.seats.codex).toEqual({ image: E(true, new Date(now).toISOString()), pdf: E(true, new Date(now).toISOString()) });
    const second = mergeProof(first, [{ seat: "codex", kind: "image", status: "UNTESTED" }, { seat: "codex", kind: "pdf", status: "FAILED" }], now + 1000);
    expect(second.seats.codex!.image!.ok, "a plan out of usage says nothing").toBe(true);
    expect(second.seats.codex!.pdf!.ok, "a failed re-read withdraws").toBe(false);
  });

  it("the proof file round-trips on disk and is private", () => {
    const home = mkdtempSync(path.join(tmpdir(), "wp-proof-"));
    try {
      expect(readProof(home)).toBeNull();
      writeProof(mergeProof(null, [{ seat: "claude_code", kind: "pdf", status: "PROVEN" }]), home);
      expect(capabilitiesFromProof(readProof(home))).toEqual(["read_document:claude_code"]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("a run's files are refused unless the claimer holds EVERY capability they need", () => {
    const held = ["web_search", "read_image:codex"];
    expect(missingCapability("codex", [{ kind: "image" }], held)).toBeNull();
    expect(missingCapability("codex", [{ kind: "image" }, { kind: "document" }], held)).toBe("read_document:codex");
    expect(missingCapability("claude_code", [{ kind: "image" }], held)).toBe("read_image:claude_code");
  });

  it("Codex gets pictures with -i and documents by path; Claude reads everything by path with Read; the note says which", () => {
    const files = [{ kind: "image" as const, path: "/t/1-a.png", name: "1-a.png" }, { kind: "document" as const, path: "/t/2-b.pdf", name: "2-b.pdf" }];
    expect(codexAttachArgs(files, "P")).toEqual(["exec", "--skip-git-repo-check", "--sandbox", "read-only", "-i", "/t/1-a.png", "P"]);
    expect(claudeAttachArgs("P")).toEqual(["-p", "P", "--allowedTools", "Read"]);
    expect(attachmentNote("codex", files)).toMatch(/attached image "1-a.png"/);
    expect(attachmentNote("codex", files)).toMatch(/\.\/2-b\.pdf in the current directory/);
    expect(attachmentNote("claude_code", files)).toMatch(/\.\/1-a\.png in the current directory/);
    expect(attachmentNote("codex", files)).toMatch(/say so plainly if one cannot be read/);
  });
});

describe("the router: a file goes to a seat only if that seat's claimer proved it can read the kind", () => {
  it("returns the current backup switch to an idle Codex answer claimer", async () => {
    const claim = () => handleSubscriptionSeatClaim({
      env: env(),
      identity: { email: SUBSCRIPTION_CLAIMER_EMAIL, roles: [] },
      request: new Request("https://os.test/api/subscription-seats/claim", {
        method: "POST",
        body: JSON.stringify({ device_id: "mac-test", seats: ["codex"] }),
      }),
    } as never).then((response) => response.json());
    expect(await claim()).toMatchObject({ run: null, backup_lanes_on: false });
    await backupSwitch(true);
    expect(await claim()).toMatchObject({ run: null, backup_lanes_on: true });
  });

  it("identifies missing document proof on an awake seat when no route can take the deck", async () => {
    await setLever("FREE_ONLY");
    try {
      await awake("claude_code", ["web_search"]);
      const { run } = await runAi(env(), DOC_CALL([DECK], undefined, true), {
        fetchImpl: async () => { throw new Error("no provider should be called"); },
      });
      expect(run.status).toBe("PREFLIGHT_BLOCKED");
      expect(run.failure_reason).toMatch(/Claude Code.*awake.*document.*proof/i);
      expect(await rows()).toEqual([]);
    } finally {
      await setLever("MODERATE");
    }
  });

  it("a seat that PROVED document reading serves a document call at $0; the bytes reach the holder; the files are deleted after", async () => {
    // A document read is READING (kind 3, draft 3): its only Worker seat is Claude Code.
    await awake("claude_code", [attachmentCapability("claude_code", "document")]);
    const c = claimerThatReads(["claude_code"]);
    const { run } = await runAi(env(), DOC_CALL());
    await c.stop();
    expect(run.status).toBe("COMPLETED");
    expect(run.output_text).toContain("SEAT READ THE FILE (claude_code)");
    expect(run.model).toBe("claude-code-local");
    expect(c.seenBytes).toEqual(["%PDF-1.4 a small deck"]);
    const [row] = await rows();
    expect(row!.status).toBe("REPORTED");
    expect(JSON.parse(row!.attachments_json!)[0]).toMatchObject({ n: 0, kind: "document", media_type: "application/pdf" });
    expect(row!.attachments_cleared_at, "the files were removed when the run ended").not.toBeNull();
    expect(bucket.store.size, "nothing is left in R2").toBe(0);
  }, 60_000);

  it("a CONFIDENTIAL document takes the LP row (draft 3): Claude Code first, Codex only with her switch on, as its last backup and only with proof, and never a free lane — a document cannot be masked", async () => {
    const asked: string[] = [];
    const noVendor = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      let model = "";
      try { model = String((JSON.parse(String(init?.body ?? "{}")) as { model?: string }).model ?? ""); } catch { /* not JSON */ }
      asked.push(`${new URL(url).host} ${model}`);
      return new Response("{}", { status: 500 });
    }) as unknown as typeof fetch;
    const confidential = DOC_CALL([DECK], undefined, true);
    // SWITCH OFF (the default): Claude away, Codex awake and proved it reads documents: Codex is never parked the file.
    await awake("codex", [attachmentCapability("codex", "document")]);
    const off = claimerThatReads(["codex"]);
    const { run: offRun } = await runAi(env(), { ...confidential, budgetContext: { ...confidential.budgetContext, important: true } }, { fetchImpl: noVendor });
    await off.stop();
    expect(await rows(), "switch off: nothing was parked for her Codex").toEqual([]);
    expect(offRun.status).not.toBe("COMPLETED");
    expect(offRun.output_text ?? "").not.toContain("SEAT READ THE FILE");
    // SWITCH ON: Codex, last in the LP row (every paid lane here fails), reads it.
    await backupSwitch(true);
    const c = claimerThatReads(["codex"]);
    const { run } = await runAi(env(), { ...confidential, budgetContext: { ...confidential.budgetContext, important: true } }, { fetchImpl: noVendor });
    await c.stop();
    expect((await rows()).map((r) => r.seat)).toEqual(["codex"]);
    expect(run.output_text).toContain("SEAT READ THE FILE (codex)");
    // With Claude Code awake and able to read it, Claude takes it and Codex is not asked.
    await t.db.prepare("DELETE FROM subscription_seat_run").run();
    await awake("claude_code", [attachmentCapability("claude_code", "document")]);
    const c3 = claimerThatReads(["claude_code", "codex"]);
    await runAi(env(), confidential, { fetchImpl: noVendor });
    await c3.stop();
    expect((await rows()).map((r) => r.seat)).toEqual(["claude_code"]);
    // Both seats gone: the LP row's masked free step is skipped for a document, so no FREE lane ever sees the file
    // (a paid no-training lane the spend lever allows may still be tried, exactly as before draft 3).
    await t.db.prepare("DELETE FROM subscription_seat_run").run();
    await t.db.prepare("DELETE FROM subscription_seat_device").run();
    const { run: none } = await runAi(env(), confidential, { fetchImpl: noVendor });
    expect(none.status).not.toBe("COMPLETED");
    for (const a of asked) {
      expect(a, "never Gemini free").not.toMatch(/^generativelanguage/);
      expect(a, "never a :free model").not.toMatch(/:free$/);
      expect(a, "never Workers AI").not.toMatch(/@cf\//);
    }
  }, 90_000);

  it("a seat that did NOT prove it is never parked the file — the call never touches the queue", async () => {
    await awake("codex", ["web_search"]);
    const c = claimerThatReads(["codex"]);
    const { run } = await runAi(env(), DOC_CALL(), { fetchImpl: (async () => new Response(JSON.stringify({ choices: [{ message: { content: "VENDOR" } }], usage: {} }), { status: 200 })) as unknown as typeof fetch });
    await c.stop();
    expect(await rows(), "nothing was parked").toEqual([]);
    expect(bucket.store.size).toBe(0);
    expect(run.output_text ?? "").not.toContain("SEAT READ THE FILE");
  }, 60_000);

  it("proof for pictures is not proof for documents: a call carrying both needs both", async () => {
    const { bytesAre } = await import("../src/worker/ai/seatAttachments");
    expect(bytesAre(PICTURE.mediaType, PICTURE.dataBase64), "the picture passes the byte check, so only the capability rule can refuse it").toBe(true);
    await awake("codex", [attachmentCapability("codex", "image")]);
    const c = claimerThatReads(["codex"]);
    await runAi(env(), DOC_CALL([DECK], [PICTURE]), { fetchImpl: (async () => new Response("{}", { status: 500 })) as unknown as typeof fetch });
    await c.stop();
    expect(await rows()).toEqual([]);
  }, 60_000);

  it("an oversize file is refused before anything is stored", async () => {
    await awake("codex", [attachmentCapability("codex", "document")]);
    const c = claimerThatReads(["codex"]);
    const big = { ...DECK, dataBase64: "A".repeat(Math.ceil(((MAX_ATTACHMENT_BYTES + 100) * 4) / 3)) };
    const { run } = await runAi(env(), DOC_CALL([big]), { fetchImpl: (async () => new Response("{}", { status: 500 })) as unknown as typeof fetch });
    await c.stop();
    expect(run.status).not.toBe("COMPLETED");
    expect(bucket.store.size).toBe(0);
    expect(await rows()).toEqual([]);
  }, 60_000);
});

describe("the adapter is its own wall — it refuses a file for a seat that did not prove it, whoever called it", () => {
  const complete = async (seat: Seat, req: Record<string, unknown>) => {
    const { createSubscriptionSeatAdapter } = await import("../src/worker/ai/providers/subscriptionSeat");
    return createSubscriptionSeatAdapter({ env: env(), seat, modelAccess: "PRIVATE_MODEL_ONLY", waitMs: 50, pollMs: 5 }).complete({ purpose: "p", inputs: ["x"], model: null, ...req } as never);
  };

  it("no proof for documents: provider_cannot_read_documents, nothing stored, nothing parked", async () => {
    await awake("codex", [attachmentCapability("codex", "image")]);
    await expect(complete("codex", { documents: [DECK] })).rejects.toThrow(/provider_cannot_read_documents:codex/);
    expect(bucket.store.size).toBe(0);
    expect(await rows()).toEqual([]);
  });

  it("no proof for pictures: provider_cannot_see_images", async () => {
    await awake("codex", [attachmentCapability("codex", "document")]);
    await expect(complete("codex", { images: [PICTURE] })).rejects.toThrow(/provider_cannot_see_images:codex/);
    expect(await rows()).toEqual([]);
  });

  it("proof, but a wrong type: refused by the bounds before it is stored", async () => {
    await awake("codex", [attachmentCapability("codex", "document")]);
    await expect(complete("codex", { documents: [{ ...DECK, mediaType: "application/vnd.ms-powerpoint" }] })).rejects.toThrow(/document type/);
    expect(bucket.store.size).toBe(0);
  });

  it("proof, but nowhere to store the file: a capability refusal, not a silent drop", async () => {
    await awake("codex", [attachmentCapability("codex", "document")]);
    const { createSubscriptionSeatAdapter } = await import("../src/worker/ai/providers/subscriptionSeat");
    const noStore = makeTestEnv(t.db, {} as Partial<Env>);
    await expect(createSubscriptionSeatAdapter({ env: noStore, seat: "codex", modelAccess: "PRIVATE_MODEL_ONLY", waitMs: 50, pollMs: 5 }).complete({ purpose: "p", inputs: ["x"], model: null, documents: [DECK] } as never)).rejects.toThrow(/provider_cannot_read_documents:codex.*no document store/);
  });
});

describe("the queue and the download route", () => {
  async function parkWithFile(): Promise<string> {
    await awake("codex", [attachmentCapability("codex", "document")]);
    const { putSeatAttachments } = await import("../src/worker/ai/seatAttachments");
    const { parkRun } = await import("../src/worker/ai/subscriptionSeats");
    const id = `ccr_${crypto.randomUUID()}`;
    const attachments = await putSeatAttachments(env(), id, [{ kind: "document", mediaType: DECK.mediaType, dataBase64: DECK.dataBase64, label: DECK.label }]);
    await parkRun(env(), { id, attachments, seat: "codex", purpose: "p", prompt: "x", modelAccess: "PRIVATE_MODEL_ONLY" });
    return id;
  }

  it("a device that never declared the capability is never handed the run — judged from ITS stored capabilities, not a flag it sends", async () => {
    await parkWithFile();
    await recordHeartbeat(env(), { seat: "codex", deviceId: "plain-mac", capabilities: ["web_search"] });
    expect(await claimRun(env(), "plain-mac", ["codex"], new Date(), ["ANSWER"], true)).toBeNull();
    expect((await claimRun(env(), "mac-test", ["codex"], new Date(), ["ANSWER"], false))?.attachments_json).toBeTruthy();
  });

  it("proof for pictures does not let a device claim a PDF run, and another seat's proof does not count", async () => {
    await parkWithFile(); // a document run on codex
    await recordHeartbeat(env(), { seat: "codex", deviceId: "image-mac", capabilities: [attachmentCapability("codex", "image")] });
    await recordHeartbeat(env(), { seat: "codex", deviceId: "other-seat-mac", capabilities: [attachmentCapability("claude_code", "document")] });
    expect(await claimRun(env(), "image-mac", ["codex"], new Date(), ["ANSWER"])).toBeNull();
    expect(await claimRun(env(), "other-seat-mac", ["codex"], new Date(), ["ANSWER"])).toBeNull();
    expect((await rows())[0]!.status, "the run is still waiting for a capable device").toBe("QUEUED");
    expect((await claimRun(env(), "mac-test", ["codex"], new Date(), ["ANSWER"]))?.claimed_by).toBe("mac-test");
  });

  it("a run carrying a picture AND a PDF needs proof for BOTH — proof for one is not enough", async () => {
    await awake("codex", [attachmentCapability("codex", "document"), attachmentCapability("codex", "image")]);
    const { putSeatAttachments } = await import("../src/worker/ai/seatAttachments");
    const { parkRun } = await import("../src/worker/ai/subscriptionSeats");
    const id = `ccr_${crypto.randomUUID()}`;
    const attachments = await putSeatAttachments(env(), id, [
      { kind: "document", mediaType: DECK.mediaType, dataBase64: DECK.dataBase64, label: "d.pdf" },
      { kind: "image", mediaType: PICTURE.mediaType, dataBase64: PICTURE.dataBase64, label: "p.png" },
    ]);
    await parkRun(env(), { id, attachments, seat: "codex", purpose: "p", prompt: "x", modelAccess: "PRIVATE_MODEL_ONLY" });
    await recordHeartbeat(env(), { seat: "codex", deviceId: "doc-only-mac", capabilities: [attachmentCapability("codex", "document")] });
    expect(await claimRun(env(), "doc-only-mac", ["codex"], new Date(), ["ANSWER"])).toBeNull();
    expect((await claimRun(env(), "mac-test", ["codex"], new Date(), ["ANSWER"]))?.id).toBe(id);
  });

  it("a run the device cannot take does not block the ordinary run behind it", async () => {
    await parkWithFile();
    const { parkRun } = await import("../src/worker/ai/subscriptionSeats");
    const plain = await parkRun(env(), { seat: "codex", purpose: "p", prompt: "plain", modelAccess: "PRIVATE_MODEL_ONLY" });
    await recordHeartbeat(env(), { seat: "codex", deviceId: "plain-mac", capabilities: [] });
    expect((await claimRun(env(), "plain-mac", ["codex"], new Date(), ["ANSWER"]))?.id).toBe(plain);
  });

  it("files already stored are deleted when a later upload fails, and when the row cannot be written", async () => {
    const { putSeatAttachments } = await import("../src/worker/ai/seatAttachments");
    let puts = 0;
    const flaky = { ...fakeBucket(), put: async (k: string, b: Uint8Array) => { puts += 1; if (puts === 2) throw new Error("R2 down"); bucket.store.set(k, b); return { key: k }; } };
    const e = makeTestEnv(t.db, { WP_OS_DOCUMENTS: Object.assign(flaky, { delete: bucket.delete, get: bucket.get }) as never } as Partial<Env>);
    await expect(
      putSeatAttachments(e, "ccr_x", [
        { kind: "document", mediaType: DECK.mediaType, dataBase64: DECK.dataBase64, label: "a.pdf" },
        { kind: "document", mediaType: DECK.mediaType, dataBase64: DECK.dataBase64, label: "b.pdf" },
      ]),
    ).rejects.toThrow(/R2 down/);
    expect(bucket.store.size, "the first file did not stay behind").toBe(0);

    // The row cannot be written (the run id collides with an existing row): the stored files go too.
    await awake("codex", [attachmentCapability("codex", "document")]);
    const { createSubscriptionSeatAdapter } = await import("../src/worker/ai/providers/subscriptionSeat");
    const realUuid = crypto.randomUUID;
    (crypto as { randomUUID: () => string }).randomUUID = () => "fixed-id";
    try {
      const { parkRun } = await import("../src/worker/ai/subscriptionSeats");
      await parkRun(env(), { id: "ccr_fixed-id", seat: "codex", purpose: "p", prompt: "x", modelAccess: "PRIVATE_MODEL_ONLY" });
      await expect(createSubscriptionSeatAdapter({ env: env(), seat: "codex", modelAccess: "PRIVATE_MODEL_ONLY", waitMs: 50, pollMs: 5 }).complete({ purpose: "p", inputs: ["x"], model: null, documents: [DECK] } as never)).rejects.toThrow();
    } finally {
      (crypto as { randomUUID: () => string }).randomUUID = realUuid;
    }
    expect(bucket.store.size, "no orphan is left in R2 when parking fails").toBe(0);
  });

  it("only the HOLDING device is given the bytes; another device, an unclaimed run and a missing file number get 404", async () => {
    const id = await parkWithFile();
    expect((await download(id, "mac-test", 0)).status, "not claimed yet").toBe(404);
    await claimRun(env(), "mac-test", ["codex"], new Date(), ["ANSWER"], false);
    expect((await download(id, "other-mac", 0)).status, "not the holder").toBe(404);
    expect((await download(id, "mac-test", 3)).status, "no such file").toBe(404);
    const ok = await download(id, "mac-test", 0);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/pdf");
    expect(new TextDecoder().decode(await ok.arrayBuffer())).toBe("%PDF-1.4 a small deck");
    expect((await download(id, "mac-test", 0, "someone@example.com")).status, "a stranger is refused outright").toBe(403);
  });

  it("a corrupt file list is unknown: nothing deleted, never stamped cleared, no device offered it, and the sweep skips it", async () => {
    const id = await parkWithFile();
    const goodId = await parkWithFile();
    expect(bucket.store.size).toBe(2);
    const { clearRunAttachments, clearEndedAttachments, readRefs } = await import("../src/worker/ai/seatAttachments");
    expect(readRefs("{not json", id), "corrupt JSON").toBeNull();
    expect(readRefs('{"key":"x"}', id), "not a list").toBeNull();
    expect(readRefs('[{"n":0}]', id), "an entry with no key").toBeNull();
    expect(readRefs(null, id)).toEqual([]);
    // A queued run whose list went corrupt is never handed to a device that only proved documents.
    await t.db.prepare("UPDATE subscription_seat_run SET attachments_json = '[{\"n\":0}' WHERE id = ?1").bind(id).run();
    await t.db.prepare("UPDATE subscription_seat_run SET status = 'ABANDONED' WHERE id = ?1").bind(goodId).run();
    expect(await claimRun(env(), "mac-test", ["codex"], new Date(), ["ANSWER"], false), "unknown files are not offered").toBeNull();
    // Ended, beside a second ended run whose list is readable: the sweep clears that one and leaves the corrupt one alone.
    await t.db.prepare("UPDATE subscription_seat_run SET status = 'ABANDONED' WHERE id = ?1").bind(id).run();
    await clearRunAttachments(env(), id);
    expect(await clearEndedAttachments(env()), "only the readable list is cleared").toBe(1);
    expect((await rows()).find((r) => r.id === id)!.attachments_cleared_at, "unknown is not cleared").toBeNull();
    expect((await rows()).find((r) => r.id === goodId)!.attachments_cleared_at, "the readable run is cleared").not.toBeNull();
    expect([...bucket.store.keys()].map((k) => k.startsWith(`seat-attachments/${id}/`)), "only the readable run's file was deleted").toEqual([true]);
    // Valid JSON that is still unknown ([{"n":0}]) is left out by the sweep's own query, so it can never starve real runs.
    await t.db.prepare("UPDATE subscription_seat_run SET attachments_json = '[{\"n\":0}]' WHERE id = ?1").bind(id).run();
    expect(await clearEndedAttachments(env())).toBe(0);
    expect((await rows()).find((r) => r.id === id)!.attachments_cleared_at).toBeNull();
    expect(bucket.store.size).toBe(1);
    // STARVATION: fifty-five unknown lists ahead of a real ended run never hold the sweep's fifty slots.
    const cols = ((await t.db.prepare("PRAGMA table_info(subscription_seat_run)").all<{ name: string }>()).results ?? []).map((c) => c.name);
    const list = cols.map((c) => (c === "id" ? "?2" : c === "created_at" ? "'2000-01-01T00:00:00.000Z'" : c)).join(", ");
    for (let i = 0; i < 55; i++) await t.db.prepare(`INSERT INTO subscription_seat_run (${cols.join(", ")}) SELECT ${list} FROM subscription_seat_run WHERE id = ?1`).bind(id, `ccr_unknown_${i}`).run();
    const late = await parkWithFile();
    await t.db.prepare("UPDATE subscription_seat_run SET status = 'ABANDONED' WHERE id = ?1").bind(late).run();
    expect(await clearEndedAttachments(env()), "the real run behind 56 unknown lists is still cleared").toBe(1);
    expect((await rows()).find((r) => r.id === late)!.attachments_cleared_at).not.toBeNull();
  });

  it("ABUSE: a list naming a key outside its run's own folder deletes nothing and serves nothing (an inbound email, another run's file)", async () => {
    const { clearRunAttachments, clearEndedAttachments, readRefs } = await import("../src/worker/ai/seatAttachments");
    const email = "inbound-email/2026-10-24/keep.eml";
    await bucket.put(email, "From: someone\r\n\r\nkept by design");
    const id = await parkWithFile();
    const other = await parkWithFile();
    const otherKey = [...bucket.store.keys()].find((k) => k.startsWith(`seat-attachments/${other}/`))!;
    expect(readRefs(JSON.stringify([{ n: 0, key: email }]), id), "outside seat-attachments/").toBeNull();
    expect(readRefs(JSON.stringify([{ n: 0, key: otherKey }]), id), "another run's folder").toBeNull();
    expect(readRefs(JSON.stringify([{ n: 0, key: `seat-attachments/${id}` }]), id), "the folder name without a file").toBeNull();
    expect(readRefs(JSON.stringify([{ n: 0, key: `seat-attachments/${id}x/a.pdf` }]), id), "a run id that only starts the same").toBeNull();
    const ref = (key: string) => JSON.stringify([{ n: 0, kind: "document", media_type: "application/pdf", label: "Q3 deck.pdf", key, bytes: 10 }]);
    // SERVES NOTHING: the holding device asks for file 0 of a run whose list names the email, then another run's file.
    const run = await claimRun(env(), "mac-test", ["codex"], new Date(), ["ANSWER"], false);
    expect(run).not.toBeNull();
    for (const key of [email, otherKey]) {
      await t.db.prepare("UPDATE subscription_seat_run SET attachments_json = ?2 WHERE id = ?1").bind(run!.id, ref(key)).run();
      expect((await download(run!.id, "mac-test", 0)).status, `never served: ${key}`).toBe(404);
    }
    // DELETES NOTHING: both runs end with lists naming objects that are not theirs; neither path deletes or stamps.
    const victim = run!.id === id ? other : id;
    await t.db.prepare("UPDATE subscription_seat_run SET attachments_json = ?2, status = 'ABANDONED' WHERE id = ?1").bind(run!.id, ref(email)).run();
    await t.db.prepare("UPDATE subscription_seat_run SET attachments_json = ?2, status = 'ABANDONED' WHERE id = ?1").bind(victim, ref(`seat-attachments/${run!.id}/Q3 deck.pdf`)).run();
    await clearRunAttachments(env(), run!.id);
    await clearRunAttachments(env(), victim);
    expect(await clearEndedAttachments(env())).toBe(0);
    expect(bucket.store.has(email), "the inbound email is still stored").toBe(true);
    expect(bucket.store.size, "every object is still stored").toBe(3);
    expect((await rows()).every((r) => r.attachments_cleared_at === null), "nothing stamped cleared").toBe(true);
  });

  it("an image/png or a PDF whose bytes are something else is refused before it is stored", async () => {
    const { bytesAre } = await import("../src/worker/ai/seatAttachments");
    const png = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13));
    const jpg = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0, 16));
    expect(attachmentRefusal([{ kind: "image", mediaType: "image/png", dataBase64: png }])).toBeNull();
    expect(attachmentRefusal([{ kind: "image", mediaType: "image/jpeg", dataBase64: jpg }])).toBeNull();
    expect(attachmentRefusal([{ kind: "image", mediaType: "image/png", dataBase64: DECK.dataBase64 }]), "a PDF called a png").toMatch(/bytes are not the image\/png/);
    expect(attachmentRefusal([{ kind: "image", mediaType: "image/png", dataBase64: btoa("#!/bin/sh\nrm -rf ~\n") }]), "a script called a png").toMatch(/bytes are not/);
    expect(attachmentRefusal([{ kind: "document", mediaType: "application/pdf", dataBase64: png }]), "a png called a PDF").toMatch(/bytes are not the application\/pdf/);
    expect(attachmentRefusal([{ kind: "document", mediaType: "application/pdf", dataBase64: "!!!not base64" }]), "unreadable bytes").toMatch(/bytes are not/);
    // ABUSE (22 Nov 2026): a ".pdf" that is a web page, a Linux program or a Windows program.
    expect(attachmentRefusal([{ kind: "document", mediaType: "application/pdf", dataBase64: btoa("<!doctype html><script>fetch('/x')</script>") }]), "HTML called a PDF").toMatch(/bytes are not the application\/pdf/);
    expect(attachmentRefusal([{ kind: "document", mediaType: "application/pdf", dataBase64: btoa("\x7fELF\x02\x01\x01\0\0\0\0\0\0\0\0\0") }]), "an ELF executable called a PDF").toMatch(/bytes are not/);
    expect(attachmentRefusal([{ kind: "document", mediaType: "application/pdf", dataBase64: btoa("MZ\x90\0\x03\0\0\0\x04\0\0\0") }]), "a Windows executable called a PDF").toMatch(/bytes are not/);
    expect(attachmentRefusal([{ kind: "image", mediaType: "image/png", dataBase64: btoa("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>") }]), "HTML/SVG called a png").toMatch(/bytes are not/);
    expect(bytesAre("image/webp", btoa("RIFF\0\0\0\0WEBPVP8 "))).toBe(true);
    expect(bytesAre("image/gif", btoa("GIF89a.."))).toBe(true);
  });

  it("with no bucket bound (outage), an ended run's files are never marked cleared; the sweep deletes them once the bucket is back", async () => {
    const id = await parkWithFile();
    await t.db.prepare("UPDATE subscription_seat_run SET status = 'ABANDONED' WHERE id = ?1").bind(id).run();
    const { clearRunAttachments, clearEndedAttachments } = await import("../src/worker/ai/seatAttachments");
    const noBucket = makeTestEnv(t.db, { WP_OS_DOCUMENTS: undefined } as Partial<Env>);
    await clearRunAttachments(noBucket, id);
    expect(await clearEndedAttachments(noBucket)).toBe(0);
    expect((await rows())[0]!.attachments_cleared_at, "unknown is not cleared").toBeNull();
    expect(bucket.store.size, "the file is still there").toBe(1);
    expect(await clearEndedAttachments(env())).toBe(1);
    expect(bucket.store.size).toBe(0);
    expect((await rows())[0]!.attachments_cleared_at).not.toBeNull();
  });

  it("a failed R2 delete (outage) is never marked cleared, by the end-of-run delete or the sweep; a working bucket clears it later", async () => {
    const id = await parkWithFile();
    await t.db.prepare("UPDATE subscription_seat_run SET status = 'ABANDONED' WHERE id = ?1").bind(id).run();
    const { clearRunAttachments, clearEndedAttachments } = await import("../src/worker/ai/seatAttachments");
    const failing = makeTestEnv(t.db, { WP_OS_DOCUMENTS: { ...bucket, delete: async () => { throw new Error("R2 down"); } } as never } as Partial<Env>);
    await clearRunAttachments(failing, id);
    expect(await clearEndedAttachments(failing)).toBe(0);
    expect((await rows())[0]!.attachments_cleared_at, "a failed delete is not cleared").toBeNull();
    expect(bucket.store.size, "the file is still there").toBe(1);
    expect(await clearEndedAttachments(env())).toBe(1);
    expect(bucket.store.size).toBe(0);
    expect((await rows())[0]!.attachments_cleared_at).not.toBeNull();
  });

  it("an ended run's files are not downloadable and are deleted by the sweep even if the report path never ran", async () => {
    const id = await parkWithFile();
    expect(bucket.store.size).toBe(1);
    await t.db.prepare("UPDATE subscription_seat_run SET status = 'ABANDONED' WHERE id = ?1").bind(id).run(); // ended without going through abandonRun
    await reapSeatRuns(env());
    expect(bucket.store.size).toBe(0);
    expect((await rows())[0]!.attachments_cleared_at).not.toBeNull();
    expect((await download(id, "mac-test", 0)).status).toBe(404);
  });
});
