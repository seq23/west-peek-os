import { useState } from "react";
import { api, useApi } from "../lib/api";
import { useRecordBox } from "../lib/recordBox";
import { HowThisWorksFold, RoomsLinks, dayWords, monthWords } from "./RoomsLinks";
import { joinReasons } from "@shared/tlc/approvalEmail";
import type { RoomChoice } from "@shared/tlc/roomChoices";
import { IDEA_FILTERS, backupMonthFor, dedupeIdeas, isSetAside, matchesFilter, matchesSearch, orderIdeas, previewIdeas, type IdeaEntry, type IdeaFilter } from "@shared/tlc/ideasView";

/**
 * THE LEARNING CLUB, ITS IDEAS AND ITS RESEARCH.
 *
 * Exports:
 *   - `IdeasCard`           — the ideas list on Events & Rooms.
 *   - `LearningClubPage`    — `#/learning-club`: 1-glance top strip (Global Sending switch + Active Event
 *                             Readiness Pills) and 3 clean tabs: Events, Sponsors (Wynn), Drafts Queue.
 *   - `LearningClubPanel`   — alias for `LearningClubPage`.
 *   - `ResearchLibraryPage` — `#/research-library`: the research pages, the trend story, the checks.
 *   - `RoomsMap`            — how events work here, inside "How this works" on Events & Rooms.
 */

interface TlcEvent {
  id: string;
  month: string;
  topic: string | null;
  status: string;
  event_date?: string | null;
  one_pager_url: string | null;
  seats?: { min: number; max: number };
  backup_json?: string | null;
  switch_deadline?: string | null;
  pilot?: number | null;
  deals?: Array<{ stage: string; tier?: string | null; cash_offer_usd: number | null }>;
}
interface TlcIdeaNote { id: string; body: string; author: string; created_at: string }
interface TlcIdea {
  id: string;
  topic: string;
  note: string | null;
  origin: string;
  origin_label: string;
  suggested_by: string;
  suggested_at: string;
  preferred_month: string | null;
  status: "LATER" | "PICKED" | "ALTERNATIVE" | "DROPPED" | "MERGED";
  merged_into?: string | null;
  earliest_month?: string | null;
  status_month: string | null;
  dropped_at: string | null;
  notes?: TlcIdeaNote[];
}
interface TlcResearch {
  id: string;
  kind: string;
  kind_label: string;
  title: string;
  body: string | null;
  topic: string | null;
  source_title: string | null;
  source_url: string | null;
  published_on: string | null;
  found_at: string;
  found_by: string;
}
interface TlcResearchLink { id: string; title: string; url: string; added_by: string; added_at: string }
interface TlcOverview {
  events: TlcEvent[];
  ideas: TlcIdea[];
  research: TlcResearch[];
  research_links?: TlcResearchLink[];
}

// ── Clean v2 TLC API types ────────────────────────────────────────────────────────────────────────

export type TlcV2Stage = "IDEA" | "SPONSOR_SEARCH" | "LOCKED" | "INVITING" | "DONE" | "CANCELLED";

interface TlcV2Readiness {
  topic: boolean;
  venue: boolean;
  date: boolean;
  rsvp: boolean;
  sponsor: boolean;
}

interface TlcV2Event {
  id: string;
  month: string;
  event_date: string;
  topic: string | null;
  status: string;
  stage: TlcV2Stage;
  pilot: number | null;
  confirmed_date: string | null;
  venue_name: string | null;
  venue_address: string | null;
  rsvp_url: string | null;
  locked_at: string | null;
  /** The record's version: Lock sends it back, and an older one is refused. */
  updated_at: string;
  active_named_sponsors: number;
  max_active_prospects: number;
  readiness: TlcV2Readiness;
  /** Parker's rooms for this club; picking one fills the venue name and address (16 Dec 2026). */
  room_choices?: RoomChoice[];
}

interface TlcV2Sponsor {
  id: string;
  event_id: string;
  brand: string;
  category: string | null;
  contact_name: string | null;
  contact_email: string;
  contact_source_url: string;
  stage: string;
  cash_offer_usd: number | null;
  in_kind_offer: string | null;
  in_kind_value_usd: number | null;
  drip_step: number;
  next_send_at: string | null;
  last_sent_at: string | null;
  replied_at: string | null;
  stop_reason: string | null;
  hold_reason: string | null;
}

interface TlcV2Draft {
  id: string;
  deal_id: string;
  event_id: string;
  event_month: string;
  event_stage: TlcV2Stage;
  brand: string;
  kind: "sponsor_pitch" | "guest_invite";
  step: number;
  from: string;
  to: string;
  cc: string[];
  subject: string;
  body: string;
  /** Under a plan's email 1: its yes sends that email only. */
  followupNote?: string | null;
  state: string;
  held_reason: string | null;
  approval_card_id: string | null;
  approval_state: string | null;
  effect_request_id: string | null;
  neverbounce_result: string | null;
  created_at: string;
  gate: {
    can_approve: boolean;
    reasons: string[];
  };
}

interface TlcV2Approval {
  state: "APPROVED" | "CHANGED" | "NOT_APPROVED";
  hash: string;
  approved_at: string | null;
}

interface TlcV2Approvals {
  pitch: TlcV2Approval;
  playbook: TlcV2Approval;
  sending: boolean;
  pitches: Array<{ month: string; topic: string | null; url: string | null; pdf_url: string | null }>;
}

interface TlcV2Reply {
  id: string;
  deal_id: string;
  event_id: string;
  event_month: string;
  brand: string;
  kind: string | null;
  intent: string;
  to: string;
  cc: string[];
  subject: string;
  body: string;
  their_text: string;
  state: string;
  round: "OWNER" | "PARTNERS";
  pricing: boolean;
  /** An answer to a brand on the plan: a model reads at her yes whether it talks money or locks them in. */
  plan: boolean;
  /** Its words already say it needs both partners. */
  both: boolean;
  needed: string[];
  answered: string;
  held_reason: string | null;
  page_url: string | null;
  received_at: string;
  books_call: boolean;
  version: number;
  /** No answer is written yet: nothing to approve, only to skip. */
  waiting?: boolean;
}

interface TlcV2Overview {
  global_sending_on: boolean;
  send_gate?: { open: boolean; reasons: string[] };
  approvals?: TlcV2Approvals;
  replies?: TlcV2Reply[];
  is_partner?: boolean;
  /** Hands off until money or booking (15 Dec 2026): plain emails go on their own; money and booking wait. */
  hands_off_on?: boolean;
  max_active_prospects: number;
  events: TlcV2Event[];
  sponsors: TlcV2Sponsor[];
  drafts: TlcV2Draft[];
}

