/** Panel decisions 7, 19 and 26: the code locks on the final words. Made-up brands and a placeholder price. */
import { describe, expect, it } from "vitest";
import { finalLockRefusal, type FinalFacts } from "../src/shared/tlc/finalLocks";

const facts: FinalFacts = { brand: "Saysso", priceUsd: 1000, otherBrands: ["Lockprice", "Boardly"] };

describe("the final words of an email to a brand", () => {
  it.each([
    ["an insurance line", "Our events carry insurance."],
    ["a payment link", "You can pay here: https://buy.stripe.com/abc"],
    ["bank details", "Our routing number is on the second page."],
    ["an invoice before signature", "Here is your invoice for the evening."],
    ["a call ask", "Would you be open to a quick call next week?"],
    ["a calendar link", "Pick a time: https://calendly.com/someone"],
    ["a confirmed date", "The date is confirmed."],
    ["a confirmed room", "We've booked the room."],
    ["a day", "We would see you on March 18th."],
    ["a sole sponsorship", "You would be the exclusive sponsor."],
    ["a past evening", "Our last TLC evening was full."],
    ["past sponsors", "Previous sponsors found it useful."],
    ["guests already invited", "We have already invited the guests."],
    ["Wren as signer", "Talk soon,\nWren"],
    ["a denial of the assistant", "Rest assured, this is not automated."],
    ["another brand", "We are also speaking with Boardly."],
    ["another figure", "The level is $500 for the evening."],
    ["a rounded-up community", "Our community of 6,000 will love it."],
    ["an exact community count", "We have 5,000 members."],
    ["a bigger claim", "about 5,000+ members"],
    ["another room count", "We run 30 rooms."],
    ["an exact room count", "We run 25 rooms."],
    ["another sponsor cap", "Each evening takes up to five sponsors."],
    ["guest data for everyone", "You get the attendee list afterwards."],
  ])("refuses %s", (_what, text) => {
    expect(finalLockRefusal(text, facts)).toEqual(expect.any(String));
  });

  it.each([
    "The level is $1,000 for the evening.",
    "The month is March or later, and nothing is fixed until a sponsor signs.",
    "The community is about 5,000 members across 25+ rooms.",
    "Each evening takes up to three non-competing sponsors, or 3 non-competing sponsors at most.",
    "You get guest details only for guests who choose to share them: the attendee list is opt-in.",
    "I read and approve every email myself; an assistant helps me draft and track replies.",
    "Happy to answer anything here by email. Saysso would get a table.",
    "Payment is due only after a signed agreement.",
    "If you change your mind before the date is confirmed, you are refunded.",
    "We take care of the room, the guest list, the invitations and the evening itself.",
  ])("lets the truth through: %s", (text) => {
    expect(finalLockRefusal(text, facts)).toBeNull();
  });

  it.each([
    "Here is your invoice for the evening.",
    "The date is confirmed.",
    "We've booked the room.",
    "We would see you on March 18th.",
    "You are confirmed as our sponsor.",
    "The level is $500 for the evening.",
  ])("opens money and lock-in words only when both partners said yes: %s", (text) => {
    expect(finalLockRefusal(text, facts)).toEqual(expect.any(String));
    expect(finalLockRefusal(text, { ...facts, bothYes: false })).toEqual(expect.any(String));
    expect(finalLockRefusal(text, { ...facts, bothYes: true })).toBeNull();
  });

  it.each([
    "Our events carry insurance.",
    "You can pay here: https://buy.stripe.com/abc",
    "Our routing number is on the second page.",
    "Would you be open to a quick call next week?",
    "You would be the exclusive sponsor.",
    "Our last TLC evening was full.",
    "We have already invited the guests.",
    "Talk soon,\nWren",
    "Rest assured, this is not automated.",
    "We are also speaking with Boardly.",
    "We have 5,000 members.",
    "Each evening takes up to five sponsors.",
    "You get the attendee list afterwards.",
  ])("stays shut whoever said yes: %s", (text) => {
    expect(finalLockRefusal(text, { ...facts, bothYes: true })).toEqual(expect.any(String));
  });

  it("allows no figure at all when the price is unread", () => {
    expect(finalLockRefusal("The level is $1,000 for the evening.", { ...facts, priceUsd: null })).toEqual(expect.any(String));
    expect(finalLockRefusal("The level is $1,000 for the evening.", { ...facts, priceUsd: null, bothYes: true })).toEqual(expect.any(String));
  });

  it("does not take the brand's own name, or a longer brand holding it, for another brand", () => {
    expect(finalLockRefusal("Saysso gets a table.", { ...facts, otherBrands: ["Saysso"] })).toBeNull();
    expect(finalLockRefusal("Saysso Labs gets a table.", { ...facts, brand: "Saysso Labs", otherBrands: ["Saysso"] })).toBeNull();
  });
});
