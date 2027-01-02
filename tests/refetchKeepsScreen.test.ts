// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, Fragment, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/client/App";
import { FirmBudgetControl } from "../src/client/pages/AiOpsPage";
import { StaleLine } from "../src/client/components/StaleLine";
import { api, failureText, invalidateAll, mutationError, SIGNED_OUT_TEXT, useApi } from "../src/client/lib/api";
import { FundStrategyPage } from "../src/client/pages/FundStrategyPage";
import { MeetingsPage } from "../src/client/pages/MeetingsPage";
import { RoomSponsorsPage } from "../src/client/pages/RoomSponsorsPage";
import { DeckPanel } from "../src/client/pages/DeckPanel";
import { IdeasCard, LearningClubPage, ResearchLibraryPage } from "../src/client/pages/LearningClubPanel";
import { MeetPanel } from "../src/client/pages/MeetPanel";
import { PartnersPanel } from "../src/client/pages/PartnersPanel";
import { RoomPanel } from "../src/client/pages/RoomPanel";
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
  "/api/me": { id: "u1", email: "hello@example.com", display_name: "Parker", fullName: "Parker", role: "MANAGING_PARTNER", roles: ["MANAGING_PARTNER"] },
  "/api/meet/status": { configured: false, recording_policy: { firm_scope: "WESTPEEK", active: 0 }, calendars: [], inbox: {}, approval: { approved_card_id: null, pending_card_id: null } },
  "/api/allocation/reserve-allocations": { reserve_allocations: [{ amount: 1000 }] },
  "/api/meet/live/resolve?code=abc-defg-hij": { meeting_id: "m1", title: "Weekly call", call_ended_at: null, source: "calendar" },
  "/api/tlc/v2/overview": { global_sending_on: false, events: [], sponsors: [], drafts: [], replies: [REPLY], is_partner: true },
  "/api/tlc": { events: [], ideas: [IDEA], research: [], research_links: [] },
  "/api/funds/f1/basis": { first_close_on: null, fund_size: null, fund_size_source: "" },
  "/api/funds/f1/policies/mandate": { current: { version_no: 2, mandate_json: JSON.stringify({ target_positions: 20 }) } },
  // The plan's lower bands have figures of their own, so that one dropping them on a missed refetch shows on the page.
  "/api/funds/f1/policies/sleeve": { current: { version_no: 3, sleeve_json: JSON.stringify({ estimated_investable_usd: 800000, sleeves: [{ key: "EARLY_STAGE_PRIMARY", target_pct: 50 }] }) } },
  "/api/funds/f1/policies/reserve": { current: { version_no: 4, reserve_json: JSON.stringify({ reserve_pct: 25, rationale: "Held for the companies owned." }) } },
  "/api/follow-on": { reviews: [], pending_count: 2 },
  "/api/allocation/scenarios": { scenarios: [{ id: "s1", name: "Base case", status: "DRAFT", model_version: "m1" }] },
  "/api/allocation/scenarios/s1": {
    model_version: "m1", outcome_label: "A plan, not a forecast.", assumptions: [{ id: "a1", assumption_key: "exit_years", assumption_value: "7", basis: "stated" }],
    options: [{ id: "o1", option_type: "FOLLOW_ON", label: "Back Example Co again", capital: 50000, decision: "PROPOSED", proposed_by_type: "HUMAN" }],
  },
  "/api/portfolio/allocation?fund_id=f1": {
    fund: { id: "f1", name: "Fund I", first_close_on: null }, companies: 3, provisional: false, note: null,
    plan: { fundSize: 1000000, initial: 500000 }, deployment: { deployed: 100000, timeline: [], secondaries_deployed: 0 },
  },
  "/api/meetings": { meetings: [{ id: "m1", title: "Weekly call", meeting_type: "INTERNAL", status: "SCHEDULED", starts_at: "2099-01-01T10:00:00Z", created_at: "2027-01-01T10:00:00Z" }] },
  "/api/companies": { companies: [{ id: "co1", canonical_name: "Example Co" }] },
  "/api/sponsors": { sponsors: [], committedUsd: 12000 },
  "/api/rooms/packets": { packets: [] },
  "/api/events": { events: [] },
};

/** The open meeting record's own read. Unset, it never answers (the room waits for it). */
let record: Record<string, unknown> | null = null;

