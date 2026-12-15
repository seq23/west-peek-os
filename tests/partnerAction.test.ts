import { describe, expect, it } from "vitest";
import { headingOf, partnerActionEmail } from "../src/shared/email/partnerAction";

/** Her ruling 14 Dec 2026: ACTION REQUIRED in the subject when he has something to do; the body marks (A) what is not live until he answers and (B) his to-do. */
describe("partner emails mark his asks", () => {
  it("recognises the two headings however they are lettered or punctuated, and nothing else", () => {
    expect(headingOf("A) Not live until you reply:")).toBe("notLive");
    expect(headingOf("**NOT LIVE YET UNTIL YOU ANSWER**")).toBe("notLive");
    expect(headingOf("B. Your to-do")).toBe("todo");
    expect(headingOf("YOUR TO DO:")).toBe("todo");
    expect(headingOf("Your to-do list is empty, nothing for you to do today.")).toBeNull();
    expect(headingOf("It is not live until you reply to the prize question and the date.")).toBeNull();
  });

  it("an ask in the body puts ACTION REQUIRED on the subject once, and the headings stand out in the HTML", () => {
    const out = partnerActionEmail("Top Barz: done", "Hi\n\nYour to-do:\nFlip the Analytics setting.");
    expect("error" in out).toBe(false);
    if ("error" in out) return;
    expect(out.subject).toBe("ACTION REQUIRED: Top Barz: done");
    expect(out.sections).toEqual({ notLive: false, todo: true });
    expect(out.html).toContain("YOUR TO-DO</p>");
    const again = partnerActionEmail("action required: Top Barz", "Not live until you reply\nThe prize.");
    expect("error" in again ? again.error : again.subject).toBe("ACTION REQUIRED: Top Barz");
  });

  it("no ask leaves the subject alone; ACTION REQUIRED with no marked ask is refused", () => {
    const plain = partnerActionEmail("Top Barz: live", "All of it is live <now>.");
    expect("error" in plain ? plain.error : plain.subject).toBe("Top Barz: live");
    if (!("error" in plain)) expect(plain.html).toBe("<p>All of it is live &lt;now&gt;.</p>");
    expect("error" in partnerActionEmail("ACTION REQUIRED: Top Barz", "All live.")).toBe(true);
  });
});
