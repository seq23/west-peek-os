/**
 * The brand finder looks ahead: every future club with a topic is searched, a club that is not open yet fills Parker's
 * list and never a deal, and a brand only gets in with a public fact showing it can afford $10,000.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DRIP_DEPS } from "./helpers/tlcSamplesPdf";
import { contactsAreChecked } from "./helpers/namedContacts";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { openBrandBatchCard, runDrip, runTlcCard } from "../src/worker/services/learningClub";
import { promoteProspects } from "../src/worker/services/tlcVolume";
import { sweepOnce } from "../src/worker/services/workSweep";
import type { Env } from "../src/worker/env";

const NOW = new Date("2026-12-28T14:00:00Z");
const MARCH_TOPIC = "Money habits that stick";
const MAY_TOPIC = "Sleep and recovery";

type Person = { brand: string; name: string };
let t: TestDb;
let env: Env;
let pages: Record<string, string>;
let prompts: string[];
let queues: Record<string, Array<Array<Record<string, unknown>>>>;
let mustAnswer: Array<Record<string, unknown>>;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z]+/g, "");
function contact({ brand, name }: Person) {
  const url = `https://${slug(brand)}.example/contact`;
  const email = `${name.split(" ")[0]!.toLowerCase()}@${slug(brand)}.example`;
  pages[url] = `Partnerships: ${name}, ${email}`;
  return { brand, contact_name: name, contact_email: email, contact_source_url: url };
}

const WORDS = ["Alpha", "Bravo", "Cedar", "Delta", "Ember", "Fjord", "Grove", "Harbor", "Iris", "Juniper", "Kestrel", "Lumen", "Maple", "Nimbus", "Orchid", "Prairie", "Quartz", "Ridge", "Sable", "Tundra"];
function brandRow(word: string, extra: Record<string, unknown> = {}) {
  return {
    size: "MID",
    afford_evidence: `${word} sponsored a national wellness series in 2025`,
    afford_evidence_url: `https://proof.example/${word.toLowerCase()}`,
    category: `${word} goods`,
    why_fit: `${word} talks to the same room.`,
    ...contact({ brand: `${word} Labs`, name: `Dana ${word}` }),
    ...extra,
  };
}
const threes = <T>(rows: T[]): T[][] => Array.from({ length: Math.ceil(rows.length / 3) }, (_, i) => rows.slice(i * 3, i * 3 + 3));

async function addEvent(id: string, month: string, date: string, topic: string, status: string): Promise<void> {
  await t.db
    .prepare(
      `INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token)
       VALUES (?1, ?2, ?3, 'EVENING', ?4, 'A hands-on evening.', ?5, '[]', ?6)`,
    )
    .bind(id, month, date, topic, status, id.padEnd(32, "0"))
    .run();
}

async function runBatch(at: Date): Promise<{ opened: boolean; description: string }> {
  const { opened, cardId } = await openBrandBatchCard(env, at);
  const search = async (_e: unknown, _a: unknown, prompt: string) => {
    prompts.push(prompt);
    const month = prompt.includes(`- May 2027: "`) ? "2027-05" : "2027-03";
    const answer = /must_pitch/.test(prompt) ? { brands: [], must_pitch: month === "2027-03" ? mustAnswer : [] } : { brands: (queues[month]?.shift() ?? []).map((b) => ({ ...b, month })) };
    return { ok: true as const, text: JSON.stringify(answer), detail: "ok" };
  };
  for (let i = 0; i < 40 && cardId; i++) {
    const card = await t.db.prepare("SELECT state FROM work_card WHERE id = ?1").bind(cardId).first<{ state: string }>();
    if (card?.state === "DONE" || card?.state === "BLOCKED") break;
    await t.db.prepare("UPDATE work_card SET lease_until = NULL").run();
    await sweepOnce(env, at, {
      tlc: (e, c) =>
        runTlcCard(e, c, { search, urlCheck: async (url: string) => !url.includes("dead.example"), pageText: async (url: string) => pages[url] ?? null, now: at }),
    });
  }
  const done = cardId ? await t.db.prepare("SELECT description FROM work_card WHERE id = ?1").bind(cardId).first<{ description: string }>() : null;
  return { opened, description: done?.description ?? "" };
}

const prospects = async (eventId: string) =>
  (await t.db.prepare("SELECT brand, promoted_at, found_topic, why_fit FROM tlc_prospect WHERE event_id = ?1 ORDER BY brand").bind(eventId).all<{ brand: string; promoted_at: string | null; found_topic: string | null; why_fit: string }>()).results;
const deals = async (eventId: string) =>
  (await t.db.prepare("SELECT brand FROM tlc_deal WHERE event_id = ?1 ORDER BY brand").bind(eventId).all<{ brand: string }>()).results.map((r) => r.brand);
const dropped = async () =>
  (await t.db.prepare("SELECT payload_json AS p FROM event_record WHERE event_type = 'tlc.batch_club_done'").all<{ p: string }>()).results.flatMap((r) => (JSON.parse(r.p) as { dropped: string[] }).dropped);

beforeEach(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs } as Partial<Env>);
  await contactsAreChecked(t.db);
  pages = {};
  prompts = [];
  queues = {};
  mustAnswer = [];
  await addEvent("evmarch", "2027-03", "2027-03-18", MARCH_TOPIC, "TOPIC_READY");
  await addEvent("evmay", "2027-05", "2027-05-20", MAY_TOPIC, "PLANNING");
});
afterEach(async () => {
  await disposeTestDb(t);
});

describe("the finder covers clubs that are not open yet", () => {
  it("searches a PLANNING month with a topic, lists its brands for Parker, queues and sends nothing for it", async () => {
    queues["2027-03"] = threes(WORDS.slice(0, 3).map((w) => brandRow(w)));
    queues["2027-05"] = threes(WORDS.slice(3, 15).map((w) => brandRow(w, { size: "BIG" })));
    const { opened, description } = await runBatch(NOW);
    expect(opened).toBe(true);
    expect(prompts.some((p) => p.includes(`- May 2027: "${MAY_TOPIC}"`))).toBe(true);
    // Twelve good ones offered, three a search: ten are kept for the club.
    const may = await prospects("evmay");
    expect(may).toHaveLength(10);
    expect(may.every((r) => r.promoted_at === null && r.found_topic === MAY_TOPIC)).toBe(true);
    expect(may[0]!.why_fit).toMatch(/Can afford \$10K: Delta sponsored a national wellness series in 2025 \(https:\/\/proof\.example\/delta\)/);
    expect(await deals("evmay")).toEqual([]);
    expect(await deals("evmarch")).toEqual(["Alpha Labs", "Bravo Labs", "Cedar Labs"]);
    expect(description).toContain("• March 2027: 3 brand(s) queued.");
    expect(description).toContain("• May 2027: 10 brand(s) added to Parker's list, held until the club opens.");

    await runDrip(env, NOW, "west-peek", DRIP_DEPS);
    const sent = (await t.db.prepare("SELECT d.brand AS brand, m.subject AS subject, m.body AS body FROM tlc_drip_message m JOIN tlc_deal d ON d.id = m.deal_id").all<{ brand: string; subject: string; body: string }>()).results;
    expect(sent.length).toBeGreaterThan(0);
    for (const m of sent) {
      expect(["Alpha Labs", "Bravo Labs", "Cedar Labs"]).toContain(m.brand);
      expect(`${m.subject}\n${m.body}`).not.toMatch(/Can afford|proof\.example/);
    }
  });

  it("does not search a month with no topic or a cancelled one", async () => {
    await addEvent("evjune", "2027-06", "2027-06-17", "", "PLANNING");
    await addEvent("evapril", "2027-04", "2027-04-15", "Cancelled topic", "CANCELLED");
    await runBatch(NOW);
    expect(prompts.some((p) => p.includes("June 2027") || p.includes("April 2027: \""))).toBe(false);
  });

  it("searches a club six months out and not one seven months out", async () => {
    await addEvent("evjune", "2027-06", "2027-06-17", "Six months out topic", "PLANNING");
    await addEvent("evjuly", "2027-07", "2027-07-15", "Seven months out topic", "PLANNING");
    await runBatch(NOW);
    expect(prompts.some((p) => p.includes("Six months out topic"))).toBe(true);
    expect(prompts.some((p) => p.includes("Seven months out topic"))).toBe(false);
  });
});

describe("a brand gets in only with a public fact that it can afford $10,000", () => {
  it("drops each failing brand with its own reason, and lets her must-pitch brands through without one", async () => {
    queues["2027-03"] = [
      [brandRow("Alpha", { size: "SMALL" }), brandRow("Bravo", { size: undefined }), brandRow("Cedar", { afford_evidence: "" })],
      [brandRow("Delta", { afford_evidence_url: "" }), brandRow("Ember", { afford_evidence_url: "https://dead.example/ember" }), brandRow("Fjord", { size: "BIG" })],
    ];
    mustAnswer = [
      { ...contact({ brand: "Google", name: "Priya Stone" }), email_domain: "google.example", pages_checked: [] },
      { ...contact({ brand: "Anthropic", name: "Marco Lane" }), email_domain: "anthropic.example", pages_checked: [] },
    ];
    await runBatch(NOW);
    expect(await dropped()).toEqual(
      expect.arrayContaining([
        "Alpha Labs: too small for a $10,000 sponsorship",
        "Bravo Labs: not sized as a big or medium company",
        "Cedar Labs: no public fact shows it can afford $10K",
        "Delta Labs: no page for the claim that it can afford $10K",
        "Ember Labs: the page for the claim that it can afford $10K does not answer",
      ]),
    );
    expect(await deals("evmarch")).toEqual(["Anthropic", "Fjord Labs", "Google"]);
  });
});

describe("a club that changes topic", () => {
  it("keeps the brand but neither counts nor promotes it until a search finds it for the new topic", async () => {
    await t.db.prepare("UPDATE tlc_event SET status = 'CANCELLED' WHERE id = 'evmarch'").run();
    queues["2027-05"] = [[brandRow("Delta")]];
    await runBatch(NOW);
    expect(await prospects("evmay")).toMatchObject([{ brand: "Delta Labs", found_topic: MAY_TOPIC }]);

    await t.db.prepare("UPDATE tlc_event SET topic = 'Running your first 10K', status = 'TOPIC_READY' WHERE id = 'evmay'").run();
    const stale = await promoteProspects(env, NOW, "west-peek", fetch, { page: async (u: string) => pages[u] ?? null });
    expect(stale.promoted).toEqual([]);
    expect(await deals("evmay")).toEqual([]);
    expect(await prospects("evmay")).toMatchObject([{ brand: "Delta Labs", promoted_at: null }]);

    // The next week's batch asks again under the new topic.
    queues["2027-05"] = [[brandRow("Delta")]];
    prompts = [];
    await runBatch(new Date("2027-01-04T14:00:00Z"));
    expect(prompts.some((p) => p.includes(`- May 2027: "Running your first 10K"`))).toBe(true);
    expect(await deals("evmay")).toEqual(["Delta Labs"]);
  });

  it("holds back for the topic alone: the same listed brand moves in once the topic it was found for is back", async () => {
    await t.db.prepare("UPDATE tlc_event SET status = 'CANCELLED' WHERE id = 'evmarch'").run();
    queues["2027-05"] = [[brandRow("Delta")]];
    await runBatch(NOW);
    // Everything else promotion needs is in order (a NeverBounce key and a "valid" answer), so only the topic decides.
    const checker = (async () => new Response(JSON.stringify({ status: "success", result: "valid" }), { status: 200 })) as typeof fetch;
    const promote = () =>
      promoteProspects({ ...env, WP_OS_NEVERBOUNCE_API_KEY: "nb_test" } as Env, NOW, "west-peek", checker, { page: async (u: string) => pages[u] ?? null });

    await t.db.prepare("UPDATE tlc_event SET topic = 'Running your first 10K', status = 'TOPIC_READY' WHERE id = 'evmay'").run();
    expect((await promote()).promoted).toEqual([]);

    await t.db.prepare("UPDATE tlc_event SET topic = ?1 WHERE id = 'evmay'").bind(MAY_TOPIC).run();
    expect((await promote()).promoted).toEqual(["Delta Labs (May 2027)"]);
  });
});