/** The meeting room's own reads, answered only in the tests that set them. */
let rooms: Record<string, unknown> = {};
const ROOM_READS = {
  "/api/meetings/m1/room": {
    meeting: { id: "m1", title: "Weekly call", meeting_type: "INTERNAL", status: "SCHEDULED", ai_access_state: "ACTIVE", confidential: false },
    host: { name: "Walter", role: "Host" },
    capture: { transcription_available: true, recording_policy_active: true, consent: {}, can_capture: false, blockers: [], turns: 0 },
    summary: null, artifacts: [], builds: {}, seated: [], tasks: [], roll_every_ms: 300000,
  },
  "/api/meetings/m1/hearing": {
    facts: {
      source: "manual", meet_link: null, firm_default_on: false, ingest_every_minutes: null, call_ended_at: null,
      meet_live: { state: null, detail: null, turns: 0 }, meet: null, transcription_available: true, recording_policy_active: true,
      consent: { transcription: "NOT_ASKED", recording: "NOT_ASKED" }, turns_captured: 0, notes_typed: 0,
    },
  },
  "/api/meetings/m1/after": { open_questions: [{ id: "q1", question: "TEST what is the fee", state: "OPEN" }] },
  "/api/meetings/m1/live-help": { seated: [{ ai_employee_id: "e1", name: "Walter", role: "Associate", status: "ACTIVE" }], ai_access_state: "ACTIVE", ai_access_note: null },
};

/** When set, every read fails this way: "offline" is a request that never gets an answer. */
let failing: number | "offline" | "signedout" | null = null;

/** One path that fails while every other read answers. */
let only: string | null = null;

/** While `holding`, a read stays unanswered, as it is in the moment after the tab comes back. */
let holding = false;
const held: Array<() => void> = [];
/** What the screen sent, and what the server answers to a save. */
const posted: Array<Record<string, string>> = [];
let saveAnswer: { status: number; body: unknown } = { status: 200, body: {} };
vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
  if (init?.method === "POST" && (path.endsWith("/lock") || path === "/api/ai/firm-budget")) {
    posted.push(JSON.parse(String(init.body)) as Record<string, string>);
    return Promise.resolve(new Response(JSON.stringify(saveAnswer.body), { status: saveAnswer.status }));
  }
  // A room read nobody set is never answered: the panel draws its waiting state.
  if (path.startsWith("/api/meetings/") && !(path in rooms) && !(path === "/api/meetings/m1" && record !== null)) return new Promise<Response>(() => {});
  if (only === path) return Promise.reject(new TypeError("Failed to fetch"));
  if (failing === "offline") return Promise.reject(new TypeError("Failed to fetch"));
  // Cloudflare Access redirects a call whose sign-in has run out. A browser hands that back as "opaqueredirect" only
  // to a call that asked not to follow it; one that follows lands on another origin and fails like a dead connection.
  if (failing === "signedout") {
    return init?.redirect === "manual" ? Promise.resolve({ type: "opaqueredirect", status: 0 } as Response) : Promise.reject(new TypeError("Failed to fetch"));
  }
  if (failing !== null) return Promise.resolve(new Response(JSON.stringify({ error: "x" }), { status: failing }));
  const body = path === "/api/meetings/m1" ? record : (rooms[path] ?? ANSWERS[path]);
  const answer = (): Response => new Response(JSON.stringify(body ?? {}), { status: 200 });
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
  rooms = {};
  failing = null;
  only = null;
  record = null;
  posted.length = 0;
  saveAnswer = { status: 200, body: {} };
  vi.useRealTimers();
});

const settle = (): Promise<void> => act(async () => { await new Promise((done) => setTimeout(done, 0)); });

async function open(element: ReactElement): Promise<HTMLDivElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  // A page is drawn here with the line its shell would give it; the app and the Meet panel draw their own.
  const ownShell = element.type === App || element.type === MeetPanel;
  act(() => root.render(ownShell ? element : createElement(Fragment, null, createElement(StaleLine), element)));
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

// FIRST IN THE FILE: the focus wiring attaches once per module, so an app shell drawn earlier would hide a window
// opened directly that never wires it itself.
describe("a window opened straight onto a room", () => {
  it("reads again when she comes back to it, and keeps what she typed", async () => {
    rooms = ROOM_READS;
    window.location.hash = "#/room/m1";
    const host = await open(createElement(App));
    await settle();
    const field = find<HTMLInputElement>(host, "room-ask-input");
    type(field, "What did they say about");
    holding = true;
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(held.length).toBeGreaterThan(0);
    holding = false;
    held.splice(0).forEach((answer) => answer());
    await settle();
    expect(field.isConnected).toBe(true);
    expect(field.value).toBe("What did they say about");
  });
});

