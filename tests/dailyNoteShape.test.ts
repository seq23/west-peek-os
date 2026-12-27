/**
 * Wren's daily note (owner, 27 Dec 2026: "the what i found section of tht email is stupid -- what is that section
 * supposed to be?"). Every line she wrote, headings included, arrived as one list under "What I found".
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderExecEmail } from "../src/shared/email/execEmail";
import { sessionEmail } from "../src/worker/services/partnerSession";

const NOTE = [
  "Two things moved today.",
  "**Needs you**\n- Say yes or no to the fixture venue",
  "**Done**\n- The fixture address works\n- The fixture sync is running",
  "In progress:\n- Fixture page, Porter has it, Tuesday",
].join("\n\n");
const labels = (title: string, reply: string, stuck?: string[]) => sessionEmail(title, reply, null, null, null, stuck).sections.map((s) => s.label);
const section = (reply: string, label: string) => sessionEmail("Wren daily session", reply).sections.find((s) => s.label === label)?.bullets;

describe("the daily note", () => {
  it("keeps her headings as headings and opens with what needs the partner", () => {
    expect(labels("Wren daily session", NOTE, ["Fixture card has not moved"])).toEqual(["Needs you", "Done", "In progress", "Not cleared by the team"]);
    expect(section(NOTE, "Done")).toEqual(["The fixture address works", "The fixture sync is running"]);
    const { text } = renderExecEmail({ employee: "Wren", ...sessionEmail("Wren daily session", NOTE) } as never);
    expect(text).not.toMatch(/What you asked|What I found/);
  });
  it("puts what needs the partner first wherever she wrote it", () => {
    expect(labels("Wren daily session", "Quiet.\n\n**Done**\n- One\n\n**Needs you**\n- Two")).toEqual(["Needs you", "Done"]);
  });
  it("says so when nothing needs the partner, and still renders with no headings at all", () => {
    expect(section("Quiet.\n\n- One line", "Needs you")).toEqual(["Nothing today."]);
    expect(section("Quiet.\n\n- One line", "Also today")).toEqual(["One line"]);
    expect(labels("Wren daily session", "Quiet.")).toEqual(["Needs you", "Also today"]);
  });
  it("loses nothing when the note opens on a heading", () => {
    const out = sessionEmail("Wren daily session", "**Needs you**\n- Decide the fixture");
    expect(out.tldr).toBe("Here is today.");
    expect(out.sections[0]).toEqual({ label: "Needs you", bullets: ["Decide the fixture"] });
  });
  it("never drops a line, however long the note", () => {
    const many = Array.from({ length: 20 }, (_, i) => `- line ${i}`).join("\n");
    expect(section(`Busy.\n\n**Done**\n${many}`, "Done")).toHaveLength(20);
  });
});

describe("a job the partner did ask for", () => {
  it("still says what was asked, then what was found", () => {
    expect(labels("Send me the fixture summary.", "Steady.\n\n- One\n- Two")).toEqual(["What you asked", "What I found"]);
    expect(labels("Send me the fixture summary.", "Steady.")).toEqual(["What you asked", "What I found"]);
  });
});

it("she is told the shape, and to leave bank and card alerts out", () => {
  const prompt = readFileSync("scripts/duties/partner-session-prompt.md", "utf8");
  for (const heading of ["**Needs you**", "**Done**", "**In progress**"]) expect(prompt).toContain(heading);
  expect(prompt).toMatch(/Never report a bank or card alert/);
});