/** Cut at a word, with "…" when anything was cut. */
function clipWords(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.5 ? cut.slice(0, at) : cut).replace(/[\s,;:—–-]+$/, "")}…`;
}

function backupOf(e: TlcEvent): { topic: string } | null {
  // A free pilot never switches, so it has no backup to show.
  if (!e.backup_json || e.pilot === 1) return null;
  try {
    const b = JSON.parse(e.backup_json) as { topic?: unknown };
    return typeof b.topic === "string" ? { topic: b.topic } : null;
  } catch {
    return null;
  }
}

const upcoming = (events: readonly TlcEvent[]): TlcEvent[] => events.filter((e) => e.status !== "DONE" && e.status !== "CANCELLED");

// ── How events work here (inside "How this works" on Events & Rooms) ─────────────────────────────

export function RoomsMap(): JSX.Element {
  return (
    <section className="hint" data-testid="rooms-map">
      <h3>How events work here</h3>
      <ul>
        <li>
          <strong>West Peek Rooms</strong> is our event series: one topic a month, with angles inside it.
          <ul>
            <li>
              <strong>The Learning Club (TLC)</strong> is a series inside Rooms: one New York room, 3–4 hours on one
              topic, paid for by Title sponsors; guests come free. One signed sponsor is enough for an evening to go
              ahead, and an evening takes at most three.
            </li>
            <li>
              <strong>Workshops</strong> are the free, hands-on online sessions beside the Room.
            </li>
          </ul>
        </li>
        <li>
          <strong>Who does what:</strong> Parker picks the topics and builds the packets; Wynn sells TLC
          partnerships, in emails signed by Sequoia; Sequoia decides every TLC deal, and every TLC email goes to
          her only. The partners book and pay for everything.
        </li>
        <li>
          <strong>Four pages:</strong> Events &amp; Rooms (ideas, the record, asking Parker, every Room and
          Workshop), The Learning Club (sending, the next clubs, who we pitch), Room sponsors (who is paying for each
          Room) and the Research library.
        </li>
        <li>
          <strong>A Room's life:</strong> an idea; Parker's packet (proposed); kept for later, with its sponsors
          parked; then scheduled, which is the step that makes its sponsors live.
        </li>
      </ul>
    </section>
  );
}

// ── The ideas card, first on Events & Rooms ───────────────────────────────────────────────────────

export function IdeasCard(props: { meName: string | null }): JSX.Element {
  const tlc = useApi<TlcOverview>("/api/tlc", [], { keepOnFailure: true });
  const [filter, setFilter] = useState<IdeaFilter>("live");
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [topic, setTopic] = useState("");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  const add = async (): Promise<void> => {
    if (topic.trim().length < 2) {
      setMessage("Write the idea in a few words first.");
      return;
    }
    const res = await api<{ detail?: string }>("/api/tlc/ideas", { method: "POST", body: { topic: topic.trim(), ...(note.trim() ? { note: note.trim() } : {}) } });
    if (res.status === 200) {
      setTopic("");
      setNote("");
      setMessage("Added. Parker reads the list first every time he picks.");
      tlc.reload();
    } else setMessage(res.data?.detail ?? "That did not save. Try again.");
  };

  const data = tlc.data;
  const entries = dedupeIdeas(data?.ideas ?? []);
  const live = entries.filter((e) => !isSetAside(e.idea));
  const setAside = entries.filter((e) => isSetAside(e.idea));
  const picked = live.filter((e) => e.idea.status === "PICKED").length;
  const backups = upcoming(data?.events ?? []).flatMap((e) => {
    const b = backupOf(e);
    return b ? [{ month: e.month, topic: b.topic }] : [];
  });
  const narrowed = filter !== "live" || query.trim().length > 0;
  const ordered = orderIdeas(entries.filter((e) => matchesFilter(e.idea, filter) && matchesSearch(e, query)));
  const shown = narrowed || showAll ? ordered : previewIdeas(ordered);

  return (
    <section className="card" data-testid="tlc-ideas-card">
      <div className="rooms-card-head">
        <h3>Ideas</h3>
        <span className="muted small" data-testid="tlc-ideas-count">
          {live.length} idea{live.length === 1 ? "" : "s"} · {picked} picked
        </span>
      </div>
      {tlc.waiting ? (
        <p className="state-empty">Reading the ideas…</p>
      ) : !data ? (
        <p className="state-empty">The ideas could not be read just now. Reload the page to try again.</p>
      ) : (
        <>
          <div className="form-row">
            <label>
              Show
              <select value={filter} onChange={(e) => { setFilter(e.target.value as IdeaFilter); setShowAll(false); }} data-testid="tlc-ideas-filter">
                {IDEA_FILTERS.map((f) => (
                  <option key={f.key} value={f.key}>{f.label}</option>
                ))}
              </select>
            </label>
            <label>
              Search ideas
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. matcha" data-testid="tlc-ideas-search" />
            </label>
          </div>
          {message && <p className="notice" role="status">{message}</p>}
          {shown.length === 0 ? (
            <p className="state-empty" data-testid="tlc-ideas-none">{narrowed ? "No idea matches. Clear the search or choose Everything." : "No ideas yet. Add one below."}</p>
          ) : (
            <ul className="idea-list" data-testid="tlc-ideas">
              {shown.map((e) => (
                <IdeaRow key={e.idea.id} entry={e} meName={props.meName} backups={backups} onChanged={tlc.reload} />
              ))}
            </ul>
          )}
          <div className="form-row">
            {!narrowed && ordered.length > shown.length && (
              <button type="button" className="link-button" data-testid="tlc-ideas-show-all" onClick={() => setShowAll(true)}>
                Show all {ordered.length} ▾
              </button>
            )}
            {!narrowed && showAll && (
              <button type="button" className="link-button" onClick={() => setShowAll(false)}>Show fewer ▴</button>
            )}
          </div>
          {filter !== "set-aside" && (
            <details className="idea-set-aside" data-testid="tlc-ideas-set-aside">
              <summary>Set aside ({setAside.length}) ▾</summary>
              {setAside.length === 0 ? (
                <p className="state-empty">Nothing set aside.</p>
              ) : (
                <ul className="idea-list">
                  {orderIdeas(setAside).map((e) => (
                    <IdeaRow key={e.idea.id} entry={e} meName={props.meName} backups={backups} onChanged={tlc.reload} />
                  ))}
                </ul>
              )}
            </details>
          )}
          <div className="form-row" data-testid="tlc-idea-add">
            <label>
              Add an idea
              <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. Peptides and biohacking" maxLength={160} />
            </label>
            <label>
              A note (optional)
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. New Year, new me — January if it fits" maxLength={600} />
            </label>
            <button type="button" onClick={() => void add()}>Add to the list</button>
          </div>
          <p className="muted small">
            Parker reads this list first every time he picks a club. Nothing is ever removed: an idea filed twice
            shows once, and a set-aside idea stays here.
          </p>
        </>
      )}
    </section>
  );
}

function IdeaRow(props: { entry: IdeaEntry<TlcIdea>; meName: string | null; backups: ReadonlyArray<{ month: string; topic: string }>; onChanged: () => void }): JSX.Element {
  const i = props.entry.idea;
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const backup = i.status === "ALTERNATIVE" || i.status === "LATER" ? backupMonthFor(i.topic, props.backups) : null;
  const isNew = i.status === "LATER" && Date.now() - Date.parse(i.suggested_at) < 7 * 86_400_000;
  const who = props.meName && i.suggested_by === props.meName ? "You" : i.suggested_by;
  const pill =
    i.status === "PICKED"
      ? { words: `Picked · ${monthWords(i.status_month, true)}`, cls: "help-tag help-tag-good" }
      : i.status === "ALTERNATIVE"
        ? { words: backup ? `Backup · ${monthWords(backup, true)}` : "Alternative", cls: "help-tag help-tag-muted" }
        : i.status === "MERGED"
          ? { words: `Merged into ${i.merged_into ?? "a bigger idea"}`, cls: "help-tag help-tag-muted" }
          : i.status === "DROPPED"
            ? { words: "Set aside", cls: "help-tag help-tag-muted" }
            : { words: isNew ? "New idea" : "For later", cls: "help-tag help-tag-muted" };

  const change = async (to: "drop" | "restore"): Promise<void> => {
    const res = await api(`/api/tlc/ideas/${i.id}/${to}`, { method: "POST" });
    setMsg(res.status === 200 ? (to === "drop" ? "Set aside. It stays on the list." : "Back on the list.") : "That did not save. Try again.");
    props.onChanged();
  };
  const saveNote = async (): Promise<void> => {
    if (text.trim().length < 2) {
      setMsg("Write the note in a few words first.");
      return;
    }
    const res = await api<{ detail?: string }>(`/api/tlc/ideas/${i.id}/notes`, { method: "POST", body: { body: text.trim() } });
    if (res.status === 200) {
      setText("");
      setWriting(false);
      setMsg("Note saved under this idea.");
      props.onChanged();
    } else setMsg(res.data?.detail ?? "That did not save. Try again.");
  };

  return (
    <li className="idea-row" data-testid={`tlc-idea-${i.id}`}>
      <div className="rooms-card-head">
        <strong>{i.topic}</strong>
        <span className={pill.cls}>{pill.words}</span>
      </div>
      <div className="muted small">
        {who} · {dayWords(i.suggested_at, { year: false })}
        {/* A preferred month is stale once the idea is picked for a month of its own. */}
        {i.preferred_month && i.status !== "PICKED" && !backup ? ` · prefers ${monthWords(i.preferred_month, true)}` : ""}
        {i.earliest_month && i.status !== "PICKED" ? ` · not before ${monthWords(i.earliest_month, true)}` : ""}
      </div>
      {i.note && <div className="small">{clipWords(i.note, 140)}</div>}
      {(i.notes ?? []).map((n) => (
        <div key={n.id} className="idea-note small" data-testid={`tlc-idea-note-${n.id}`}>
          <strong>{props.meName && n.author === props.meName ? "You" : n.author}</strong>, {dayWords(n.created_at)}: {n.body}
        </div>
      ))}
      {msg && <p className="notice small" role="status">{msg}</p>}
      {writing ? (
        <div className="form-row">
          <label>
            Your note on {i.topic}
            <input value={text} onChange={(e) => setText(e.target.value)} maxLength={600} data-testid={`tlc-idea-note-input-${i.id}`} />
          </label>
          <button type="button" onClick={() => void saveNote()} data-testid={`tlc-idea-note-save-${i.id}`}>Save the note</button>{" "}
          <button type="button" className="link-button" onClick={() => { setWriting(false); setText(""); }}>Cancel, change nothing</button>
        </div>
      ) : (
        <button type="button" className="link-button" onClick={() => setWriting(true)} data-testid={`tlc-idea-note-add-${i.id}`}>
          Add a note to this idea
        </button>
      )}
      <details className="small">
        <summary>More about {i.topic} ▾</summary>
        <p>Where it came from: {i.origin_label}.</p>
        {i.note && <p>{i.note}</p>}
        {props.entry.alsoListed.length > 0 && (
          <p className="muted" data-testid={`tlc-idea-also-${i.id}`}>
            Also filed as {props.entry.alsoListed.map((x) => `“${x.topic}” (${dayWords(x.suggested_at)})`).join(", ")}: the same idea, kept on the record.
          </p>
        )}
        {i.status === "MERGED" ? null : i.status === "DROPPED" ? (
          <button type="button" className="link-button" onClick={() => void change("restore")}>Bring {i.topic} back</button>
        ) : (
          <button type="button" className="link-button" onClick={() => void change("drop")}>Set {i.topic} aside</button>
        )}
      </details>
    </li>
  );
}

// ── The Learning Club Clean 3-Tab Operator UI ─────────────────────────────────────────────────────

type TlcTab = "events" | "sponsors" | "drafts";

const STAGE_BADGE: Record<TlcV2Stage, string> = {
  IDEA: "badge badge-quiet",
  SPONSOR_SEARCH: "badge badge-gate",
  LOCKED: "badge badge-ok",
  INVITING: "badge badge-ok",
  DONE: "badge badge-quiet",
  CANCELLED: "badge badge-bad",
};

function pillBadge(ok: boolean): string {
  return ok ? "badge badge-ok" : "badge badge-gate";
}

function ReadinessPillsRow({ event }: { event: TlcV2Event }): JSX.Element {
  const r = event.readiness;
  const isPilot = event.pilot === 1;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "8px" }} data-testid={`tlc-readiness-${event.id}`}>
      <span className={pillBadge(r.topic)}>Topic {r.topic ? "✓" : "✗"}</span>
      <span className={pillBadge(r.venue)}>Venue {r.venue ? "✓" : "✗"}</span>
      <span className={pillBadge(r.date)}>Date {r.date ? "✓" : "✗"}</span>
      <span className={pillBadge(r.rsvp)}>RSVP {r.rsvp ? "✓" : "✗"}</span>
      {isPilot ? (
        <span className="badge badge-quiet">Sponsor (optional for pilot)</span>
      ) : (
        <span className={pillBadge(r.sponsor)}>Sponsor {r.sponsor ? "✓" : "✗"}</span>
      )}
    </div>
  );
}

function sponsorNextAction(s: TlcV2Sponsor): string {
  if (s.replied_at) return `Replied ${dayWords(s.replied_at)} — review response`;
  if (s.stage === "AGREED" || s.stage === "PAID" || s.stage === "DELIVERED") return `${s.stage} — fulfill deliverables`;
  if (s.stage === "CALL" || s.stage === "WAITING_ON_OWNERS") return "Owner review / call scheduled";
  if (s.next_send_at) return `Follow-up #${s.drip_step + 1} due ${dayWords(s.next_send_at)}`;
  if (s.last_sent_at) return `Touch #${Math.max(1, s.drip_step)} sent ${dayWords(s.last_sent_at)}`;
  return "Queue first pitch (month-only)";
}