describe("a sign-in that has run out", () => {
  function Probe(): ReactElement {
    const read = useApi<{ funds?: unknown }>("/api/funds", [], { keepOnFailure: true });
    return createElement("p", null, read.data ? "a card" : "nothing");
  }

  it("says to sign in again, in a region a screen reader already has, and stops once a read is answered", async () => {
    at(READ_AT);
    const host = await open(createElement(Probe));
    const region = host.querySelector('p[role="status"]')!;
    expect(region.textContent).toBe("");
    failing = "offline";
    act(() => invalidateAll());
    await giveUp();
    expect(region.isConnected).toBe(true);
    expect(region.textContent).toBe(`Could not refresh. Showing what was read at ${clock}.`);
    failing = "signedout";
    act(() => invalidateAll());
    await giveUp();
    expect(region.textContent).toBe(`You are signed out, so this is what was read at ${clock}. Copy anything you have typed, then reload the page to sign in again.`);
    expect(host.textContent).toContain("a card");
    expect(mutationError(await api("/api/funds", { method: "POST", body: {} }))).toBe(SIGNED_OUT_TEXT);
    failing = null;
    act(() => invalidateAll());
    await settle();
    expect(region.textContent).toBe("");
    expect(failureText(0)).toBe("Could not reach the server. Check your connection and try again.");
  });
});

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

const READ_AT = new Date(2027, 0, 1, 15, 14);
const clock = READ_AT.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** The clock is set so the screen's first read happens at 3:14 and the failed one 26 minutes later. */
const at = (when: Date): void => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(when);
};
/** Long enough for a dropped connection's two quick retries (300 ms, then 600 ms) to give up. */
const giveUp = (): Promise<void> => act(async () => { await new Promise((done) => setTimeout(done, 1100)); });

const staleLines = (host: Element): string[] => [...host.querySelectorAll('[data-testid="stale-line"]')].map((l) => l.textContent ?? "");

/** Loses the connection, comes back to the tab, and checks the same things are up, with the one line and its time. */
/** Every run of text on the screen, in order, apart from the quiet line itself. */
function words(host: Element): string[] {
  const out: string[] = [];
  const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode;
    if (!node.parentElement?.closest('[data-testid="stale-line"]') && node.textContent) out.push(node.textContent);
  }
  return out;
}

async function refreshFails(host: HTMLDivElement, nodes: Element[]): Promise<void> {
  vi.setSystemTime(new Date(READ_AT.getTime() + 26 * 60_000));
  expect(staleLines(host)).toEqual([]);
  const before = words(host);
  failing = "offline";
  act(() => invalidateAll());
  await giveUp();
  for (const node of nodes) expect(node.isConnected).toBe(true);
  expect(staleLines(host)).toEqual([`Could not refresh. Showing what was read at ${clock}.`]);
  // Every word on the screen is the word that was there; the one new thing is the quiet line.
  expect(words(host)).toEqual(before);
  expect(host.textContent).not.toMatch(/could not be read|Could not load|Loading|Reading the (?!room)/);
  failing = null;
  act(() => invalidateAll());
  await settle();
  for (const node of nodes) expect(node.isConnected).toBe(true);
  expect(staleLines(host)).toEqual([]);
}

