// The New Year goals email (scripts/ops/nye-email): who gets it, the approval lock, the sender's
// ledger and waves, and the domain records. Made-up addresses only.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  LINKS, REASON, SUBJECT, TEST_TOP, UNSUB_BASE, WAVE_GAP_MS, bodyHtml, buildAudience, checkResend, copyHash, firstName,
  ledgerState, message, namesLp, planDns, renderText, runWave, sheetRows, testMessage, testRecipients,
} from "../scripts/ops/nye-email/core.mjs";
import { clean } from "../scripts/ops/nye-email/clean.mjs";
import { recheck } from "../scripts/ops/nye-email/recheck.mjs";
import { sendTest } from "../scripts/ops/nye-email/send.mjs";
import { summarize } from "../scripts/ops/nye-email/stats.mjs";
import { UNSUBSCRIBE_PATH } from "../src/shared/email/unsubscribe";
import { REPLY_PAGE_ORIGIN } from "../src/shared/tlc/replyDoc";

const ADDRESS = "1 Example Street, Testville, NY 00000.";
const SCOOTER = "scooter@westpeek.ventures";
const PARTNERS = [SCOOTER, "sequoia@westpeek.ventures"];
const TOKEN = "a".repeat(32);
const T0 = Date.parse("2026-12-28T16:00:00Z");
const TEST = { copyHash: copyHash(ADDRESS), sentAt: "2026-12-27T01:00:00Z", ids: ["t1", "t2"] };
const APPROVAL = { gmailMessageId: "19b0c1d2e3f4a5b6", repliedAt: "2026-12-27T15:00:00Z", from: SCOOTER, quote: "approved", copyHash: copyHash(ADDRESS) };

const people = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ email: `person${String(i).padStart(4, "0")}@example.com`, first: "Jo", group: "qc", updated: "2026-08-22" }));

function memoryLedger() {
  const records: any[] = [];
  const calls = new Map<string, any>();
  return {
    records: () => records.map((r) => structuredClone(r)),
    append: (r: any) => void records.push(structuredClone(r)),
    saveCall: (k: string, m: any) => void calls.set(k, structuredClone(m)),
    loadCall: (k: string) => structuredClone(calls.get(k)),
  };
}

/** Resend, D1 and the token table as the sender sees them. */
function world() {
  const state = {
    posts: [] as { key: string; to: string[] }[],
    events: new Map<string, string>([["t1", "delivered"], ["t2", "delivered"]]),
    suppressed: [] as { email: string; origin: string }[],
    optOut: new Set<string>(),
    freePlan: false,
    domain: "verified",
    outcome: (_email: string) => "delivered",
    failPost: 0,
    gates: 0,
  };
  const api = {
    resend: async () => ({ freePlan: state.freePlan, domains: [{ name: "joinwestpeek.com", status: "verified" }, { name: "news.joinwestpeek.com", status: state.domain }] }),
    suppressions: async () => [...state.suppressed],
    events: async (ids: string[]) => {
      if (ids[0] !== "t1") state.gates++;
      return new Map(ids.filter((i) => state.events.has(i)).map((i) => [i, state.events.get(i)!]));
    },
    optOuts: async () => new Set(state.optOut),
    tokens: async (emails: string[]) => new Map(emails.map((e) => [e, TOKEN])),
    send: async (messages: any[], key: string) => {
      const to = messages.map((m) => m.to[0] as string);
      state.posts.push({ key, to });
      // The request reached Resend and the answer was lost: the worst crash.
      if (state.posts.length === state.failPost) throw new Error("socket hang up");
      const ids = to.map((email) => {
        const id = `id-${email}`;
        state.events.set(id, state.outcome(email));
        return id;
      });
      return { ids, freePlan: false };
    },
  };
  return { state, api };
}

function wave(n: number, w: ReturnType<typeof world>, ledger = memoryLedger(), over: Record<string, unknown> = {}) {
  return runWave({
    wave: n, audience: { kind: "network", people: people(600) }, address: ADDRESS, replyTo: SCOOTER, scooter: SCOOTER,
    approval: APPROVAL, test: TEST, ledger, api: w.api, sleep: async () => {}, now: () => T0, ...over,
  });
}

describe("the approval lock", () => {
  it("refuses with no approval record, and nothing is posted", async () => {
    const w = world();
    await expect(wave(1, w, memoryLedger(), { approval: null })).rejects.toThrow("NOT_APPROVED");
    expect(w.state.posts).toEqual([]);
  });

  it("refuses when the copy is not the copy he approved", async () => {
    const w = world();
    // Any change to what he was shown changes the hash; the postal address is part of it.
    await expect(wave(1, w, memoryLedger(), { address: "2 Other Street, Testville, NY 00000." })).rejects.toThrow("COPY_CHANGED");
    expect(w.state.posts).toEqual([]);
  });

  it("allows the wave when the record matches the copy", async () => {
    const w = world();
    await expect(wave(1, w)).resolves.toBe(600);
  });

  it.each([
    ["no Gmail message id", { gmailMessageId: "" }],
    ["no time", { repliedAt: "" }],
    ["no typed words", { quote: " " }],
    ["someone else's reply", { from: "sequoia@westpeek.ventures" }],
    ["a reply older than the TEST", { repliedAt: "2026-12-26T00:00:00Z" }],
  ])("refuses a record with %s", async (_what, change) => {
    const w = world();
    await expect(wave(1, w, memoryLedger(), { approval: { ...APPROVAL, ...change } })).rejects.toThrow("NOT_APPROVED");
    expect(w.state.posts).toEqual([]);
  });

  it("refuses when the TEST showed other wording, or did not reach both partners", async () => {
    await expect(wave(1, world(), memoryLedger(), { test: { ...TEST, copyHash: "old" } })).rejects.toThrow("NO_TEST");
    const w = world();
    w.state.events.set("t2", "bounced");
    await expect(wave(1, w)).rejects.toThrow("TEST_NOT_DELIVERED");
    expect(w.state.posts).toEqual([]);
  });
});

