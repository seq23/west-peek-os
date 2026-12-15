/**
 * WORKING OUT A NAMED PERSON'S ADDRESS (owner, 15 Dec 2026: "Build it that way"; services/tlcAddressGuess.ts).
 * Likely addresses from the name and the brand's domain, checked one at a time; exactly one is ever used. Fake people and
 * domains only. NeverBounce is a stand-in that answers from a table.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { brandDomain, guessesFor, patternOf, pickAddress } from "../src/worker/services/tlcAddressGuess";
import { addressCleared } from "../src/worker/services/tlcVolume";
import type { AddressResult } from "../src/shared/tlc/volume";

let t: TestDb;
let env: Env;
const NOW = new Date("2026-12-15T20:00:00.000Z");
beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
});
afterAll(async () => disposeTestDb(t));

/** A stand-in NeverBounce: answers from `answers` (anything else is invalid) and records every address it was asked. */
function nb(answers: Record<string, AddressResult | null>, asked: string[] = []) {
  return { asked, check: async (e: string) => { asked.push(e); return e in answers ? answers[e]! : "invalid"; } };
}

describe("the likely addresses", () => {
  it("are built from the full name, most common first, with accents and punctuation dropped", () => {
    expect(guessesFor("José Álvarez-Ruiz", "brand.example").map((g) => g.email)).toEqual([
      "jose.alvarezruiz@brand.example", "jose@brand.example", "jalvarezruiz@brand.example", "josealvarezruiz@brand.example", "j.alvarezruiz@brand.example", "jose_alvarezruiz@brand.example",
    ]);
    expect(patternOf("Maya Chen", "mchen@brand.example")).toBe("flast");
  });
  it("never a shared inbox, and nothing from a single name", () => {
    expect(guessesFor("Sales Person", "brand.example").map((g) => g.email)).not.toContain("sales@brand.example");
    expect(guessesFor("Cher", "brand.example")).toEqual([]);
  });
  it("the domain is the brand's: the one research gave, else the page's host, never a social site or free mail", () => {
    expect(brandDomain("@Brand.Example", "https://linkedin.com/in/x")).toBe("brand.example");
    expect(brandDomain("", "https://www.leaf.example/team", "Leaf")).toBe("leaf.example");
    // A publisher's page that names the person is no evidence of the brand's domain: no guess.
    expect(brandDomain("", "https://www.forbes.com/profile/maya", "Leaf")).toBeNull();
    expect(brandDomain("", "https://news.example/leaf-hires-maya", "Leaf")).toBeNull();
    expect(brandDomain("", "https://www.leaf.example/team")).toBeNull();
    expect(brandDomain("", "https://shop.leafandco.co.uk/about", "Leaf & Co")).toBe("shop.leafandco.co.uk");
    expect(brandDomain("", "https://www.linkedin.com/in/maya")).toBeNull();
    expect(brandDomain("gmail.com", "")).toBeNull();
  });
});

describe("one address, never several", () => {
  it("the first guess NeverBounce calls valid is the one used, and no guess after it is checked", async () => {
    const n = nb({ "maya@one.example": "valid", "maya.chen@one.example": "invalid" });
    expect(await pickAddress(env, { name: "Maya Chen", domain: "one.example" }, NOW, n.check)).toEqual({ ok: true, email: "maya@one.example", kind: "VALID", pattern: "first" });
    expect(n.asked).toEqual(["maya.chen@one.example", "maya@one.example"]);
  });

  it("a catch-all domain: one address in the domain's usual pattern, after a single check", async () => {
    // one.example is now known to use first@ (the valid guess above).
    const n = nb({ "lee.ortiz@one.example": "catchall" });
    expect(await pickAddress(env, { name: "Lee Ortiz", domain: "one.example" }, NOW, n.check)).toEqual({ ok: true, email: "lee@one.example", kind: "CATCHALL", pattern: "first" });
    expect(n.asked).toEqual(["lee.ortiz@one.example"]);
    // A domain with nothing known: first.last.
    const m = nb({ "ana.lee@two.example": "catchall" });
    expect(await pickAddress(env, { name: "Ana Lee", domain: "two.example" }, NOW, m.check)).toMatchObject({ ok: true, email: "ana.lee@two.example", kind: "CATCHALL" });
  });

  it("only the chosen catch-all address passes NeverBounce before email 1; any other catch-all address is refused", async () => {
    await env.WP_OS_DB.prepare("INSERT INTO tlc_address_check (email, result, source, checked_at) VALUES ('lee@one.example', 'catchall', 'neverbounce', ?1), ('someone@one.example', 'catchall', 'neverbounce', ?1)").bind(NOW.toISOString()).run();
    expect(await addressCleared(env, "lee@one.example", NOW)).toEqual({ ok: true });
    expect(await addressCleared(env, "someone@one.example", NOW)).toEqual({ ok: false, refused: "catchall" });
  });

  it("NeverBounce down: nothing is decided or kept; none valid: why not, in words", async () => {
    const down = nb({ "omar.reyes@three.example": null });
    expect(await pickAddress(env, { name: "Omar Reyes", domain: "three.example" }, NOW, down.check)).toEqual({ ok: false, wait: "NeverBounce could not be asked yet" });
    expect(await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_address_guess WHERE domain = 'three.example'").first()).toBeNull();
    const none = nb({});
    expect(await pickAddress(env, { name: "Omar Reyes", domain: "three.example" }, NOW, none.check)).toEqual({ ok: false, why: "no address worked out for Omar Reyes at three.example came back valid" });
    expect(none.asked).toHaveLength(6);
    expect(await pickAddress(env, { name: "Omar Reyes", domain: null }, NOW, none.check)).toHaveProperty("why");
  });

  it("after a bounce the next guess is never tried", async () => {
    await env.WP_OS_DB.prepare("INSERT OR REPLACE INTO tlc_address_check (email, result, source, checked_at) VALUES ('maya@one.example', 'bounced', 'bounce', ?1)").bind(NOW.toISOString()).run();
    const n = nb({ "maya.chen@one.example": "valid" });
    expect(await pickAddress(env, { name: "Maya Chen", domain: "one.example" }, NOW, n.check)).toEqual({ ok: false, why: "an address worked out for Maya Chen at one.example bounced, so no other is tried" });
    expect(n.asked).toEqual([]);
  });
});