describe("a refetch that fails keeps the screen and says so", () => {
  it("the Learning Club, with notes half typed", async () => {
    at(READ_AT);
    const host = await open(createElement(LearningClubPage));
    press(find(host, "tlc-tab-drafts"));
    const field = find<HTMLTextAreaElement>(host, "tlc-reply-note-r1");
    type(field, "Lead with the");
    await refreshFails(host, [field]);
    expect(field.value).toBe("Lead with the");
  });

  it("a note on an idea", async () => {
    at(READ_AT);
    const host = await open(createElement(IdeasCard, { meName: "Parker" }));
    press(find(host, "tlc-idea-note-add-i1"));
    const field = find<HTMLInputElement>(host, "tlc-idea-note-input-i1");
    type(field, "Ask the tea");
    await refreshFails(host, [field]);
    expect(field.value).toBe("Ask the tea");
  });

  it("a research link being added", async () => {
    at(READ_AT);
    const host = await open(createElement(ResearchLibraryPage));
    press(find(host, "research-link-open"));
    const field = find<HTMLInputElement>(host, "research-link-title");
    type(field, "The brand page");
    await refreshFails(host, [field]);
    expect(field.value).toBe("The brand page");
  });

  it("the reason a deck version is turned down", async () => {
    at(READ_AT);
    const host = await open(createElement(DeckPanel));
    press(find(host, "deck-reject-v1"));
    const field = find<HTMLInputElement>(host, "deck-reject-reason-v1");
    type(field, "The fund size is");
    await refreshFails(host, [field]);
    expect(field.value).toBe("The fund size is");
  });

  it("the meeting room beside a Google Meet", async () => {
    at(READ_AT);
    window.location.hash = "#/meet-panel?code=abc-defg-hij";
    rooms = ROOM_READS;
    const host = await open(createElement(MeetPanel));
    await settle();
    await refreshFails(host, [find(host, "meet-panel-head"), find(host, "room-m1")]);
    expect(find(host, "room-m1").textContent).toContain("Weekly call");
  });

  it("the partners who said yes", async () => {
    at(READ_AT);
    const host = await open(createElement(PartnersPanel));
    await refreshFails(host, [find(host, "partners-empty-ALL")]);
  });

  it("the secondaries lists", async () => {
    at(READ_AT);
    const host = await open(createElement(SecondariesPage, { onNavigate: () => {} }));
    const answer = find(host, "secondaries-answer").textContent;
    await refreshFails(host, [find(host, "secondaries-purchases-count")]);
    expect(find(host, "secondaries-answer").textContent).toBe(answer);
  });

  it("the scenario open on the plan", async () => {
    at(READ_AT);
    const host = await open(createElement(FundStrategyPage, { onNavigate: () => {} }));
    press(find(host, "scenario-open-s1"));
    await settle();
    await refreshFails(host, [find(host, "scenario-detail"), find(host, "option-o1")]);
  });

  it("never says a scenario has no options when it could not be read", async () => {
    const host = await open(createElement(FundStrategyPage, { onNavigate: () => {} }));
    failing = 503;
    press(find(host, "scenario-open-s1"));
    await settle();
    expect(find(host, "scenario-unread").textContent).toContain("could not be read");
    expect(host.querySelector('[data-testid="no-options"]')).toBeNull();
  });

  it("a server fault keeps it too; a refusal does not", async () => {
    const host = await open(createElement(DeckPanel));
    failing = 503;
    act(() => invalidateAll());
    await settle();
    expect(find(host, "deck-reject-v1").isConnected).toBe(true);
    expect(staleLines(host)).toHaveLength(1);
    failing = 403; // access taken away: what was on screen goes
    act(() => invalidateAll());
    await settle();
    expect(host.querySelector('[data-testid="deck-reject-v1"]')).toBeNull();
    expect(find(host, "deck-unavailable").textContent).toContain("Managing Partners");
    expect(staleLines(host)).toEqual([]);
  });

  it("never carries one address's answer over to another", async () => {
    function Probe({ path }: { path: string }): ReactElement {
      const read = useApi<{ funds?: unknown }>(path, [], { keepOnFailure: true });
      return createElement("p", null, read.waiting ? "waiting" : read.data ? "has data" : "nothing");
    }
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(createElement(Probe, { path: "/api/funds" })));
    await settle();
    expect(host.textContent).toBe("has data");
    failing = 503;
    act(() => root.render(createElement(Probe, { path: "/api/other" })));
    await settle();
    expect(host.textContent).toBe("nothing");
  });

  it("the line goes with the read it was about", async () => {
    function Probe(): ReactElement {
      useApi<{ funds?: unknown }>("/api/funds", [], { keepOnFailure: true });
      return createElement("p", null, "a card");
    }
    const shell = document.createElement("div");
    document.body.appendChild(shell);
    const root = createRoot(shell);
    roots.push(root);
    const draw = (card: boolean): void => act(() => root.render(createElement(Fragment, null, createElement(StaleLine), card ? createElement(Probe) : null)));
    draw(true);
    await settle();
    failing = 503;
    act(() => invalidateAll());
    await settle();
    expect(staleLines(shell)).toHaveLength(1);
    draw(false); // she has moved to another screen: nothing on it is behind
    expect(staleLines(shell)).toEqual([]);
  });

  it("says which day, when the tab has been open since another one", async () => {
    at(READ_AT);
    function Probe(): ReactElement {
      useApi<{ funds?: unknown }>("/api/funds", [], { keepOnFailure: true });
      return createElement("p", null, "a card");
    }
    const shell = document.createElement("div");
    document.body.appendChild(shell);
    const root = createRoot(shell);
    roots.push(root);
    act(() => root.render(createElement(Fragment, null, createElement(StaleLine), createElement(Probe))));
    await settle();
    vi.setSystemTime(new Date(2027, 0, 2, 9, 0));
    failing = 503;
    act(() => invalidateAll());
    await settle();
    const day = READ_AT.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
    expect(staleLines(shell)).toEqual([`Could not refresh. Showing what was read at ${clock} on ${day}.`]);
  });
});