describe("the line Scooter added", () => {
  it("is in both copies and opens the pitch page", () => {
    const line = "Last year I provided over $10,000 to pre-seed founders.";
    const fill = { first: "Jo", unsubscribe: "https://example.com/u", address: ADDRESS };
    expect(renderText(fill)).toContain(`learn, partner and connect. ${line} (joinwestpeek.com/pitch)`);
    expect(bodyHtml(fill)).toContain(`<a href="https://joinwestpeek.com/pitch">${line}</a>`);
  });
});

describe("the other locks", () => {
  it("refuses a free Resend plan or an unverified domain", async () => {
    for (const change of [{ freePlan: true }, { domain: "pending" }]) {
      const w = world();
      Object.assign(w.state, change);
      await expect(wave(1, w)).rejects.toThrow(/RESEND_PLAN|DOMAIN_NOT_VERIFIED/);
      expect(w.state.posts).toEqual([]);
    }
    expect(() => checkResend({ freePlan: undefined, domains: [] })).toThrow("RESEND_PLAN");
    expect(() => checkResend({ freePlan: false, domains: [{ name: "news.joinwestpeek.com", status: "verified" }] })).toThrow("RESEND_PLAN");
  });

  it("takes a TEST only to the two partners, and a wave only from the network list", async () => {
    expect(testRecipients(PARTNERS)).toEqual(PARTNERS);
    for (const list of [[SCOOTER, "someone@example.com"], [SCOOTER], [SCOOTER, SCOOTER], [...PARTNERS, "a@example.com"]]) {
      expect(() => testRecipients(list)).toThrow("TEST_LIST");
    }
    const w = world();
    await expect(wave(1, w, memoryLedger(), { audience: { kind: "test", people: people(2) } })).rejects.toThrow("AUDIENCE");
    const stale = [...people(2), { email: "web@example.com", first: "Jo", group: "join", updated: "2026-08-22" }];
    await expect(wave(1, w, memoryLedger(), { audience: { kind: "network", people: stale } })).rejects.toThrow("not a QuarantineCon sign-up");
    expect(w.state.posts).toEqual([]);
  });

  it("sends the TEST without an approval, to the partners only", async () => {
    const w = world();
    const out = await sendTest({ partners: PARTNERS, address: ADDRESS, replyTo: SCOOTER, api: w.api, now: () => T0 });
    expect(w.state.posts.map((p) => p.to)).toEqual([PARTNERS]);
    expect(out.copyHash).toBe(copyHash(ADDRESS));
    await expect(sendTest({ partners: [SCOOTER, "x@example.com"], address: ADDRESS, replyTo: SCOOTER, api: w.api })).rejects.toThrow("TEST_LIST");
  });
});

