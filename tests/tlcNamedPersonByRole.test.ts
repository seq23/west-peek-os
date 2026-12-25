/**
 * "Loosen the rule" (owner, 15 Dec 2026, migration 0335): a first email to a brand needs a live page that shows the
 * person's name with a partnership, brand, marketing, community or events role. The address may come from research or a
 * data source (NeverBounce must call it valid before email 1, unchanged). A shared inbox is never a person.
 */
import { describe, expect, it } from "vitest";
import { personOnPage } from "../src/worker/services/tlcNamedPerson";
import { contactReadOffPage } from "../src/worker/services/tlcMustPitch";

const TEAM_PAGE = "Our team. Maya Chen, Head of Brand Partnerships. Omar Reyes, Chief Financial Officer. Lee Ortiz, Community Lead.";

describe("the page shows the person with a fitting role", () => {
  it("a name beside a partnerships, brand, community or devrel title passes", () => {
    expect(personOnPage(TEAM_PAGE, "Maya Chen")).toBe(true);
    expect(personOnPage(TEAM_PAGE, "Lee Ortiz")).toBe(true);
    expect(personOnPage("Speakers: Dana Wu (Developer Relations, Acme)", "Dana Wu")).toBe(true);
    expect(personOnPage("PRESS RELEASE. “We love tea,” said José Álvarez, VP Marketing.", "Jose Alvarez")).toBe(true);
    // 25 Dec 2026: at a small brand the founder or owner decides.
    expect(personOnPage("Meet Kim Park, Founder and CEO of a small studio.", "Kim Park")).toBe(true);
    expect(personOnPage("Ravi Shah, Co-founder", "Ravi Shah")).toBe(true);
    // 25 Dec 2026: markup between the name and the title does not count as distance.
    expect(personOnPage(`<div class="wp-block-flex-item"><div class="font-reader font-medium tracking-wider text-lg" style="color:"><div><strong>Anna Lin</strong></div></div></div>\n\n<div class="wp-block-flex-item"><div class="font-reader font-light tracking-wider text-base" style="color:"><div><strong>Senior Director, Enterprise Communications</strong></div></div></div>`, "Anna Lin")).toBe(true);
    expect(personOnPage("<script>var x = 'Anna Lin marketing';</script><p>Anna Lin</p>", "Anna Lin")).toBe(false);
  });

  it("a name with no fitting role near it, a name not on the page, or no name does not", () => {
    expect(personOnPage("Founded in 2019 by Omar Reyes. ".concat("Lorem ipsum dolor sit amet. ".repeat(12), "Contact our partnerships team."), "Omar Reyes")).toBe(false);
    expect(personOnPage(TEAM_PAGE, "Ana Lee")).toBe(false);
    expect(personOnPage(TEAM_PAGE, "  ")).toBe(false);
    // A name inside another word is not that name.
    expect(personOnPage("Brand partnerships: Diana Leeson", "Ana Lee")).toBe(false);
  });
});

describe("one check for the brand batch and must-pitch", () => {
  const live = async () => true;
  const dead = async () => false;
  const page = (t: string | null) => async () => t;
  it("the person on a live page with their role, and their own address from anywhere: queued", async () => {
    expect(await contactReadOffPage("Maya Chen", "maya@brand.example", "https://brand.example/team", live, page(TEAM_PAGE))).toBeNull();
  });
  it("a shared inbox, a dead page, no page, or a person the page does not show: why not, in words", async () => {
    expect(await contactReadOffPage("Maya Chen", "press@brand.example", "https://brand.example/team", live, page(TEAM_PAGE))).toBe("press@brand.example is a shared inbox");
    expect(await contactReadOffPage("Maya Chen", "hello@brand.example", "https://brand.example/team", live, page(TEAM_PAGE))).toBe("hello@brand.example is a shared inbox");
    expect(await contactReadOffPage("Maya Chen", "maya@brand.example", "https://brand.example/team", dead, page(TEAM_PAGE))).toBe("the source page did not answer");
    expect(await contactReadOffPage("Maya Chen", "maya@brand.example", "", live, page(TEAM_PAGE))).toBe("no address and page");
    expect(await contactReadOffPage("Maya Chen", "not-an-address", "https://brand.example/team", live, page(TEAM_PAGE))).toBe("no address and page");
    expect(await contactReadOffPage("Ana Lee", "ana@brand.example", "https://brand.example/team", live, page(TEAM_PAGE))).toBe("no named person on the page");
    expect(await contactReadOffPage("Maya Chen", "maya@brand.example", "https://brand.example/team", live, page(null))).toBe("no named person on the page");
  });
});