describe("the app around the screen", () => {
  it("stays on the page a partner is typing in, not the sign-in card", async () => {
    at(READ_AT);
    window.location.hash = "#/research-library";
    const host = await open(createElement(App));
    press(find(host, "research-link-open"));
    const field = find<HTMLInputElement>(host, "research-link-title");
    type(field, "A study of");
    await refreshFails(host, [field]);
    expect(field.value).toBe("A study of");
  });

  it("keeps who is on the page, never that it could not be read", async () => {
    at(READ_AT);
    rooms = { "/api/workforce/lounge": { employees: ["Wyatt", "Walter", "Preston"].map((name) => ({ id: name, name, status: "ACTIVE" })) } };
    window.location.hash = "#/fund-strategy";
    const host = await open(createElement(App));
    await settle();
    expect(host.querySelector('[data-testid^="page-host-"]')).not.toBeNull();
    expect(host.querySelector('[data-testid^="page-host-unknown"]')).toBeNull();
    await refreshFails(host, []);
  });

  it("keeps the count of notices waiting, never a made-up zero", async () => {
    at(READ_AT);
    rooms = { "/api/notifications?unread=1": { unread_count: 3, critical_unread: 0 } };
    window.location.hash = "#/research-library";
    const host = await open(createElement(App));
    await settle();
    expect(host.textContent).toContain("3 notices");
    await refreshFails(host, []);
  });

  it("the room keeps what it read and says so once", async () => {
    at(READ_AT);
    rooms = ROOM_READS;
    window.location.hash = "#/room/m1";
    const host = await open(createElement(App));
    await settle();
    const title = find(host, "room-m1").querySelector("h3")!;
    const before = host.textContent;
    await refreshFails(host, [title]);
    failing = "offline";
    act(() => invalidateAll());
    await giveUp();
    expect(host.textContent!.replace(staleLines(host)[0]!, "")).toBe(before);
  });

  it("stays in the room, not the sign-in card", async () => {
    window.location.hash = "#/room/m1";
    const host = await open(createElement(App));
    const room = find(host, "room-standalone").firstElementChild!;
    expect(room).not.toBeNull();
    failing = "offline";
    act(() => invalidateAll());
    await giveUp();
    expect(room.isConnected).toBe(true);
    expect(host.querySelector('[data-testid="dev-login-email"]')).toBeNull();
  });
});