describe("waves, the ledger and the stops", () => {
  it("never posts an address twice after a crash in the middle of a wave", async () => {
    const w = world();
    const ledger = memoryLedger();
    w.state.failPost = 2;
    await expect(wave(1, w, ledger)).rejects.toThrow("socket hang up");
    await expect(wave(1, w, ledger)).resolves.toBe(600);
    // The lost call is repeated under the same key with the same people, which Resend sends once.
    expect(w.state.posts[2]).toEqual(w.state.posts[1]);
    const byKey = new Map(w.state.posts.map((p) => [p.key, p.to]));
    const all = [...byKey.values()].flat();
    expect(all.length).toBe(600);
    expect(new Set(all).size).toBe(600);
    await expect(wave(1, w, ledger)).rejects.toThrow("WAVE_DONE");
  });

  it("drops an unconfirmed call that is too old to replay, and never sends it again", async () => {
    const w = world();
    const ledger = memoryLedger();
    w.state.failPost = 1;
    await expect(wave(1, w, ledger)).rejects.toThrow();
    await wave(1, w, ledger, { now: () => T0 + 24 * 3600_000 });
    const later = w.state.posts.slice(1).flatMap((p) => p.to);
    expect(later.length).toBe(500);
    expect(later.filter((e) => w.state.posts[0]!.to.includes(e))).toEqual([]);
  });

  it("sends 1,000 in the first wave, in batches of 250 with a check between, most recent first", async () => {
    const w = world();
    const ledger = memoryLedger();
    const list = people(2300);
    await expect(wave(1, w, ledger, { audience: { kind: "network", people: list } })).resolves.toBe(1000);
    expect(w.state.posts.map((p) => p.to.length)).toEqual([100, 100, 50, 100, 100, 50, 100, 100, 50, 100, 100, 50]);
    expect(w.state.gates).toBe(4);
    expect(w.state.posts.flatMap((p) => p.to)).toEqual(list.slice(0, 1000).map((p) => p.email));
    const next = { audience: { kind: "network", people: list }, now: () => T0 + WAVE_GAP_MS };
    await expect(wave(2, w, ledger, next)).resolves.toBe(1000);
    await expect(wave(3, w, ledger, { ...next, now: () => T0 + 2 * WAVE_GAP_MS })).resolves.toBe(300);
  });

  it("keeps the waves in order and three hours apart", async () => {
    const w = world();
    const ledger = memoryLedger();
    await expect(wave(2, w, ledger)).rejects.toThrow("WAVE_ORDER");
    await wave(1, w, ledger, { audience: { kind: "network", people: people(1200) } });
    await expect(wave(2, w, ledger, { audience: { kind: "network", people: people(1200) }, now: () => T0 + 2 * 3600_000 })).rejects.toThrow("WAVE_TOO_SOON");
    await expect(wave(2, w, ledger, { audience: { kind: "network", people: people(1200) }, now: () => T0 + 3 * 3600_000 })).resolves.toBe(200);
  });

  it("leaves out someone who opted out after the first wave", async () => {
    const w = world();
    const ledger = memoryLedger();
    const audience = { kind: "network", people: people(1200) };
    await wave(1, w, ledger, { audience });
    w.state.optOut.add("person1000@example.com");
    w.state.suppressed.push({ email: "person1001@example.com", origin: "manual" });
    await wave(2, w, ledger, { audience, now: () => T0 + WAVE_GAP_MS });
    const sent = new Set(w.state.posts.flatMap((p) => p.to));
    expect(sent.has("person1000@example.com")).toBe(false);
    expect(sent.has("person1001@example.com")).toBe(false);
    expect(sent.size).toBe(1198);
  });

  it.each([
    ["bounces reach 2%", "bounced", 50, "BOUNCES"],
    ["complaints reach 0.08%", "complained", 250, "COMPLAINTS"],
    ["Resend has not said what happened", "sent", 2, "UNKNOWN_DELIVERY"],
  ])("stops after the first batch when %s", async (_what, outcome, every, code) => {
    const w = world();
    w.state.outcome = (email) => (Number(email.slice(6, 10)) % every === 0 ? outcome : every === 2 ? outcome : "delivered");
    await expect(wave(1, w)).rejects.toThrow(code);
    expect(w.state.posts.flatMap((p) => p.to).length).toBe(250);
  });

  it("counts a complaint Resend lists even when the message still reads delivered", async () => {
    const w = world();
    const ledger = memoryLedger();
    const send = w.api.send;
    w.api.send = async (m, k) => {
      w.state.suppressed.push({ email: m[0].to[0], origin: "complaint" });
      return send(m, k);
    };
    await expect(wave(1, w, ledger)).rejects.toThrow("COMPLAINTS");
    expect(ledgerState(ledger.records()).sent.length).toBe(250);
  });
});