export function LearningClubPage(): JSX.Element {
  const overview = useApi<TlcV2Overview>("/api/tlc/v2/overview", [], { keepOnFailure: true });
  const [tab, setTab] = useState<TlcTab>("events");
  const [switchBusy, setSwitchBusy] = useState(false);
  const [switchMsg, setSwitchMsg] = useState<string | null>(null);

  const data = overview.data;
  const globalSendingOn = data?.global_sending_on ?? false;
  const handsOffOn = data?.hands_off_on ?? false;
  const events = data?.events ?? [];
  const sponsors = data?.sponsors ?? [];
  const drafts = data?.drafts ?? [];
  const replies = data?.replies ?? [];
  const sendGate = data?.send_gate ?? null;
  const maxProspects = data?.max_active_prospects ?? 10;

  const activeEvent =
    events.find((e) => e.stage !== "DONE" && e.stage !== "CANCELLED") ??
    events[0] ??
    null;

  const toggleGlobalSending = async (): Promise<void> => {
    setSwitchBusy(true);
    setSwitchMsg(null);
    const what = globalSendingOn ? "brand_send_off" : "brand_send_on";
    const res = await api<{ detail?: string; error?: string }>("/api/tlc/approve", {
      method: "POST",
      body: { what },
    });
    setSwitchBusy(false);
    if (res.status === 200) {
      setSwitchMsg(globalSendingOn ? "Global Sending turned OFF. No external TLC email can send." : handsOffOn ? "Global Sending turned ON. First emails still wait for the owner. Hands-off mode is on, so a plain answer may go on its own; money and booking wait in the Drafts Queue." : "Global Sending turned ON. Every outbound email still requires explicit approval in Drafts Queue.");
      overview.reload();
    } else {
      setSwitchMsg(res.data?.detail ?? res.data?.error ?? "Could not update Global Sending switch.");
    }
  };

  const toggleHandsOff = async (): Promise<void> => {
    setSwitchBusy(true);
    setSwitchMsg(null);
    const res = await api<{ detail?: string; error?: string }>("/api/tlc/approve", {
      method: "POST",
      body: { what: handsOffOn ? "hands_off_off" : "hands_off_on" },
    });
    setSwitchBusy(false);
    if (res.status === 200) {
      setSwitchMsg(handsOffOn ? "Hands-off mode turned OFF. First emails and answers wait in the Drafts Queue, and no follow-up is sent on the yes to a first email." : "Hands-off mode turned ON. First emails still wait for the owner. A plain answer may go on its own once every check passes; prices, the one-pager, the agreement and anything that books wait. A 2027 brand's answer goes on its own only when the owner has approved one of its kind before and nothing in it negotiates money or locks the brand in.");
      overview.reload();
    } else {
      setSwitchMsg(res.data?.detail ?? res.data?.error ?? "Could not update hands-off mode.");
    }
  };

  return (
    <section data-testid="learning-club-page">
      <RoomsLinks current="learning-club" />

      {overview.waiting ? (
        <p className="state-empty">Loading The Learning Club…</p>
      ) : !data ? (
        <p className="state-empty">Could not load The Learning Club overview. Reload the page to try again.</p>
      ) : (
        <>
          {/* ── Top Strip: 1-Glance Status ────────────────────────────────────────────────── */}
          <section className="card" data-testid="tlc-top-strip">
            <div className="rooms-card-head">
              <div>
                <h3>Global Sending</h3>
                <p className="muted small" style={{ margin: "4px 0 0" }}>
                  Default OFF. Every outbound TLC email requires explicit approval in the Drafts Queue.
                </p>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <span className={globalSendingOn ? "badge badge-ok" : "badge badge-bad"} data-testid="tlc-global-sending-state">
                  {globalSendingOn ? "ON" : "OFF"}
                </span>
                <button
                  type="button"
                  className={globalSendingOn ? "btn-danger" : "btn-primary"}
                  disabled={switchBusy}
                  onClick={() => void toggleGlobalSending()}
                  data-testid="tlc-global-sending-toggle"
                >
                  {switchBusy ? "Updating…" : globalSendingOn ? "Turn OFF" : "Turn ON"}
                </button>
              </div>
            </div>
            <div className="rooms-card-head" style={{ marginTop: "12px" }} data-testid="tlc-hands-off">
              <div>
                <h3>Hands-off mode</h3>
                <p className="muted small" style={{ margin: "4px 0 0" }}>
                  First emails always wait for the owner&apos;s yes, with this on or off. A follow-up goes by itself only if that yes showed its exact words. Default OFF. When ON, some answers also go on their own once every check passes: a plain answer, the free sample pages, or times for a call. Prices, the one-pager, the agreement, the invoice and anything that books still wait. For a 2027 brand, an answer goes on its own only once the owner has approved one of its kind, and never one that negotiates money or locks the brand in; the standard-price sheet may go with it.
                </p>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <span className={handsOffOn ? "badge badge-ok" : "badge badge-quiet"} data-testid="tlc-hands-off-state">
                  {handsOffOn ? "ON" : "OFF"}
                </span>
                <button
                  type="button"
                  className={handsOffOn ? "btn-danger" : "btn-primary"}
                  disabled={switchBusy}
                  onClick={() => void toggleHandsOff()}
                  data-testid="tlc-hands-off-toggle"
                >
                  {switchBusy ? "Updating…" : handsOffOn ? "Turn OFF" : "Turn ON"}
                </button>
              </div>
            </div>
            {switchMsg && <p className="notice small" role="status" style={{ marginTop: "10px" }}>{switchMsg}</p>}
            {sendGate && (
              <p
                className={sendGate.open ? "notice notice-ok small" : "notice notice-gate small"}
                style={{ marginTop: "10px" }}
                data-testid="tlc-send-gate"
              >
                {sendGate.open
                  ? "Brand emails can go out now."
                  : `Brand emails are not going out: ${joinReasons(sendGate.reasons) || "the send gate is closed"}.`}
              </p>
            )}
          </section>

          {data.approvals && (
            <ApprovalsCard approvals={data.approvals} canDecide={data.is_partner !== false} onChanged={overview.reload} />
          )}

          <section className="card" data-testid="tlc-active-event-card">
            <div className="rooms-card-head">
              <h3>Active Event</h3>
              {activeEvent && (
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  {activeEvent.pilot === 1 && <span className="badge badge-quiet">Pilot</span>}
                  <span className={STAGE_BADGE[activeEvent.stage]} data-testid="tlc-active-event-stage">
                    {activeEvent.stage}
                  </span>
                </div>
              )}
            </div>
            {!activeEvent ? (
              <p className="state-empty">No TLC events scheduled yet.</p>
            ) : (
              <>
                <div style={{ marginTop: "6px" }}>
                  <strong>{monthWords(activeEvent.month)}</strong>
                  {" — "}
                  {activeEvent.topic ? activeEvent.topic : <span className="muted">Topic not set</span>}
                </div>
                <ReadinessPillsRow event={activeEvent} />
              </>
            )}
          </section>

          {/* ── 3 Clean Tabs ──────────────────────────────────────────────────────────────── */}
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", margin: "12px 0" }} role="tablist" aria-label="The Learning Club tabs" data-testid="tlc-tabs">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "events"}
              className={tab === "events" ? "btn-primary" : "btn-ghost"}
              onClick={() => setTab("events")}
              data-testid="tlc-tab-events"
            >
              Events ({events.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "sponsors"}
              className={tab === "sponsors" ? "btn-primary" : "btn-ghost"}
              onClick={() => setTab("sponsors")}
              data-testid="tlc-tab-sponsors"
            >
              Sponsors (Wynn) ({sponsors.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "drafts"}
              className={tab === "drafts" ? "btn-primary" : "btn-ghost"}
              onClick={() => setTab("drafts")}
              data-testid="tlc-tab-drafts"
            >
              Drafts Queue ({drafts.length + replies.length})
            </button>
          </div>

          {tab === "events" && (
            <EventsTab events={events} onChanged={overview.reload} />
          )}
          {tab === "sponsors" && (
            <SponsorsTab events={events} sponsors={sponsors} maxProspects={maxProspects} />
          )}
          {tab === "drafts" && (
            <>
              <RepliesQueue replies={replies} canDecide={data.is_partner !== false} onChanged={overview.reload} />
              <DraftsQueueTab drafts={drafts} globalSendingOn={globalSendingOn} onChanged={overview.reload} />
            </>
          )}
        </>
      )}
    </section>
  );
}

/** Alias preserving the `LearningClubPanel` export name alongside `LearningClubPage`. */
export const LearningClubPanel = LearningClubPage;

// ── Tab 1: Events ─────────────────────────────────────────────────────────────────────────────────

function EventsTab({ events, onChanged }: { events: readonly TlcV2Event[]; onChanged: () => void }): JSX.Element {
  if (events.length === 0) {
    return (
      <section className="card" data-testid="tlc-events-tab">
        <p className="state-empty">No TLC events yet.</p>
      </section>
    );
  }
  return (
    <section data-testid="tlc-events-tab">
      {events.map((ev) => (
        <EventStageCard key={ev.id} event={ev} onChanged={onChanged} />
      ))}
    </section>
  );
}

/** The line under a box the other partner has changed since this one typed in it. Always there, so it is read out. */
function ChangedNote({ to }: { to: string | null }): JSX.Element {
  return (
    <span className="small" aria-live="polite">
      {to === null ? "" : `The other partner changed this to ${to ? `"${to}"` : "empty"}. Your words are still in the box.`}
    </span>
  );
}

function EventStageCard({ event, onChanged }: { event: TlcV2Event; onChanged: () => void }): JSX.Element {
  const venueName = useRecordBox(event.venue_name ?? "");
  const venueAddress = useRecordBox(event.venue_address ?? "");
  const confirmedDate = useRecordBox(event.confirmed_date ?? "");
  const rsvpUrl = useRecordBox(event.rsvp_url ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<null | "lock" | "unlock" | "cancel">(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "bad"; text: string } | null>(null);

  const isTerminal = event.stage === "DONE" || event.stage === "CANCELLED";
  const isLocked = event.stage === "LOCKED" || event.stage === "INVITING";

  const handleLock = async (): Promise<void> => {
    setBusy("lock");
    setMsg(null);
    const res = await api<{ detail?: string; error?: string }>(`/api/tlc/v2/events/${event.id}/lock`, {
      method: "POST",
      body: {
        venue_name: venueName.value.trim(),
        venue_address: venueAddress.value.trim(),
        confirmed_date: confirmedDate.value.trim(),
        rsvp_url: rsvpUrl.value.trim(),
        seen_updated_at: event.updated_at,
      },
    });
    setBusy(null);
    if (res.status === 200) {
      setMsg({ kind: "ok", text: "Event locked. Confirmed venue, date, and RSVP are saved." });
      for (const box of [venueName, venueAddress, confirmedDate, rsvpUrl]) box.trim();
      onChanged();
    } else {
      setMsg({ kind: "bad", text: res.data?.detail ?? res.data?.error ?? "Could not lock event." });
      // Refused as old: read the event again, so the boxes show what is saved now.
      if (res.status === 409) onChanged();
    }
  };

  const handleUnlock = async (): Promise<void> => {
    setBusy("unlock");
    setMsg(null);
    const res = await api<{ detail?: string; error?: string; voidedCards?: number }>(`/api/tlc/v2/events/${event.id}/unlock`, {
      method: "POST",
      body: { reason: reason.trim() || "Unlocked for rescheduling" },
    });
    setBusy(null);
    if (res.status === 200) {
      const voided = res.data?.voidedCards ?? 0;
      setReason("");
      setMsg({ kind: "ok", text: `Event unlocked for rescheduling (${voided} pending approval card${voided === 1 ? "" : "s"} voided).` });
      onChanged();
    } else {
      setMsg({ kind: "bad", text: res.data?.detail ?? res.data?.error ?? "Could not unlock event." });
    }
  };

  const handleCancel = async (): Promise<void> => {
    setBusy("cancel");
    setMsg(null);
    const res = await api<{ detail?: string; error?: string; voidedCards?: number }>(`/api/tlc/v2/events/${event.id}/cancel`, {
      method: "POST",
      body: { reason: reason.trim() || "Cancelled by operator" },
    });
    setBusy(null);
    if (res.status === 200) {
      const voided = res.data?.voidedCards ?? 0;
      setReason("");
      setMsg({ kind: "ok", text: `Event cancelled (${voided} pending approval card${voided === 1 ? "" : "s"} voided).` });
      onChanged();
    } else {
      setMsg({ kind: "bad", text: res.data?.detail ?? res.data?.error ?? "Could not cancel event." });
    }
  };

  return (
    <section className="card" data-testid={`tlc-event-card-${event.id}`}>
      <div className="rooms-card-head">
        <div>
          <strong>{monthWords(event.month)}</strong>
          {" — "}
          {event.topic ? event.topic : <span className="muted">Topic not set</span>}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          {event.pilot === 1 && <span className="badge badge-quiet">Pilot</span>}
          <span className={STAGE_BADGE[event.stage]} data-testid={`tlc-event-stage-${event.id}`}>
            {event.stage}
          </span>
        </div>
      </div>

      <ReadinessPillsRow event={event} />

      {!isTerminal && (
        <div style={{ marginTop: "12px" }}>
          {!isLocked && (event.room_choices?.length ?? 0) > 0 && (
            <div className="form-row">
              <label>
                Parker&apos;s rooms
                <select
                  defaultValue=""
                  onChange={(e) => {
                    const room = event.room_choices?.find((r) => r.name === e.target.value);
                    if (!room) return;
                    venueName.type(room.name);
                    venueAddress.type(room.address ?? "");
                    setMsg({ kind: "ok", text: `${room.name} filled in. ${room.address ? "Check the address, then" : "Add its address, then"} type the confirmed date and RSVP link and Lock. ${room.note}` });
                  }}
                  data-testid={`tlc-room-pick-${event.id}`}
                >
                  <option value="">Pick a room Parker found…</option>
                  {event.room_choices!.map((r) => (
                    <option key={r.name} value={r.name}>
                      {r.name}
                      {r.address ? ` · ${r.address}` : ""}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <div className="form-row">
            <label>
              Venue name
              <input
                type="text"
                value={venueName.value}
                onChange={(e) => venueName.type(e.target.value)}
                placeholder="e.g. The Ludlow Loft"
                data-testid={`tlc-venue-name-${event.id}`}
              />
              <ChangedNote to={venueName.changedTo} />
            </label>
            <label>
              Venue address
              <input
                type="text"
                value={venueAddress.value}
                onChange={(e) => venueAddress.type(e.target.value)}
                placeholder="e.g. 180 Ludlow St, New York, NY 10002"
                data-testid={`tlc-venue-address-${event.id}`}
              />
              <ChangedNote to={venueAddress.changedTo} />
            </label>
          </div>
          <div className="form-row">
            <label>
              Confirmed date &amp; time (ISO, America/New_York)
              <input
                type="text"
                value={confirmedDate.value}
                onChange={(e) => confirmedDate.type(e.target.value)}
                placeholder="2027-02-11T18:00:00-05:00"
                data-testid={`tlc-confirmed-date-${event.id}`}
              />
              <ChangedNote to={confirmedDate.changedTo} />
            </label>
            <label>
              RSVP URL (https://)
              <input
                type="url"
                value={rsvpUrl.value}
                onChange={(e) => rsvpUrl.type(e.target.value)}
                placeholder="https://lu.ma/tlc-pilot"
                data-testid={`tlc-rsvp-url-${event.id}`}
              />
              <ChangedNote to={rsvpUrl.changedTo} />
            </label>
          </div>
          <div className="form-row">
            <label>
              Reason (for Unlock / Reschedule or Cancel)
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Optional note recorded on audit trail"
                data-testid={`tlc-event-reason-${event.id}`}
              />
            </label>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "8px" }}>
            <button
              type="button"
              className="btn-primary"
              disabled={busy !== null}
              onClick={() => void handleLock()}
              data-testid={`tlc-lock-btn-${event.id}`}
            >
              {busy === "lock" ? "Locking…" : "Lock Event"}
            </button>
            {isLocked && (
              <button
                type="button"
                className="btn-ghost"
                disabled={busy !== null}
                onClick={() => void handleUnlock()}
                data-testid={`tlc-unlock-btn-${event.id}`}
              >
                {busy === "unlock" ? "Unlocking…" : "Unlock / Reschedule"}
              </button>
            )}
            <button
              type="button"
              className="btn-danger"
              disabled={busy !== null}
              onClick={() => void handleCancel()}
              data-testid={`tlc-cancel-btn-${event.id}`}
            >
              {busy === "cancel" ? "Cancelling…" : "Cancel Event"}
            </button>
          </div>
        </div>
      )}

      {msg && (
        <p className={msg.kind === "ok" ? "notice notice-ok small" : "notice notice-bad small"} role="status" style={{ marginTop: "10px" }}>
          {msg.text}
        </p>
      )}
    </section>
  );
}

// ── Tab 2: Sponsors (Wynn) ────────────────────────────────────────────────────────────────────────

function SponsorsTab({
  events,
  sponsors,
  maxProspects,
}: {
  events: readonly TlcV2Event[];
  sponsors: readonly TlcV2Sponsor[];
  maxProspects: number;
}): JSX.Element {
  const eventMonthById = new Map(events.map((e) => [e.id, e.month]));
  const activeEvents = events.filter((e) => e.stage !== "DONE" && e.stage !== "CANCELLED");

  return (
    <section className="card" data-testid="tlc-sponsors-tab">
      <div className="rooms-card-head">
        <div>
          <h3>Sponsors (Wynn)</h3>
          <p className="muted small" style={{ margin: "4px 0 0" }}>
            Active named prospects only — hard cap of {maxProspects} active named prospects per event. Role inboxes are blocked.
          </p>
        </div>
        <span className="badge badge-quiet" data-testid="tlc-sponsor-cap-badge">
          Max {maxProspects} / event
        </span>
      </div>

      {activeEvents.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", margin: "10px 0" }}>
          {activeEvents.map((ev) => (
            <span
              key={ev.id}
              className={ev.active_named_sponsors >= maxProspects ? "badge badge-gate" : "badge badge-quiet"}
            >
              {monthWords(ev.month, true)}: {ev.active_named_sponsors} / {maxProspects}
            </span>
          ))}
        </div>
      )}

      {sponsors.length === 0 ? (
        <p className="state-empty">No active named sponsor prospects yet.</p>
      ) : (
        <div className="table-wrap">
          <div className="table-scroll">
            <table data-testid="tlc-sponsors-table">
              <thead>
                <tr>
                  <th>Brand</th>
                  <th>Person</th>
                  <th>Email</th>
                  <th>Stage</th>
                  <th>Next Action</th>
                </tr>
              </thead>
              <tbody>
                {sponsors.map((s) => (
                  <tr key={s.id} data-testid={`tlc-sponsor-row-${s.id}`}>
                    <td>
                      <strong>{s.brand}</strong>
                      {eventMonthById.get(s.event_id) && (
                        <div className="muted small">{monthWords(eventMonthById.get(s.event_id), true)}</div>
                      )}
                    </td>
                    <td>{s.contact_name ?? <span className="muted">—</span>}</td>
                    <td>{s.contact_email}</td>
                    <td><span className="badge badge-quiet">{s.stage}</span></td>
                    <td className="small">{sponsorNextAction(s)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

// ── The approvals the send gate rests on ──────────────────────────────────────────────────────────

const APPROVAL_WORDS: Record<TlcV2Approval["state"], string> = {
  APPROVED: "Approved",
  CHANGED: "Changed since you approved it",
  NOT_APPROVED: "Not approved",
};

/**
 * THE PITCH AND THE PLAYBOOK, APPROVED HERE (15 Dec 2026). Brand emails go only while both approvals match what would
 * be sent now; a new club's topic changes the pitch. The email reply that re-approved them was retired on 14 Dec with
 * no button in its place, so a changed pitch stopped every brand email with no way to start them again.
 */
function ApprovalsCard({ approvals, canDecide, onChanged }: { approvals: TlcV2Approvals; canDecide: boolean; onChanged: () => void }): JSX.Element {
  const [busy, setBusy] = useState<null | "pitch" | "playbook">(null);
  const [msg, setMsg] = useState<string | null>(null);
  const approve = async (what: "pitch" | "playbook"): Promise<void> => {
    setBusy(what);
    setMsg(null);
    const res = await api<{ detail?: string; error?: string }>("/api/tlc/approve", { method: "POST", body: { what, hash: approvals[what].hash } });
    setBusy(null);
    if (res.status === 200) {
      setMsg(what === "pitch" ? "Brand pitch approved." : "Playbook approved.");
      onChanged();
    } else setMsg(res.data?.detail ?? res.data?.error ?? "Could not record the approval.");
  };
  const row = (what: "pitch" | "playbook", label: string): JSX.Element => {
    const a = approvals[what];
    return (
      <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap", marginTop: "6px" }}>
        <strong>{label}:</strong>
        <span className={a.state === "APPROVED" ? "badge badge-ok" : "badge badge-bad"} data-testid={`tlc-approval-${what}`}>
          {APPROVAL_WORDS[a.state]}
        </span>
        {a.state !== "APPROVED" && canDecide && (
          <button type="button" className="btn-primary" disabled={busy !== null} onClick={() => void approve(what)} data-testid={`tlc-approve-${what}`}>
            {busy === what ? "Approving…" : `Approve the ${label.toLowerCase()}`}
          </button>
        )}
      </div>
    );
  };
  return (
    <section className="card" data-testid="tlc-approvals">
      <h3>What brand emails are built from</h3>
      {row("pitch", "Brand pitch")}
      {approvals.pitches.length > 0 && (
        <ul className="small" style={{ margin: "6px 0 0" }}>
          {approvals.pitches.map((p) => (
            <li key={p.month}>
              {monthWords(p.month)}: {p.topic ?? "no topic yet"}
              {p.url && (
                <>
                  {" · "}
                  <a href={p.url} target="_blank" rel="noreferrer">read the pitch</a>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {row("playbook", "Playbook")}
      {msg && <p className="notice small" role="status" style={{ marginTop: "8px" }}>{msg}</p>}
    </section>
  );
}

// ── Wynn's answers to brands (tlc_brand_reply), in the Drafts Queue ──────────────────────────────

function RepliesQueue({ replies, canDecide, onChanged }: { replies: readonly TlcV2Reply[]; canDecide: boolean; onChanged: () => void }): JSX.Element | null {
  if (replies.length === 0) return null;
  return (
    <section data-testid="tlc-replies-queue">
      <h3>Answers to brands</h3>
      {replies.map((r) => (
        <ReplyCard key={r.id} reply={r} canDecide={canDecide} onChanged={onChanged} />
      ))}
    </section>
  );
}

function ReplyCard({ reply, canDecide, onChanged }: { reply: TlcV2Reply; canDecide: boolean; onChanged: () => void }): JSX.Element {
  const [busy, setBusy] = useState<null | "approve" | "skip" | "notes">(null);
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "bad"; text: string } | null>(null);
  const decide = async (decision: "approve" | "skip" | "notes"): Promise<void> => {
    setBusy(decision);
    setMsg(null);
    const res = await api<{ detail?: string; error?: string }>(`/api/tlc/v2/replies/${reply.id}/decide`, {
      method: "POST",
      body: decision === "notes" ? { decision, note } : decision === "approve" ? { decision, seen: reply.body, version: reply.version } : { decision },
    });
    setBusy(null);
    if (res.status === 200) {
      setMsg({ kind: "ok", text: res.data?.detail ?? "Done." });
      setNote("");
      onChanged();
    } else setMsg({ kind: "bad", text: res.data?.detail ?? res.data?.error ?? "Could not record that." });
  };
  const approveWords = reply.both && reply.round === "OWNER"
    ? "Approve (then both partners approve)"
    : reply.plan && reply.round === "OWNER"
      ? "Approve (money talk needs both)"
      : reply.books_call
        ? "Approve, send, and book the call"
        : "Approve & send";
  return (
    <section className="card" data-testid={`tlc-reply-card-${reply.id}`}>
      <div className="rooms-card-head">
        <div>
          <strong>{reply.brand}</strong>
          {" · "}
          <span className="muted small">Answer to their reply · {monthWords(reply.event_month, true)}</span>
        </div>
        <div style={{ display: "flex", gap: "6px" }}>
          {reply.pricing && <span className="badge badge-gate">Has prices</span>}
          {reply.round === "PARTNERS" && <span className="badge badge-quiet">Both partners</span>}
        </div>
      </div>
      <div className="small" style={{ marginTop: "8px", display: "grid", gap: "4px" }}>
        <div><strong>They wrote:</strong> {reply.their_text}</div>
        <div><strong>To:</strong> {reply.to}</div>
        <div><strong>Cc:</strong> {reply.cc.length > 0 ? reply.cc.join(", ") : "None"}</div>
        <div><strong>Subject:</strong> {reply.subject}</div>
        {!reply.waiting && <div><strong>Approvals:</strong> {reply.answered}</div>}
        {reply.held_reason && <div><strong>Note:</strong> {reply.held_reason}</div>}
        {reply.page_url && (
          <div>
            <a href={reply.page_url} target="_blank" rel="noreferrer">Open the draft page</a>
          </div>
        )}
      </div>
      {!reply.waiting && <pre
        data-testid={`tlc-reply-body-${reply.id}`}
        style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", margin: "10px 0 0", padding: "12px", borderRadius: "6px", border: "1px solid var(--wp-line)", background: "var(--wp-surface-2)", fontFamily: "inherit", fontSize: "0.92rem", lineHeight: 1.5 }}
      >
        {reply.body}
      </pre>}
      {canDecide && reply.waiting ? (
        <div style={{ marginTop: "10px" }}>
          <button type="button" className="btn-danger" disabled={busy !== null} onClick={() => void decide("skip")} data-testid={`tlc-reply-skip-${reply.id}`}>
            {busy === "skip" ? "Skipping…" : "Skip"}
          </button>
        </div>
      ) : canDecide ? (
        <>
          <textarea
            className="small"
            style={{ width: "100%", marginTop: "10px" }}
            rows={2}
            aria-label={`Notes for Wynn on the answer to ${reply.brand}`}
            placeholder="What to change (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            data-testid={`tlc-reply-note-${reply.id}`}
          />
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "8px" }}>
            <button type="button" className="btn-primary" disabled={busy !== null} onClick={() => void decide("approve")} data-testid={`tlc-reply-approve-${reply.id}`}>
              {busy === "approve" ? "Approving…" : approveWords}
            </button>
            <button type="button" className="btn-ghost" disabled={busy !== null || note.trim() === ""} onClick={() => void decide("notes")} data-testid={`tlc-reply-notes-${reply.id}`}>
              {busy === "notes" ? "Sending notes…" : "Send notes to Wynn"}
            </button>
            <button type="button" className="btn-danger" disabled={busy !== null} onClick={() => void decide("skip")} data-testid={`tlc-reply-skip-${reply.id}`}>
              {busy === "skip" ? "Skipping…" : "Skip"}
            </button>
          </div>
        </>
      ) : (
        <p className="muted small" style={{ marginTop: "8px" }}>Only a partner can approve an answer to a brand.</p>
      )}
      {msg && (
        <p className={msg.kind === "ok" ? "notice notice-ok small" : "notice notice-bad small"} role="status" style={{ marginTop: "10px" }}>
          {msg.text}
        </p>
      )}
    </section>
  );
}

// ── Tab 3: Drafts Queue ───────────────────────────────────────────────────────────────────────────

function DraftsQueueTab({
  drafts,
  globalSendingOn,
  onChanged,
}: {
  drafts: readonly TlcV2Draft[];
  globalSendingOn: boolean;
  onChanged: () => void;
}): JSX.Element {
  if (drafts.length === 0) {
    return (
      <section className="card" data-testid="tlc-drafts-tab">
        <h3>Drafts Queue</h3>
        <p className="state-empty">No pending outbound TLC emails. Every draft queued by Wynn appears here with its exact verbatim body before sending.</p>
      </section>
    );
  }

  return (
    <section data-testid="tlc-drafts-tab">
      {drafts.map((d) => (
        <DraftCard key={d.id} draft={d} globalSendingOn={globalSendingOn} onChanged={onChanged} />
      ))}
    </section>
  );
}

function DraftCard({
  draft,
  globalSendingOn,
  onChanged,
}: {
  draft: TlcV2Draft;
  globalSendingOn: boolean;
  onChanged: () => void;
}): JSX.Element {
  const [busy, setBusy] = useState<null | "approve" | "kill">(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "bad"; text: string } | null>(null);

  const neverBounceBlocked = draft.neverbounce_result === "invalid" || draft.neverbounce_result === "bounced";
  const blockReasons = [...draft.gate.reasons];
  if (!globalSendingOn && !blockReasons.some((r) => /global sending/i.test(r))) {
    blockReasons.unshift("Global Sending switch is OFF");
  }
  if (neverBounceBlocked && !blockReasons.some((r) => /neverbounce|bounced/i.test(r))) {
    blockReasons.push(`NeverBounce status is ${draft.neverbounce_result}`);
  }
  if (!draft.approval_card_id) {
    blockReasons.push("Missing approval card ID");
  }

  const canApprove = globalSendingOn && !neverBounceBlocked && draft.gate.can_approve && Boolean(draft.approval_card_id);

  const handleApprove = async (): Promise<void> => {
    if (!canApprove || !draft.approval_card_id) return;
    setBusy("approve");
    setMsg(null);
    const res = await api<{ detail?: string; error?: string }>(`/api/approvals/${draft.approval_card_id}/decide`, {
      method: "POST",
      body: { decision: "approved", note: "Approved in TLC Drafts Queue" },
    });
    setBusy(null);
    if (res.status === 200) {
      setMsg({ kind: "ok", text: "Approved for external send." });
      onChanged();
    } else {
      setMsg({ kind: "bad", text: res.data?.detail ?? res.data?.error ?? "Could not approve draft." });
    }
  };

  const handleKill = async (): Promise<void> => {
    setBusy("kill");
    setMsg(null);
    const res = await api<{ detail?: string; error?: string }>(`/api/tlc/v2/drafts/${draft.id}/kill`, {
      method: "POST",
      body: { reason: "Killed in Drafts Queue" },
    });
    setBusy(null);
    if (res.status === 200) {
      setMsg({ kind: "ok", text: "Draft killed and rejected." });
      onChanged();
    } else {
      setMsg({ kind: "bad", text: res.data?.detail ?? res.data?.error ?? "Could not kill draft." });
    }
  };

  return (
    <section className="card" data-testid={`tlc-draft-card-${draft.id}`}>
      <div className="rooms-card-head">
        <div>
          <strong>{draft.brand}</strong>
          {" · "}
          <span className="muted small">
            {draft.kind === "guest_invite" ? "Guest Invite" : "Sponsor Pitch"} (Step {draft.step + 1}) · {monthWords(draft.event_month, true)}
          </span>
        </div>
        <span className={STAGE_BADGE[draft.event_stage]} data-testid={`tlc-draft-stage-${draft.id}`}>
          {draft.event_stage}
        </span>
      </div>

      <div className="small" style={{ marginTop: "10px", display: "grid", gap: "4px" }}>
        <div><strong>From:</strong> {draft.from}</div>
        <div><strong>To:</strong> {draft.to}</div>
        <div><strong>Cc:</strong> {draft.cc.length > 0 ? draft.cc.join(", ") : "None"}</div>
        <div><strong>Subject:</strong> {draft.subject}</div>
        <div>
          <strong>Readiness Check:</strong>{" "}
          Global Sending: <span className={globalSendingOn ? "badge badge-ok" : "badge badge-bad"}>{globalSendingOn ? "ON" : "OFF"}</span>{" "}
          NeverBounce: <span className={neverBounceBlocked ? "badge badge-bad" : "badge badge-quiet"}>{draft.neverbounce_result ?? "pending"}</span>{" "}
          Gate: <span className={canApprove ? "badge badge-ok" : "badge badge-gate"}>{canApprove ? "READY" : "BLOCKED"}</span>
        </div>
      </div>

      <div style={{ marginTop: "10px" }}>
        <div className="small muted" style={{ marginBottom: "4px" }}>Verbatim email body:</div>
        <pre
          data-testid={`tlc-draft-body-${draft.id}`}
          style={{
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            margin: 0,
            padding: "12px",
            borderRadius: "6px",
            border: "1px solid var(--wp-line)",
            background: "var(--wp-surface-2)",
            fontFamily: "inherit",
            fontSize: "0.92rem",
            lineHeight: 1.5,
          }}
        >
          {draft.body}
        </pre>
      </div>

      {draft.followupNote && <p className="small muted" style={{ marginTop: "10px" }} data-testid={`tlc-draft-followups-${draft.id}`}>{draft.followupNote}</p>}

      {!canApprove && blockReasons.length > 0 && (
        <div className="notice notice-gate small" style={{ marginTop: "10px" }} data-testid={`tlc-draft-blocked-${draft.id}`}>
          <strong>Approve &amp; Send External Email disabled:</strong> {blockReasons.join(" · ")}
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "12px" }}>
        <button
          type="button"
          className="btn-primary"
          disabled={!canApprove || busy !== null}
          onClick={() => void handleApprove()}
          data-testid={`tlc-draft-approve-${draft.id}`}
        >
          {busy === "approve" ? "Approving…" : "Approve & Send External Email"}
        </button>
        <button
          type="button"
          className="btn-danger"
          disabled={busy !== null}
          onClick={() => void handleKill()}
          data-testid={`tlc-draft-kill-${draft.id}`}
        >
          {busy === "kill" ? "Killing…" : "Kill"}
        </button>
      </div>

      {msg && (
        <p className={msg.kind === "ok" ? "notice notice-ok small" : "notice notice-bad small"} role="status" style={{ marginTop: "10px" }}>
          {msg.text}
        </p>
      )}
    </section>
  );
}

// ── The Research library page ────────────────────────────────────────────────────────────────────

type ResearchShow = "everything" | "pages" | "TREND_STORY" | "BRAND_SPEND" | "TREND" | "REGULATORY";
const RESEARCH_SHOW: ReadonlyArray<{ key: ResearchShow; label: string }> = [
  { key: "everything", label: "Everything" },
  { key: "pages", label: "Research pages" },
  { key: "TREND_STORY", label: "Trend story" },
  { key: "BRAND_SPEND", label: "Brands spending now" },
  { key: "TREND", label: "Trends" },
  { key: "REGULATORY", label: "Regulatory checks" },
];

export function ResearchLibraryPage(): JSX.Element {
  const tlc = useApi<TlcOverview>("/api/tlc", [], { keepOnFailure: true });
  const [show, setShow] = useState<ResearchShow>("everything");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const data = tlc.data;

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (...parts: Array<string | null | undefined>): boolean => {
    const hay = parts.filter(Boolean).join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  const wants = (k: ResearchShow): boolean => show === "everything" || show === k;
  const research = (data?.research ?? []).filter((r) => hit(r.title, r.body, r.topic, r.source_title));
  const links = (data?.research_links ?? []).filter((l) => hit(l.title, l.url));
  const story = research.find((r) => r.kind === "TREND_STORY" && /^Trend story\b/i.test(r.title)) ?? null;
  const storySources = research.filter((r) => r.kind === "TREND_STORY" && r.id !== story?.id);
  const byKind = (k: string) => research.filter((r) => r.kind === k);

  const addLink = async (): Promise<void> => {
    if (title.trim().length < 2 || !/^https:\/\/\S+$/i.test(url.trim())) {
      setMessage("Write a title, and a link that starts with https://");
      return;
    }
    const res = await api<{ detail?: string }>("/api/tlc/research-links", { method: "POST", body: { title: title.trim(), url: url.trim() } });
    if (res.status === 200) {
      setTitle("");
      setUrl("");
      setAdding(false);
      setMessage("Added to Research pages.");
      tlc.reload();
    } else setMessage(res.data?.detail ?? "That did not save. Try again.");
  };

  return (
    <section data-testid="research-library-page">
      <RoomsLinks current="research-library" />
      <p className="muted">What Parker and Wynn draw on. It updates quietly; nobody is emailed about it.</p>
      <div className="form-row">
        <label>
          Show
          <select value={show} onChange={(e) => setShow(e.target.value as ResearchShow)} data-testid="research-show">
            {RESEARCH_SHOW.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </label>
        <label>
          Search
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. fragrance" data-testid="research-search" />
        </label>
      </div>
      {message && <p className="notice" role="status">{message}</p>}
      {tlc.waiting ? (
        <p className="state-empty">Reading the library…</p>
      ) : !data ? (
        <p className="state-empty">The library could not be read just now. Reload the page to try again.</p>
      ) : (
        <>
          {wants("pages") && (
            <section className="card" data-testid="research-pages">
              <div className="rooms-card-head">
                <h3>Research pages</h3>
                <span className="muted small">open in a new tab</span>
              </div>
              {links.length === 0 ? (
                <p className="state-empty">No research page yet. Add one below.</p>
              ) : (
                <ul className="card-list">
                  {links.map((l) => (
                    <li key={l.id} data-testid={`research-link-${l.id}`}>
                      <div className="rooms-card-head">
                        <strong>{l.title}</strong>
                        <a href={l.url} target="_blank" rel="noreferrer noopener">Open →</a>
                      </div>
                      <div className="muted small">Added by {l.added_by} · {dayWords(l.added_at)}</div>
                    </li>
                  ))}
                </ul>
              )}
              {adding ? (
                <div className="form-row" data-testid="research-link-add">
                  <label>
                    Title
                    <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} data-testid="research-link-title" />
                  </label>
                  <label>
                    Link (https://…)
                    <input type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} maxLength={500} data-testid="research-link-url" />
                  </label>
                  <button type="button" onClick={() => void addLink()} data-testid="research-link-save">Add the research link</button>{" "}
                  <button type="button" className="link-button" onClick={() => setAdding(false)}>Cancel, change nothing</button>
                </div>
              ) : (
                <button type="button" className="link-button" onClick={() => setAdding(true)} data-testid="research-link-open">+ Add a research link</button>
              )}
            </section>
          )}

          {wants("TREND_STORY") && (
            <section className="card" data-testid="tlc-research">
              <div className="rooms-card-head">
                <h3>{story ? story.title : "Trend story"}</h3>
                {story && <span className="muted small">{story.found_by} · {dayWords(story.found_at)}</span>}
              </div>
              {!story && storySources.length === 0 ? (
                <p className="state-empty">No trend story yet. Wynn's quarterly research writes one.</p>
              ) : (
                <>
                  {story?.body && <p className="small">{clipWords(story.body, 220)}</p>}
                  <details className="small">
                    <summary>Read it with {storySources.length} source{storySources.length === 1 ? "" : "s"} ▾</summary>
                    {story?.body && <p style={{ whiteSpace: "pre-wrap" }}>{story.body}</p>}
                    <ul className="card-list">
                      {storySources.map((r) => <ResearchItem key={r.id} r={r} />)}
                    </ul>
                  </details>
                </>
              )}
            </section>
          )}

          {(["BRAND_SPEND", "TREND"] as const).map((k) =>
            wants(k) && byKind(k).length > 0 ? (
              <section className="card" key={k} data-testid={`research-${k.toLowerCase()}`}>
                <h3>{k === "BRAND_SPEND" ? "Brands spending now" : "Trends and curiosity"}</h3>
                <ul className="card-list">{byKind(k).map((r) => <ResearchItem key={r.id} r={r} />)}</ul>
              </section>
            ) : null,
          )}

          {wants("REGULATORY") && (
            <section className="card" data-testid="research-regulatory">
              <div className="rooms-card-head">
                <h3>Regulatory checks</h3>
                <span className="muted small">{byKind("REGULATORY").length}{byKind("REGULATORY")[0] ? ` · ${byKind("REGULATORY")[0]!.found_by} · ${dayWords(byKind("REGULATORY")[0]!.found_at)}` : ""}</span>
              </div>
              {byKind("REGULATORY").length === 0 ? (
                <p className="state-empty">No regulatory check yet.</p>
              ) : (
                <ul className="card-list">
                  {byKind("REGULATORY").map((r) => (
                    <li key={r.id}>
                      <details>
                        <summary><strong>{r.topic ?? "A check"}</strong> · Open ▾</summary>
                        <p className="small">{r.title}</p>
                        {r.body && <p className="small muted">{r.body}</p>}
                      </details>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          <HowThisWorksFold page="Research library" testId="research-how">
            <ul className="card-list small">
              <li>Every entry is dated and says what kind it is; facts carry their source.</li>
              <li>Parker and Wynn read the library whenever they build a club, a booking pack or a brand list. Wynn's quarterly research adds the trend story; Parker adds the regulatory checks.</li>
              <li>Research pages are longer write-ups, opened in a new tab. Add one with its title and link; it is kept with who added it and when.</li>
            </ul>
          </HowThisWorksFold>
        </>
      )}
    </section>
  );
}

function ResearchItem({ r }: { r: TlcResearch }): JSX.Element {
  return (
    <li>
      <span className="muted small">{r.kind_label} · {dayWords(r.published_on || r.found_at)} · {r.found_by}</span>
      <div>{r.topic && <strong>{r.topic}: </strong>}{r.title}</div>
      {r.body && <div className="muted small">{r.body}</div>}
      {r.source_url && (
        <div className="small"><a href={r.source_url} target="_blank" rel="noreferrer">{r.source_title || r.source_url.replace(/^https?:\/\//, "").slice(0, 60)}</a></div>
      )}
    </li>
  );
}