describe("an open meeting record when the refetch fails", () => {
  it("stays open with the typed note and the permission it read, and says so once", async () => {
    at(READ_AT);
    record = { ...(ANSWERS["/api/meetings"] as { meetings: object[] }).meetings[0], recording_enabled: 1, consent_current: { TRANSCRIPTION: { state: "GRANTED" } } };
    rooms = ROOM_READS;
    const host = await open(createElement(MeetingsPage, { me: ANSWERS["/api/me"] as never, onNavigate: () => {} }));
    press(find(host, "upcoming-open-m1"));
    await settle();
    press(find(host, "face-during"));
    await settle();
    const note = find(host, "note-body") as HTMLInputElement;
    type(note, "TEST half typed");
    expect(host.textContent).toContain("TEST what is the fee");
    const before = host.textContent;
    await refreshFails(host, [note]);
    expect(note.value).toBe("TEST half typed");
    failing = "offline";
    act(() => invalidateAll());
    await giveUp();
    expect(find(host, "meeting-consent").textContent).toBe("GRANTED");
    expect(find(host, "meeting-recording").textContent).toBe("ACTIVE");
    expect(host.textContent!.replace(staleLines(host)[0]!, "")).toBe(before);
  });

  it("says it could not refresh when only one of its reads fails: the record, the list, or a card inside it", async () => {
    at(READ_AT);
    record = { ...(ANSWERS["/api/meetings"] as { meetings: object[] }).meetings[0], recording_enabled: 1, consent_current: { TRANSCRIPTION: { state: "GRANTED" } } };
    rooms = ROOM_READS;
    const host = await open(createElement(MeetingsPage, { me: ANSWERS["/api/me"] as never, onNavigate: () => {} }));
    press(find(host, "upcoming-open-m1"));
    await settle();
    press(find(host, "face-during"));
    await settle();
    for (const path of ["/api/meetings/m1", "/api/meetings", "/api/meetings/m1/after"]) {
      only = path;
      act(() => invalidateAll());
      await giveUp();
      expect(staleLines(host), path).toHaveLength(1);
      expect(find(host, "meeting-consent").textContent).toBe("GRANTED");
      expect(host.textContent, path).toContain("TEST what is the fee");
      only = null;
      act(() => invalidateAll());
      await settle();
      expect(staleLines(host), path).toEqual([]);
    }
  });

  const OPEN_RECORD = (): Record<string, unknown> => ({ ...(ANSWERS["/api/meetings"] as { meetings: object[] }).meetings[0], recording_enabled: 1, consent_current: {} });
  const openRecord = async (): Promise<HTMLDivElement> => {
    const host = await open(createElement(MeetingsPage, { me: ANSWERS["/api/me"] as never, onNavigate: () => {} }));
    press(find(host, "upcoming-open-m1"));
    await settle();
    return host;
  };

  it("keeps the brief, its scorecard, the record after, the close-out and the taken-off list it read", async () => {
    at(READ_AT);
    record = OPEN_RECORD();
    const brief = {
      prepared_by: "Walter", why: "TEST why", why_unavailable: null, find_out: [], last_time: { firm: [], counterparty: [] },
      record: { about: "NOBODY", name: null, summary: null, stage: null, touches: [] },
      diligence: { answered: 0, unanswered: 1, packet_id: "p1" }, coverage: [], unreadable: [], body: "",
    };
    rooms = {
      "/api/meetings/m1/brief": { brief: { id: "b1", created_at: "2027-01-01T10:00:00Z", body_md: "", brief }, ready: true, note: null },
      "/api/ic/packets/p1/diligence": { framework: { core: [{ id: "s1", title: "TEST team", mandatory: true }], sector: null }, answers: [] },
      "/api/meetings/m1/after": { decisions: [], commitments: [], open_questions: [], stage_proposals: [], artifacts: [], latest_draft: null, counts: {} },
      "/api/meetings/m1/hearing": { sources: [] },
      "/api/meetings/m1/closeout": { closeout: null, commitments: [] },
      "/api/meetings?archived=1": { meetings: [] },
      "/api/meetings/m1/live-help": ROOM_READS["/api/meetings/m1/live-help"],
      "/api/workforce/lounge": { employees: [{ id: "e1", name: "Walter", status: "ACTIVE" }] },
    };
    const host = await openRecord();
    press(find(host, "face-before"));
    await settle();
    await settle();
    await refreshFails(host, [find(host, "brief-scorecard"), find(host, "release-Walter")]);
    // The face opened next is read at 3:14 too, so the time on the line is its own.
    vi.setSystemTime(READ_AT);
    press(find(host, "face-after"));
    await settle();
    await refreshFails(host, [find(host, "no-decisions"), find(host, "after-sources-empty"), find(host, "closeout-none")]);
    vi.setSystemTime(READ_AT);
    press(find(host, "record-back"));
    press(find(host, "meetings-archived-toggle"));
    await settle();
    await refreshFails(host, [find(host, "no-archived-meetings")]);
  });

  it("never says there is no brief, no close-out or nothing taken off when that read fails", async () => {
    record = OPEN_RECORD();
    rooms = { "/api/meetings/m1/brief": {}, "/api/meetings/m1/after": {}, "/api/meetings/m1/closeout": {} };
    only = "/api/meetings/m1/brief";
    const host = await openRecord();
    await giveUp();
    expect(find(host, "brief-why").textContent).toBe("The brief could not be read just now.");
    expect(host.textContent).not.toMatch(/No brief|Reading the brief/);
    only = null;
    failing = 503;
    press(find(host, "face-after"));
    await settle();
    expect(find(host, "after-answer").textContent).toBe("The record could not be read just now.");
    expect(find(host, "closeout-unread").textContent).toBe("The close-out could not be read just now.");
    expect(host.textContent).not.toMatch(/No close-out yet|Reading the record/);
    failing = null;
    only = "/api/meetings?archived=1";
    press(find(host, "record-back"));
    press(find(host, "meetings-archived-toggle"));
    await giveUp();
    expect(find(host, "no-archived-meetings").textContent).toBe("What was taken off could not be read just now.");
  });

  it("says the question list could not be read, never that no question is open", async () => {
    record = { ...(ANSWERS["/api/meetings"] as { meetings: object[] }).meetings[0], recording_enabled: 1, consent_current: {} };
    rooms = ROOM_READS;
    only = "/api/meetings/m1/after";
    const host = await open(createElement(MeetingsPage, { me: ANSWERS["/api/me"] as never, onNavigate: () => {} }));
    press(find(host, "upcoming-open-m1"));
    await settle();
    press(find(host, "face-during"));
    await giveUp();
    expect(host.textContent).toContain("The record could not be read just now.");
    expect(host.textContent).not.toMatch(/No open question|nothing open/);
  });
});