describe("restarting after a partner looked at a bounce stop", () => {
  // 150 of the 250 are at good.com and none bounced; 5 of the 100 at bad.com did, which is exactly the 2% stop.
  const list = Array.from({ length: 1500 }, (_, i) => ({ email: `p${String(i).padStart(4, "0")}@${i % 5 < 3 ? "good.com" : "bad.com"}`, first: "Jo", group: "qc", updated: "2026-08-22" }));
  const audience = { kind: "network", people: list };
  const LOOK = { onlyHost: "good.com", sent: 250, bounced: 5, quote: "yes, send the rest", from: SCOOTER, at: new Date(T0 + 60_000).toISOString() };
  const number = (email: string) => Number(email.slice(1, 5));
  const stopped = async () => {
    const w = world();
    const ledger = memoryLedger();
    w.state.outcome = (email) => (number(email) < 50 && number(email) % 10 === 3 ? "bounced" : "delivered");
    await expect(wave(1, w, ledger, { audience })).rejects.toThrow("BOUNCES");
    expect(w.state.posts.flatMap((p) => p.to).length).toBe(250);
    return { w, ledger };
  };
  const after = (w: ReturnType<typeof world>) => w.state.posts.flatMap((p) => p.to).slice(250);

  it("stays stopped without the look", async () => {
    const { w, ledger } = await stopped();
    await expect(wave(1, w, ledger, { audience })).rejects.toThrow("BOUNCES");
    expect(after(w)).toEqual([]);
  });

  it("finishes the wave with that host's addresses only, nobody twice", async () => {
    const { w, ledger } = await stopped();
    await expect(wave(1, w, ledger, { audience, partners: [SCOOTER], look: LOOK })).resolves.toBe(1000);
    expect(after(w).length).toBe(750);
    expect(after(w).filter((e) => !e.endsWith("@good.com"))).toEqual([]);
    expect(new Set(w.state.posts.flatMap((p) => p.to)).size).toBe(1000);
  });

  it("holds the other hosts even when the look file carries its own `t` key", async () => {
    const { w, ledger } = await stopped();
    const typed = { ...LOOK, t: "x" };
    await expect(wave(1, w, ledger, { audience, partners: [SCOOTER], look: typed })).resolves.toBe(1000);
    expect(after(w).filter((e) => !e.endsWith("@good.com"))).toEqual([]);
    expect(ledger.records().filter((r) => r.t === "look").map((r) => r.onlyHost)).toEqual(["good.com"]);
  });

  it("stops again on the ordinary limit, and the same look does not pass it twice", async () => {
    const { w, ledger } = await stopped();
    w.state.outcome = (email) => (number(email) % 20 === 0 ? "bounced" : "delivered");
    await expect(wave(1, w, ledger, { audience, partners: [SCOOTER], look: LOOK })).rejects.toThrow("BOUNCES");
    expect(after(w).length).toBe(250);
    await expect(wave(1, w, ledger, { audience, partners: [SCOOTER], look: LOOK })).rejects.toThrow("LOOK");
    await expect(wave(1, w, ledger, { audience })).rejects.toThrow("BOUNCES");
    expect(after(w).length).toBe(250);
  });

  it("keeps to that host on every later run, with no look asked for: after a crash, and in the next wave", async () => {
    const { w, ledger } = await stopped();
    w.state.failPost = w.state.posts.length + 4;
    await expect(wave(1, w, ledger, { audience, partners: [SCOOTER], look: LOOK })).rejects.toThrow("socket hang up");
    // Someone in the lost call opts out: that call is dropped, and the wave still closes.
    w.state.optOut.add(w.state.posts.at(-1)!.to[0]!);
    await wave(1, w, ledger, { audience });
    await expect(wave(2, w, ledger, { audience, now: () => T0 + WAVE_GAP_MS })).rejects.toThrow("HOST_DONE");
    expect(after(w).filter((e) => !e.endsWith("@good.com"))).toEqual([]);
    expect(ledgerState(ledger.records()).done.has(2)).toBe(false);
  });

  it("never replays an unconfirmed call that holds another host", async () => {
    const { w, ledger } = await stopped();
    const lost = list.slice(300, 310).map((p) => p.email);
    ledger.saveCall("lost", lost.map((to) => ({ to: [to] })));
    ledger.append({ t: "intent", key: "lost", wave: 1, emails: lost, at: new Date(T0).toISOString() });
    await wave(1, w, ledger, { audience, partners: [SCOOTER], look: LOOK });
    expect(after(w).filter((e) => !e.endsWith("@good.com") || lost.includes(e))).toEqual([]);
  });

  it.each([
    ["no partner's words", { quote: " " }],
    ["not a partner", { from: "stranger@example.com" }],
    ["no real time", { at: "x" }],
    ["a yes from before the mail went", { at: "2020-01-01T00:00:00Z" }],
    ["no host", { onlyHost: "" }],
    ["the bounces changed since", { bounced: 4 }],
    ["the host that bounced", { onlyHost: "bad.com" }],
    ["a host never tried", { onlyHost: "new.com" }],
  ])("refuses the look: %s", async (_what, change) => {
    const { w, ledger } = await stopped();
    await expect(wave(1, w, ledger, { audience, partners: [SCOOTER], look: { ...LOOK, ...change } })).rejects.toThrow("LOOK");
    expect(after(w)).toEqual([]);
  });

  it("waits when Resend has not said what happened to a fifth of the mail", async () => {
    const { w, ledger } = await stopped();
    for (let i = 100; i < 160; i++) w.state.events.set(`id-${list[i]!.email}`, "sent");
    await expect(wave(1, w, ledger, { audience, partners: [SCOOTER], look: LOOK })).rejects.toThrow("UNKNOWN_DELIVERY");
    expect(after(w)).toEqual([]);
  });

  it("never passes a complaint", async () => {
    const { w, ledger } = await stopped();
    w.state.events.set("id-p0000@good.com", "complained");
    await expect(wave(1, w, ledger, { audience, partners: [SCOOTER], look: LOOK })).rejects.toThrow("COMPLAINTS");
    expect(after(w)).toEqual([]);
  });

  describe("the held addresses, checked again with NeverBounce", () => {
    const LATER = T0 + WAVE_GAP_MS;
    const bad = list.map((p) => p.email).filter((e) => e.endsWith("@bad.com"));
    const unsent = bad.filter((e) => number(e) >= 250);
    const checked = (results: Record<string, string>, over: Record<string, unknown> = {}) =>
      ({ from: SCOOTER, quote: "yes, send them today", checkedAt: new Date(LATER).toISOString(), results, ...over });
    const valid = (emails: string[]) => Object.fromEntries(emails.map((e) => [e, "valid"]));
    /** Wave 1 finished at good.com: every good address has gone, 500 at bad.com are still held. */
    const held = async () => {
      const { w, ledger } = await stopped();
      await wave(1, w, ledger, { audience, partners: [SCOOTER], look: LOOK });
      const second = (recheck: unknown) => wave(2, w, ledger, { audience, partners: [SCOOTER], recheck, now: () => LATER });
      const since = () => w.state.posts.flatMap((p) => p.to).slice(1000);
      return { w, ledger, second, since };
    };

    it("mails only the unsent addresses that came back valid, and keeps the wave open for the rest", async () => {
      const { ledger, second, since } = await held();
      const results = {
        ...valid(unsent.slice(0, 40)),
        ...Object.fromEntries(unsent.slice(40, 45).map((e) => [e, "invalid"])),
        ...Object.fromEntries(unsent.slice(45, 50).map((e) => [e, "unknown"])),
        ...valid(["stranger@bad.com", "p0003@bad.com"]),
      };
      await expect(second(checked(results))).rejects.toThrow("HOST_DONE");
      expect(since()).toEqual(unsent.slice(0, 40));
      expect(ledger.records().filter((r) => r.t === "recheck").map((r) => r.emails)).toEqual([unsent.slice(0, 40)]);
    });

    it("keeps to the checked list after a crash, without being given it again", async () => {
      const { w, second, since } = await held();
      w.state.failPost = w.state.posts.length + 2;
      await expect(second(checked(valid(unsent.slice(0, 250))))).rejects.toThrow("socket hang up");
      await expect(second(undefined)).rejects.toThrow("HOST_DONE");
      expect([...new Set(since())].sort()).toEqual(unsent.slice(0, 250));
    });

    it.each([
      ["no words", { quote: " " }],
      ["not a partner", { from: "someone@example.com" }],
      ["a check older than a day", { checkedAt: new Date(LATER - 25 * 3600_000).toISOString() }],
      ["a check dated ahead", { checkedAt: new Date(LATER + 60_000).toISOString() }],
      ["no date", { checkedAt: undefined }],
      ["nothing came back valid", { results: { [unsent[0]!]: "invalid" } }],
    ])("sends nothing with %s", async (_name, over) => {
      const { ledger, second, since } = await held();
      await expect(second(checked(valid(unsent.slice(0, 40)), over))).rejects.toThrow("RECHECK");
      expect(since()).toEqual([]);
      expect(ledger.records().some((r) => r.t === "recheck")).toBe(false);
    });

    it("stops on the checked addresses' own bounce rate when the wave and the whole send are under it", async () => {
      const { w, ledger } = await stopped();
      const some = unsent.filter((e) => number(e) < 400);
      w.state.outcome = (email) => ([253, 258].includes(number(email)) || (number(email) < 50 && number(email) % 10 === 3) ? "bounced" : "delivered");
      const over = { audience, partners: [SCOOTER], look: LOOK, recheck: checked(valid(some), { checkedAt: new Date(T0).toISOString() }) };
      await expect(wave(1, w, ledger, over)).rejects.toThrow("the re-checked addresses: 2 bounce(s) in 60");
      await expect(wave(1, w, ledger, { audience })).rejects.toThrow("the re-checked addresses");
      expect(after(w).length).toBe(250);
    });

    describe("a partner's yes to that group's bounces", () => {
      const YES = { quote: "yes send the 400", limit: 0.12, at: new Date(LATER).toISOString() };
      const file = (emails: string[], over: Record<string, unknown> = {}) => checked(valid(emails), { bounceYes: { ...YES, ...over } });
      /** Which of the re-checked addresses bounce, by their place in the list. */
      const outcomes = (w: Awaited<ReturnType<typeof held>>["w"], emails: string[], result: (i: number) => string) =>
        { const was = w.state.outcome; w.state.outcome = (email) => (emails.includes(email) ? result(emails.indexOf(email)) : was(email)) as never; };

      it("sends on past the ordinary stop, in the file's order, a hundred at a time", async () => {
        const { w, second, since } = await held();
        const order = unsent.slice(0, 200).reverse();
        outcomes(w, order, (i) => (i % 20 === 0 ? "bounced" : "delivered"));
        const before = w.state.posts.length;
        await expect(second(file(order))).rejects.toThrow("HOST_DONE");
        expect(since()).toEqual(order);
        expect(w.state.posts.slice(before).map((p) => p.to.length)).toEqual([100, 100]);
      });

      it("still stops the group at the limit she accepted, on a later run too", async () => {
        const { w, second, since } = await held();
        const some = unsent.slice(0, 200);
        outcomes(w, some, (i) => (i % 8 === 0 ? "bounced" : "delivered"));
        await expect(second(file(some))).rejects.toThrow("the re-checked addresses: 13 bounce(s) in 100");
        await expect(second(undefined)).rejects.toThrow("the re-checked addresses");
        expect(since().length).toBe(100);
      });

      it("never raises the stop on the whole send", async () => {
        const { w, second, since } = await held();
        const some = unsent.slice(0, 300);
        outcomes(w, some, (i) => (i % 10 === 0 ? "bounced" : "delivered"));
        await expect(second(file(some))).rejects.toThrow("all waves so far");
        expect(since().length).toBe(200);
      });

      it("never covers a complaint", async () => {
        const { w, second, since } = await held();
        const some = unsent.slice(0, 200);
        outcomes(w, some, (i) => (i === 5 ? "complained" : "delivered"));
        await expect(second(file(some))).rejects.toThrow("COMPLAINTS");
        expect(since().length).toBe(100);
      });

      it.each([
        ["no words", { quote: " " }],
        ["a limit past the most", { limit: 0.2 }],
        ["no limit", { limit: undefined }],
        ["a yes from before the mail", { at: new Date(T0 - 60_000).toISOString() }],
        ["a yes dated ahead", { at: new Date(LATER + 60_000).toISOString() }],
      ])("sends nothing with %s", async (_name, over) => {
        const { ledger, second, since } = await held();
        await expect(second(file(unsent.slice(0, 40), over))).rejects.toThrow("BOUNCE_YES");
        expect(since()).toEqual([]);
        expect(ledger.records().some((r) => r.t === "recheck")).toBe(false);
      });
    });
  });
});

