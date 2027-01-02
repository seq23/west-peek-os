// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { invalidateAll } from "../src/client/lib/api";
import { DeckPanel } from "../src/client/pages/DeckPanel";
import { IdeasCard, LearningClubPage, ResearchLibraryPage } from "../src/client/pages/LearningClubPanel";
import { MeetPanel } from "../src/client/pages/MeetPanel";
import { PartnersPanel } from "../src/client/pages/PartnersPanel";
import { SecondariesPage } from "../src/client/pages/SecondariesPage";

/**
 * THE SCREEN OUTLIVES A REFETCH (1 Jan 2027). Coming back to the tab, or saving anything, refetches every read on the
 * page (`invalidateAll`). Screens that showed their loading line on any refetch took down what was on them: a half-typed
 * note, the box being typed in, the meeting room beside a Google Meet. The loading line belongs to the first read only.
 */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const REPLY = {
  id: "r1", deal_id: "d1", event_id: "e1", event_month: "2027-02", brand: "Sample Brand", kind: null, intent: "question",
  to: "hello@example.com", cc: [], subject: "Re: The Learning Club", body: "Thank you for asking.", their_text: "What is it?",
  state: "PENDING", round: "OWNER", pricing: false, plan: false, both: false, needed: [], answered: "", held_reason: null,
  page_url: null, received_at: "2027-01-01T10:00:00Z", books_call: false,
};
const IDEA = {
  id: "i1", topic: "Matcha", note: null, origin: "partner", origin_label: "A partner", suggested_by: "Parker",
  suggested_at: "2027-01-01T10:00:00Z", preferred_month: null, status: "PICKED", status_month: "2027-02", dropped_at: null, notes: [],
};
const VERSION = {
  id: "v1", version_no: 1, title: "Fund deck", origin: "BUILT", created_by: "Walker", created_by_type: "AI", document_id: null,
  page_count: null, change_summary: null, changed_fields_json: "[]", state: "PROPOSED", created_at: "2027-01-01T10:00:00Z",
};
const sleeve = (fundId: string) => ({
  opportunities: [], purchases: 0, sales: 0, stage_counts: {}, separation_rule: "",
  sleeve: { fund_id: fundId, fund_name: fundId, target_usd: null, target_source: "", deployed_usd: 0, deployed_source: "", positions: 0 },
});
const ANSWERS: Record<string, unknown> = {
  "/api/deck": { fund: { id: "f1", name: "Fund I" }, current: null, versions: [VERSION], staleness: null },
  "/api/rooms/partners": { events: [] },
  "/api/funds": { funds: [{ id: "f1", name: "Fund I" }] },
  "/api/secondaries?fund_id=f1": sleeve("f1"),
  "/api/me": { id: "u1", email: "hello@example.com", display_name: "Parker", role: "MANAGING_PARTNER" },
  "/api/meet/live/resolve?code=abc-defg-hij": { meeting_id: "m1", title: "Weekly call", call_ended_at: null, source: "calendar" },
  "/api/tlc/v2/overview": { global_sending_on: false, events: [], sponsors: [], drafts: [], replies: [REPLY], is_partner: true },
  "/api/tlc": { events: [], ideas: [IDEA], research: [], research_links: [] },
};

/** While `holding`, a read stays unanswered, as it is in the moment after the tab comes back. */
let holding = false;
const held: Array<() => void> = [];
vi.stubGlobal("fetch", (path: string) => {
  // The room's own reads are never answered here: the panel draws its waiting state, which is all these need.
  if (path.startsWith("/api/meetings/")) return new Promise<Response>(() => {});
  const answer = (): Response => new Response(JSON.stringify(ANSWERS[path] ?? {}), { status: 200 });
  return holding ? new Promise<Response>((done) => held.push(() => done(answer()))) : Promise.resolve(answer());
});

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.replaceChildren();
  window.localStorage?.clear(); // the chosen fund, where this runtime keeps it
  window.location.hash = "";
  holding = false;
  held.length = 0;
});

const settle = (): Promise<void> => act(async () => { await new Promise((done) => setTimeout(done, 0)); });

async function open(element: ReactElement): Promise<HTMLDivElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(element));
  await settle();
  return host;
}