describe("the header lines of the plan, the calendar and the sponsors", () => {
  const PAGES = [
    { name: "fund strategy", page: () => createElement(FundStrategyPage, { onNavigate: () => {} }), header: "fund-strategy-masthead" },
    { name: "meetings", page: () => createElement(MeetingsPage, { me: ANSWERS["/api/me"] as never, onNavigate: () => {} }), header: "meetings-masthead" },
    { name: "room sponsors", page: () => createElement(RoomSponsorsPage), header: "sponsors-committed" },
  ];
  const headerOf = (host: Element, testid: string): string => find(host, testid).textContent ?? "";

  for (const { name, page, header } of PAGES) {
    it(`${name} keeps its last values while a refetch is out, and after one fails`, async () => {
      at(READ_AT);
      const host = await open(page());
      await settle();
      const before = headerOf(host, header);
      const all = host.textContent;
      expect(before).not.toMatch(/Reading|could not be read/);
      holding = true;
      act(() => invalidateAll());
      expect(held.length).toBeGreaterThan(0);
      expect(headerOf(host, header)).toBe(before);
      expect(host.textContent).not.toMatch(/Reading the (plan|calendar|sponsors|record)/);
      holding = false;
      held.splice(0).forEach((answer) => answer());
      await settle();
      failing = "offline";
      act(() => invalidateAll());
      await giveUp();
      expect(headerOf(host, header).replace(staleLines(host)[0] ?? "", "")).toBe(before);
      // One line for the whole screen, and everything under the header is still what it was.
      expect(staleLines(host)).toEqual([`Could not refresh. Showing what was read at ${clock}.`]);
      expect(host.textContent!.replace(staleLines(host)[0]!, "")).toBe(all);
    });
  }

  it("say they could not be read when the first read fails, and claim nothing about the record", async () => {
    failing = 503;
    rooms = ROOM_READS;
    const room = await open(createElement(RoomPanel, { meetingId: "m1", standalone: true }));
    expect(room.textContent).toContain("The room could not be read just now.");
    expect(room.textContent).not.toMatch(/Nothing asked yet|Reading the room/);
    const plan = await open(createElement(FundStrategyPage, { onNavigate: () => {} }));
    expect(find(plan, "fund-strategy-answer").textContent).toBe("The plan could not be read just now.");
    const calendar = await open(createElement(MeetingsPage, { me: ANSWERS["/api/me"] as never, onNavigate: () => {} }));
    expect(calendar.querySelector(".masthead")!.textContent).toContain("The calendar could not be read just now.");
    expect(find(calendar, "band-meet").textContent).toContain("The Meet connection could not be read just now.");
    const sponsors = await open(createElement(RoomSponsorsPage));
    expect(find(sponsors, "sponsors-unread").textContent).toContain("could not be read");
    expect(sponsors.textContent).not.toMatch(/committed so far|Nobody is being approached/);
  });
});