describe("the NeverBounce re-check", () => {
  const audience = { people: people(5) };
  const records = [{ t: "intent", key: "k", wave: 1, emails: [people(5)[0]!.email], at: new Date(T0).toISOString() }];
  const yes = { from: SCOOTER, quote: "yes, send them today" };
  const nb = (results: Record<string, string>) => ({ credits: vi.fn(async () => 9000), create: vi.fn(async (_emails: string[]) => 7), results: vi.fn(async () => results) });
  const store = () => {
    const files = new Map<string, unknown>();
    return { files, read: (name: string, fallback: unknown) => files.get(name) ?? fallback, write: (name: string, value: unknown) => void files.set(name, value) };
  };

  it("buys a check for the addresses nobody was mailed, in files of its own", async () => {
    const [, b, c, d, e] = people(5).map((p) => p.email);
    const bounce = nb({ [b!]: "valid", [c!]: "invalid", [d!]: "unknown" });
    const files = store();
    const out = await recheck({ audience, records, yes, nb: bounce, store: files, now: () => T0 });
    expect(bounce.create.mock.calls[0]![0]).toEqual([b, c, d, e]);
    expect(out).toEqual({ ...yes, checkedAt: new Date(T0).toISOString(), results: { [b!]: "valid", [c!]: "invalid", [d!]: "unknown", [e!]: "notChecked" } });
    expect([...files.files.keys()].filter((k) => !k.startsWith("recheck-"))).toEqual([]);
    expect(files.files.size).toBeGreaterThan(0);
  });

  it("buys nothing over ten dollars", async () => {
    const bounce = nb({});
    await expect(recheck({ audience: { people: people(1252) }, records, yes, nb: bounce, store: store() })).rejects.toThrow("RECHECK_COST");
    expect(bounce.create).not.toHaveBeenCalled();
  });
});