const find = <T extends Element>(host: Element, testid: string): T => {
  const found = host.querySelector<T>(`[data-testid="${testid}"]`);
  if (!found) throw new Error(`nothing on screen is marked ${testid}`);
  return found;
};
const press = (el: HTMLElement): void => act(() => el.click());

/** Types into a React-controlled field the way a person does: the value changes and an input event follows. */
function type(field: HTMLInputElement | HTMLTextAreaElement, words: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, words);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Comes back to the tab, and checks the typed words are still in the same field while the read is out and after it. */
async function comeBack(host: HTMLDivElement, field: HTMLInputElement | HTMLTextAreaElement, words: string): Promise<void> {
  holding = true;
  act(() => invalidateAll());
  expect(held.length).toBeGreaterThan(0);
  expect(field.isConnected).toBe(true);
  expect(field.value).toBe(words);
  expect(host.textContent).not.toMatch(/Loading|Reading the/);
  holding = false;
  held.splice(0).forEach((answer) => answer());
  await settle();
  expect(field.isConnected).toBe(true);
  expect(field.value).toBe(words);
}

describe("coming back to the tab keeps what a partner was typing", () => {
  it("the notes for Wynn on a brand reply", async () => {
    const host = await open(createElement(LearningClubPage));
    press(find<HTMLElement>(host, "tlc-tab-drafts"));
    const field = find<HTMLTextAreaElement>(host, "tlc-reply-note-r1");
    type(field, "Say the date is");
    await comeBack(host, field, "Say the date is");
  });

  it("a note on an idea", async () => {
    const host = await open(createElement(IdeasCard, { meName: "Parker" }));
    press(find<HTMLElement>(host, "tlc-idea-note-add-i1"));
    const field = find<HTMLInputElement>(host, "tlc-idea-note-input-i1");
    type(field, "Could pair with");
    await comeBack(host, field, "Could pair with");
  });

  it("a research link being added", async () => {
    const host = await open(createElement(ResearchLibraryPage));
    press(find<HTMLElement>(host, "research-link-open"));
    const field = find<HTMLInputElement>(host, "research-link-title");
    type(field, "Fragrance report");
    await comeBack(host, field, "Fragrance report");
  });

  it("the reason a deck version is turned down", async () => {
    const host = await open(createElement(DeckPanel));
    press(find<HTMLElement>(host, "deck-reject-v1"));
    const field = find<HTMLInputElement>(host, "deck-reject-reason-v1");
    type(field, "The fund size is");
    await comeBack(host, field, "The fund size is");
  });
});

/** Comes back to the tab, and checks one thing on screen is the same node while the reads are out. */
async function stays(host: HTMLDivElement, node: Element): Promise<void> {
  holding = true;
  act(() => invalidateAll());
  expect(held.length).toBeGreaterThan(0);
  expect(node.isConnected).toBe(true);
  expect(host.textContent).not.toMatch(/Loading|Reading the partners|Signing you in/);
  holding = false;
  held.splice(0).forEach((answer) => answer());
  await settle();
  expect(node.isConnected).toBe(true);
}

describe("coming back to the tab keeps the screen up", () => {
  it("the meeting room beside a Google Meet", async () => {
    window.location.hash = "#/meet-panel?code=abc-defg-hij";
    const host = await open(createElement(MeetPanel));
    await stays(host, find(host, "meet-panel-head"));
  });

  it("the partners who said yes", async () => {
    const host = await open(createElement(PartnersPanel));
    await stays(host, find(host, "partners-empty-ALL"));
  });

  it("the secondaries lists", async () => {
    const host = await open(createElement(SecondariesPage, { onNavigate: () => {} }));
    await stays(host, find(host, "secondaries-purchases-count"));
    const empties = [...host.querySelectorAll(".state-message, .state-empty")];
    expect(empties.length).toBeGreaterThan(0); // an empty list says so in words
    for (const line of empties) await stays(host, line);
  });
});

describe("the first read", () => {
  it("still shows its loading line", () => {
    holding = true;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(createElement(LearningClubPage)));
    expect(host.textContent).toContain("Loading The Learning Club");
  });
});