describe("Lock Event when the other partner changed the record while the card was open", () => {
  const EVENT = {
    id: "e1", month: "2027-02", event_date: "2027-02-11", topic: "Matcha", status: "PLANNING", stage: "IDEA", pilot: 0,
    confirmed_date: "2027-02-11T18:00:00-05:00", venue_name: "OLD ROOM", venue_address: "1 Old St", rsvp_url: "https://example.com/a",
    locked_at: null, updated_at: "v1", active_named_sponsors: 0, max_active_prospects: 10,
    readiness: { venue: false, date: false, rsvp: false, sponsor: false },
  };
  const saved = (change: Partial<Record<keyof typeof EVENT, unknown>>): void => {
    rooms = { "/api/tlc/v2/overview": { global_sending_on: false, sponsors: [], drafts: [], replies: [], is_partner: true, events: [{ ...EVENT, ...change }] } };
  };
  const reread = async (): Promise<void> => {
    act(() => invalidateAll());
    await settle();
  };
  const boxes = (host: HTMLDivElement) => ({
    name: find<HTMLInputElement>(host, "tlc-venue-name-e1"),
    address: find<HTMLInputElement>(host, "tlc-venue-address-e1"),
    lock: find<HTMLElement>(host, "tlc-lock-btn-e1"),
  });

  it("an untouched box takes the new value; a typed one keeps the words and says what changed", async () => {
    saved({});
    const host = await open(createElement(LearningClubPage));
    const { name, address, lock } = boxes(host);
    type(address, "2 My St ");
    saved({ venue_name: "NEW ROOM", venue_address: "3 Their Ave", updated_at: "v2" });
    await reread();
    expect(name.value).toBe("NEW ROOM");
    expect(address.value).toBe("2 My St ");
    expect(address.parentElement!.textContent).toContain('The other partner changed this to "3 Their Ave". Your words are still in the box.');
    expect(name.parentElement!.textContent).not.toContain("The other partner");
    press(lock);
    await settle();
    expect(posted).toEqual([expect.objectContaining({ venue_name: "NEW ROOM", venue_address: "2 My St", seen_updated_at: "v2" })]);
    // Saved: the box is the record's again, so a later change reaches it with nothing said.
    saved({ venue_name: "NEW ROOM", venue_address: "2 My St", updated_at: "v3" });
    await reread();
    saved({ venue_name: "NEW ROOM", venue_address: "4 Later Rd", updated_at: "v4" });
    await reread();
    expect(address.value).toBe("4 Later Rd");
    expect(address.parentElement!.textContent).not.toContain("The other partner");
  });

  it("a save the server refuses as old says so and shows what is saved now", async () => {
    saved({});
    const host = await open(createElement(LearningClubPage));
    const { name, lock } = boxes(host);
    saved({ venue_name: "NEW ROOM", updated_at: "v2" });
    saveAnswer = { status: 409, body: { error: "EVENT_CHANGED", detail: "Nothing was saved: this event changed." } };
    press(lock);
    await settle();
    await settle();
    expect(posted).toEqual([expect.objectContaining({ venue_name: "OLD ROOM", seen_updated_at: "v1" })]);
    expect(host.textContent).toContain("Nothing was saved: this event changed.");
    expect(name.value).toBe("NEW ROOM");
  });
});

// The spend limit is money: a box filled before the other partner's change must not save over it unsaid.
describe("the spend limit box when the other partner changed the limit while it was on screen", () => {
  type State = Parameters<typeof FirmBudgetControl>[0]["state"];
  const limit = (cap: number | null, version: number | null): State => ({
    budget_window: "MONTHLY", cap_usd: cap, spent_usd: 1, remaining_usd: cap === null ? null : cap - 1, used_pct: null,
    version_no: version, reason: null, set_by: null, set_at: null,
  });
  const said: string[] = [];
  let read: (state: State) => void = () => {};
  function Box({ first }: { first: State }): ReactElement {
    const [state, set] = useState(first);
    read = (next) => act(() => set(next));
    return createElement(FirmBudgetControl, { state, canEdit: true, fullName: "Parker", onSaved: (m: string) => said.push(m) });
  }
  const mount = async (first: State) => {
    said.length = 0;
    const host = await open(createElement(Box, { first }));
    return { host, box: find<HTMLInputElement>(host, "firm-budget-input-MONTHLY"), save: find<HTMLElement>(host, "firm-budget-save-MONTHLY") };
  };

  it("an untouched box takes the new limit; a typed one keeps the figure and says what changed", async () => {
    const { host, box, save } = await mount(limit(40, 3));
    read(limit(60, 4));
    expect(box.value).toBe("60.00");
    type(box, "45");
    read(limit(90, 5));
    expect(box.value).toBe("45");
    expect(host.textContent).toContain('The other partner changed this to "90.00". Your words are still in the box.');
    saveAnswer = { status: 201, body: {} };
    press(save);
    await settle();
    expect(posted).toEqual([expect.objectContaining({ cap_cents: 4500, seen_version_no: 5 })]);
    // Saved: the box is the record's again, with nothing said about the partner's own save.
    read(limit(45, 6));
    expect(box.value).toBe("45.00");
    expect(host.textContent).not.toContain("The other partner");
  });

  it("no limit is sent as 0, a refusal is said in the server's words, and an empty box saves nothing", async () => {
    const { box, save } = await mount(limit(null, null));
    press(save);
    await settle();
    expect(posted).toEqual([]);
    expect(said).toEqual(["“” is not an amount of money. Type a number of dollars, such as 40."]);
    type(box, "45");
    saveAnswer = { status: 409, body: { error: "limit_changed", detail: "this limit changed since your screen read it. It is now $90.00." } };
    press(save);
    await settle();
    expect(posted).toEqual([expect.objectContaining({ seen_version_no: 0 })]);
    expect(said.at(-1)).toBe("Not saved: this limit changed since your screen read it. It is now $90.00.");
    expect(box.value).toBe("45");
  });
});