describe("who gets it", () => {
  const HEAD = ["contact_id", "status", "full_name", "email", "tags", "relationship_type", "created_by", "updated_at"];
  const row = (email: string, createdBy = "bulk_import_quarantinecon_2026_08_22", over: Record<string, string> = {}) =>
    ["id", over.status ?? "active", over.name ?? "Pat Example", email, over.tags ?? "", "", createdBy, over.updated ?? "2026-08-22"];
  const form = (name: string, host = "joinwestpeek.com") => `site_form:${host}:${name}`;

  it("never reads the header row or an empty or merged row as a person", () => {
    const rows = sheetRows([HEAD, row("a@example.com"), [], ["", "", ""], ["Merged heading"]]);
    const { people: kept, counts } = buildAudience(rows, { optOut: new Set(), lp: new Set(), partners: new Set() });
    expect(kept.map((p) => p.email)).toEqual(["a@example.com"]);
    expect(counts.rows).toBe(2);
    expect(() => sheetRows([["name", "mail"], ["a", "b"]])).toThrow("SHEET_SHAPE");
  });

  it("leaves each group out, counted, and keeps only a QuarantineCon sign-up", () => {
    const rows = sheetRows([
      HEAD,
      row("Keep@Example.com", undefined, { updated: "2026-09-01" }),
      row("keep@example.com"),
      row("join@example.com", form("community_join")),
      row("goal@example.com", form("nye-2027-goals")),
      row("founder@example.com", form("founder_apply", "westpeek.ventures")),
      row("founderrow@example.com", "someone@example.com"),
      row("preview@example.com", form("community_join", "work-1.west-peek-community.pages.dev")),
      row("marked@example.com", form("nye-2027-goals"), { tags: "Website form, TEST" }),
      row("info@example.com"),
      row("x@westpeek.ventures"),
      row("other@example.com", undefined, { name: "Scooter Taylor" }),
      row("stopped@example.com"),
      row("lp@example.com"),
      row("gone@example.com", undefined, { status: "archived" }),
      row("not an address"),
      row(""),
    ]);
    const { people: kept, counts } = buildAudience(rows, { optOut: new Set(["stopped@example.com"]), lp: new Set(["lp@example.com"]), partners: new Set() });
    expect(kept.map((p) => [p.email, p.group])).toEqual([["keep@example.com", "qc"]]);
    expect(counts.kept).toBe(1);
    expect(counts.leftOut).toEqual({
      "no usable email": 2, duplicate: 1, "came in through a website form, not QuarantineCon": 3, "no opt-in on record": 1,
      "test submission": 2, "role address": 1, "partner or own domain": 2, "opted out, asked to stop, bounced or complained": 1,
      "LP or LP prospect": 1, archived: 1,
    });
  });

  it.each(["LP", "lp", "LPs", "lp_prospect", "LP_lead", "LP-Lead", "Investor, LPs", "Limited Partner", "limited partners", "limited-partner", "Limited-Partners", "limited_partner", "Limited Partnership"])(
    "reads %j as a limited partner, in either column", (value) => {
      expect(namesLp({ relationship_type: value, tags: "" })).toBe(true);
      expect(namesLp({ relationship_type: "", tags: value })).toBe(true);
    });

  it.each(["", "help", "alpha", "Helps with events", "alps", "LPGA", "kelp_lover", "limited edition, partner"])("does not read %j as a limited partner", (value) => {
    expect(namesLp({ relationship_type: value, tags: "" })).toBe(false);
    expect(namesLp({ relationship_type: "", tags: value })).toBe(false);
  });

  it.each([
    ["", "there"], ["J", "there"], ["J. Smith", "there"], ["jo@example.com", "there"], ["123", "there"], ["(Jo)", "there"],
    ["jordan lee", "Jordan"], ["JORDAN LEE", "Jordan"], ["JT Smith", "JT"], ["McKenzie Ray", "McKenzie"],
    ["Dr. Ana Ruiz", "Ana"], ["mary-jane o'neil", "Mary-Jane"], ["Zoë K", "Zoë"],
  ])("greets %j as %j", (full, first) => expect(firstName(full)).toBe(first));
});

