/**
 * What a model answers in each structured shape (`runAi`'s `output`), for tests that stand in for a lane or a reader.
 * Each builder fills the fields a test does not care about with the empty answer, so a fixture says only what matters.
 */
type Decision = {
  kind: "approve" | "change" | "question" | "stop" | "nothing";
  property?: string | null;
  handOffTo?: string | null;
  planApproved?: boolean | null;
  holds?: string[];
  takeBack?: boolean | null;
  cc?: string[];
  backBy?: string | null;
  deadline?: { words: string; local: string } | null;
  handOffAnswer?: "yes" | "no" | "unsure" | null;
};

export function firstRead(o: {
  could_read?: boolean;
  none?: boolean;
  asks?: string[];
  holds?: string[];
  questions?: string[];
  unclear?: Array<{ words: string; missing: string }>;
  files?: Array<{ filename: string; purpose: string }>;
  next?: string | null;
  decision?: Decision | null;
  /** The chief's reading of what he meant (askReading.ts); left out, the reader gave none. */
  privacy?: string | null;
  live?: "go_live" | "preview_only" | "unstated";
} = {}): string {
  const d = o.decision;
  return JSON.stringify({
    could_read: o.could_read ?? true,
    none: o.none ?? false,
    asks: o.asks ?? [],
    holds: o.holds ?? [],
    questions: o.questions ?? [],
    unclear: o.unclear ?? [],
    files: o.files ?? [],
    next: o.next ?? null,
    ...(o.privacy !== undefined ? { privacy: o.privacy, live: o.live ?? "unstated" } : {}),
    decision: d ? { property: null, handOffTo: null, planApproved: null, holds: [], takeBack: null, cc: [], backBy: null, deadline: null, handOffAnswer: null, ...d } : null,
  });
}

export function replyIntent(o: {
  could_read?: boolean;
  intent?: "CONTINUE" | "FIX" | "QUESTION" | "STOP" | "NOTHING";
  approval?: "APPROVED" | "PREVIEW" | "PUBLISH" | "FORCED" | "NONE";
  door?: "ANSWER" | "BUILD" | "ROUTE";
  seat?: string | null;
  buildIn?: "OS" | "EXISTING" | "NEW" | null;
  changes?: string | null;
  question?: string | null;
  reason?: string;
  sites?: string[];
  websiteJob?: string;
} = {}): string {
  return JSON.stringify({ could_read: true, intent: "CONTINUE", approval: "NONE", door: "ANSWER", seat: null, buildIn: null, changes: null, question: null, reason: "test", ...o });
}

export function questionAnswer(o: { confident: boolean; answer?: string | null; reason?: string; asks_where_it_stands?: boolean }): string {
  return JSON.stringify({ answer: null, reason: "test", asks_where_it_stands: false, ...o });
}

export function banterReply(o: { reply: boolean; line?: string | null }): string {
  return JSON.stringify({ line: null, ...o });
}

export function askMarks(marks: Array<{ number: number; status: "DONE" | "IN_PROGRESS" | "NOT_DONE"; why: string }>): string {
  return JSON.stringify({ marks });
}

/** The one read of an inbound reply (`shared/intake/inboundRead.ts`), with every field a test does not set left empty. */
export function inboundRead(o: Record<string, unknown> = {}): string {
  return JSON.stringify({
    sender_kind: "person", asks: [], redirect_to: null, redirect_kind: "none", inbox_unread: false, wants_stop: false, declines: false, we_owe: "none", summary: "test",
    nothing_owed: "no_ask", intent: "none", answer: "not_an_answer", items: [], all_items: "none", deadline: null, ...o,
  });
}
