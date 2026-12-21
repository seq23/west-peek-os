// The private briefing page: each state says the true thing, and a body can only ever show text and safe links.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BriefingContent, type BriefingView } from "../src/client/pages/BriefingPage";

const base: BriefingView = { id: "brf_x", kind: "topic", topic: "how emerging managers are raising first funds", status: "READY", chief: "Wren", headline: "First-time managers are raising slower",
  one_thing: "Say the median close is longer", body_md: "## What this means for West Peek\nLine with **bold** and [the source](https://example.org/a).\n- one\n- two", fail_reason: null,
  window: { start: "2026-12-01T00:00:00Z", end: "2026-12-21T00:00:00Z" }, created_at: "2026-12-21T15:00:00Z", finished_at: "2026-12-21T15:20:00Z", deadline_at: "2026-12-21T16:30:00Z" };
const html = (over: Partial<BriefingView>) => renderToStaticMarkup(createElement(BriefingContent, { data: { ...base, ...over }, back: createElement("button", null, "Back") }));

describe("the briefing page", () => {
  it("a finished briefing shows the headline, the one thing to say, the sections and source links that open safely", () => {
    const out = html({});
    expect(out).toContain("First-time managers are raising slower");
    expect(out).toContain("The one thing to say");
    expect(out).toContain("What this means for West Peek");
    expect(out).toMatch(/<a href="https:\/\/example.org\/a" target="_blank" rel="noopener noreferrer">/);
  });
  it("a body can never become a script, data link or markup", () => {
    const out = html({ body_md: "[x](javascript:alert(1)) [y](data:text/html,hi) <img src=x onerror=alert(1)>" });
    expect(out).not.toMatch(/href="(javascript|data):/);
    expect(out).not.toContain("<img");
  });
  it("a failed one says by name why, that nothing was sent, and shows no body", () => {
    const out = html({ status: "FAILED", body_md: "SHOULD-NOT-SHOW", headline: null, fail_reason: "the web research did not finish" });
    expect(out).toContain("could not be written");
    expect(out).toContain("the web research did not finish");
    expect(out).toContain("Nothing was sent to anyone");
    expect(out).not.toContain("SHOULD-NOT-SHOW");
  });
  it("one still being written says so and promises only an email, with no body", () => {
    const out = html({ status: "RESEARCHING", body_md: "SHOULD-NOT-SHOW", headline: null });
    expect(out).toContain("still on it");
    expect(out).toContain("or a note saying what stopped it");
    expect(out).not.toContain("SHOULD-NOT-SHOW");
  });
  it("a READY row with an empty body is never shown as a finished briefing", () => {
    const out = html({ body_md: null });
    expect(out).not.toContain("The one thing to say");
  });
});