describe("NeverBounce", () => {
  const list = people(5);
  const results = (ids: string[]) => Object.fromEntries(ids.map((r, i) => [list[i]!.email, r]));
  function store(seed: Record<string, unknown> = {}) {
    const files = new Map<string, any>(Object.entries(seed));
    return { files, read: (n: string, f: unknown) => files.get(n) ?? f, write: (n: string, v: unknown) => void files.set(n, structuredClone(v)) };
  }
  const nb = (over: Record<string, unknown> = {}) => ({
    created: 0,
    credits: async () => 9000,
    async create() { this.created++; return 7; },
    results: async () => results(["valid", "catchall", "unknown", "invalid"]),
    ...over,
  });

  it("keeps only valid, counts the rest apart, and never checks an address twice", async () => {
    const s = store();
    const api = nb();
    const out = await clean({ people: list, nb: api, store: s });
    expect(out.people.map((p) => p.email)).toEqual([list[0]!.email]);
    expect(out.counts).toEqual({ valid: 1, invalid: 1, disposable: 0, catchall: 1, unknown: 1, notChecked: 1 });
    await clean({ people: list.slice(0, 4), nb: api, store: s });
    expect(api.created).toBe(1);
  });

  it("stops rather than pass anyone when it is down, and never buys a job twice", async () => {
    const s = store();
    await expect(clean({ people: list, nb: nb({ results: async () => { throw new Error("503"); } }), store: s })).rejects.toThrow("503");
    const api = nb();
    await clean({ people: list, nb: api, store: s });
    expect(api.created).toBe(0); // the saved job was picked up

    const unsure = store();
    await expect(clean({ people: list, nb: nb({ create: async () => { throw new Error("timeout"); } }), store: unsure })).rejects.toThrow("timeout");
    const again = nb();
    await expect(clean({ people: list, nb: again, store: unsure })).rejects.toThrow("NEVERBOUNCE_JOB_UNSURE");
    expect(again.created).toBe(0);
    await expect(clean({ people: list, nb: nb({ credits: async () => 3 }), store: store() })).rejects.toThrow("NEVERBOUNCE_CREDITS");
  });
});

describe("the email", () => {
  const m = message({ to: "a@example.com", first: "Jo", token: TOKEN, address: ADDRESS, replyTo: SCOOTER, wave: 1 });

  it("carries one-click unsubscribe through the door West Peek OS already runs", () => {
    expect(UNSUB_BASE).toBe(`${REPLY_PAGE_ORIGIN}${UNSUBSCRIBE_PATH}`);
    expect(m.headers).toEqual({ "List-Unsubscribe": `<${UNSUB_BASE}/${TOKEN}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    expect(m.html).toContain(`href="${UNSUB_BASE}/${TOKEN}">Unsubscribe here</a>`);
    expect(m.text).toContain(`${UNSUB_BASE}/${TOKEN}`);
    expect(() => message({ to: "a@example.com", first: "Jo", token: undefined, address: ADDRESS, replyTo: SCOOTER, wave: 1 })).toThrow("NO_UNSUBSCRIBE_TOKEN");
    expect(() => message({ to: "a@example.com", first: "Jo", token: TOKEN, address: " ", replyTo: SCOOTER, wave: 1 })).toThrow("NO_POSTAL_ADDRESS");
  });

  it("is from Scooter, says why they got it, and links what it shows", () => {
    expect(m.from).toBe("Scooter at West Peek <scooter@news.joinwestpeek.com>");
    expect(m.reply_to).toBe(SCOOTER);
    expect(m.text).toContain(REASON);
    for (const href of LINKS) expect(m.html).toContain(`href="${href}"`);
  });

  it("puts the ask on top of the TEST and the exact email beneath it", () => {
    const t = testMessage({ to: SCOOTER, token: TOKEN, address: ADDRESS, replyTo: SCOOTER });
    expect(t.subject).toBe(`TEST - ACTION REQUIRED: ${SUBJECT}`);
    for (const body of [t.text, t.html]) {
      for (const line of TEST_TOP) expect(body).toContain(line);
      expect(body.indexOf(TEST_TOP[0]!)).toBeLessThan(body.indexOf("THE EMAIL STARTS BELOW"));
      expect(body.split("You're getting this because").length - 1).toBe(1);
    }
    expect(t.text).toContain(REASON);
    const real = message({ to: SCOOTER, first: "Scooter", token: TOKEN, address: ADDRESS, replyTo: SCOOTER, wave: 1 });
    expect(t.text).toContain(real.text.trimEnd());
  });
});

describe("counts afterwards", () => {
  it("counts opens, clicks, stops and goals from the people emailed", () => {
    const sent = [{ email: "a@example.com", id: "1", at: "2026-12-28T16:00:00Z" }, { email: "b@example.com", id: "2", at: "2026-12-28T16:00:00Z" }];
    const goal = (email: string, created_at: string, tags = "") => ({ email, created_at, tags, created_by: "site_form:joinwestpeek.com:nye-2027-goals" });
    const out = summarize({
      sent, events: new Map([["1", "clicked"], ["2", "delivered"]]), suppressions: [], stopped: new Set(["b@example.com"]),
      rows: [goal("a@example.com", "2026-12-28T17:00:00Z"), goal("c@example.com", "2026-12-29T00:00:00Z"), goal("a@example.com", "2026-12-01T00:00:00Z"), goal("d@example.com", "2026-12-29T00:00:00Z", "TEST")],
    });
    expect(out).toMatchObject({ sent: 2, delivered: 2, opened: 1, clicked: 1, unsubscribed: 1, goalsSinceFirstSend: 2, goalsFromPeopleWeEmailed: 1 });
  });
});

describe("the sending domain's records", () => {
  const resend = [
    { record: "SPF", type: "MX", name: "send.news", value: "feedback-smtp.example.com", priority: 10 },
    { record: "SPF", type: "TXT", name: "send.news", value: "v=spf1 include:example.com ~all" },
    { record: "DKIM", type: "TXT", name: "resend._domainkey.news", value: "p=abc" },
  ];

  it("creates only under the subdomain and leaves what exists alone", () => {
    const { create, keep } = planDns(resend, [{ name: "resend._domainkey.news.joinwestpeek.com", type: "TXT", content: '"p=abc"' }]);
    expect(keep.length).toBe(1);
    expect(create.map((r) => r.name)).toEqual(["send.news.joinwestpeek.com", "send.news.joinwestpeek.com", "_dmarc.news.joinwestpeek.com"]);
    expect(() => planDns([{ type: "TXT", name: "@", value: "x" }], [])).toThrow("DNS_OUTSIDE_SUBDOMAIN");
    expect(() => planDns([{ type: "TXT", name: "_dmarc", value: "x" }], [])).toThrow("DNS_OUTSIDE_SUBDOMAIN");
    expect(() => planDns(resend, [{ name: "resend._domainkey.news.joinwestpeek.com", type: "TXT", content: "p=other" }])).toThrow("DNS_EXISTS");
  });
});

describe("files and outside services", () => {
  let io: typeof import("../scripts/ops/nye-email/io.mjs");
  const folder = mkdtempSync(join(tmpdir(), "nye-"));
  beforeAll(async () => {
    vi.stubEnv("NYE_DIR", folder);
    io = await import("../scripts/ops/nye-email/io.mjs");
  });
  afterEach(() => vi.unstubAllGlobals());
  const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    async () => new Response(JSON.stringify(body), { status, headers });
  const quick = { sleep: async () => {} };

  it("writes only into the folder it was given, never the real one", () => {
    expect(io.at("ledger.jsonl")).toBe(join(folder, "ledger.jsonl"));
  });

  it("retries a dropped read and never a post", async () => {
    let calls = 0;
    const flaky = async () => {
      if (++calls === 1) throw new TypeError("fetch failed");
      return new Response("{}");
    };
    await io.http("https://example.com/x", {}, { fetchImpl: flaky, ...quick });
    expect(calls).toBe(2);
    calls = 0;
    await expect(io.http("https://example.com/x", { method: "POST" }, { fetchImpl: flaky, ...quick })).rejects.toThrow("fetch failed");
    expect(calls).toBe(1);
  });

  it("lets one sender run at a time and takes over a dead one's lock", () => {
    const release = io.takeLock();
    expect(() => io.takeLock()).toThrow("ALREADY_RUNNING");
    release();
    writeFileSync(io.at("send.lock"), "999999999");
    io.takeLock()();
  });

  it("keeps the ledger on disk across runs", () => {
    io.fileLedger().append({ t: "intent", key: "k", wave: 1, emails: ["a@example.com"], at: "2026-12-28T16:00:00Z" });
    io.fileLedger().saveCall("k", [{ to: ["a@example.com"] }]);
    expect(ledgerState(io.fileLedger().records()).claimed.get("a@example.com")).toBe(1);
    expect(io.fileLedger().loadCall("k")).toEqual([{ to: ["a@example.com"] }]);
  });

  it("reads a free Resend plan from its header, and stops when Resend is down", async () => {
    const free = io.resendClient({ key: "k", ...quick, fetchImpl: answer({ data: [] }, 200, { "x-resend-daily-quota": "1" }) });
    expect((await free.resend()).freePlan).toBe(true);
    const paid = io.resendClient({ key: "k", ...quick, fetchImpl: answer({ data: [] }) });
    expect((await paid.resend()).freePlan).toBe(false);
    const down = io.resendClient({ key: "k", ...quick, fetchImpl: answer({}, 500) });
    await expect(down.suppressions()).rejects.toThrow("HTTP");
    await expect(io.resendClient({ key: "k", ...quick, fetchImpl: answer({ nope: true }) }).suppressions()).rejects.toThrow("RESEND_READ");
  });

  it("never counts a NeverBounce error as a result", async () => {
    // A failed answer that still carries numbers and a "complete" job: none of it may be used.
    const failed = { status: "auth_failure", credits_info: { paid_credits_remaining: 9000 }, job_status: "complete", job_id: 9, total_pages: 0, results: [] };
    const api = io.neverBounce({ key: "k", ...quick, fetchImpl: answer(failed) });
    await expect(api.credits()).rejects.toThrow("NEVERBOUNCE");
    await expect(api.results(1)).rejects.toThrow("NEVERBOUNCE");
    await expect(api.create(["a@example.com"], "x")).rejects.toThrow("NEVERBOUNCE");
  });

  it("stops when an opt-out list cannot be read", async () => {
    for (const key of ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"]) vi.stubEnv(key, "x");
    vi.stubGlobal("fetch", async (url: string) =>
      new Response(JSON.stringify(url.includes("?name=") ? { result: [{ name: url.split("=")[1], uuid: "u" }] } : { success: false })));
    const read = await io.optOutReader();
    await expect(read()).rejects.toThrow("D1");
  });
});
