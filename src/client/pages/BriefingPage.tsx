import { useEffect, type ReactNode } from "react";
import { useApi } from "../lib/api";
import { MarkdownDocument } from "../components/MarkdownDocument";

/**
 * A weekly or topic briefing a chief wrote on a partner's request, opened from the one button in the email.
 * Private: the Worker answers 404 to anyone but the partner it was written for, and this page says only
 * "not found" then. A request still being written shows its stage; a failed one shows the named reason.
 * Phone first: one column, the headline and the one thing to say before anything else.
 */
export interface BriefingView {
  id: string; kind: "weekly" | "topic"; topic: string | null; status: "RESEARCHING" | "WRITING" | "READY" | "FAILED";
  chief: string; headline: string | null; one_thing: string | null; body_md: string | null; fail_reason: string | null;
  window: { start: string; end: string }; created_at: string; finished_at: string | null; deadline_at: string;
}

const POLL_MS = 20_000;
const dayWords = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export function BriefingPage({ id, onBack }: { id: string | null; onBack: () => void }) {
  const { data, status, loading, reload } = useApi<BriefingView>(id ? `/api/briefing-requests/${id}` : null, [id]);
  const open = data !== null && (data.status === "RESEARCHING" || data.status === "WRITING");
  useEffect(() => {
    if (!open) return undefined;
    const timer = window.setInterval(reload, POLL_MS);
    return () => window.clearInterval(timer);
  }, [open, reload]);

  const back = <button type="button" className="briefing-back" onClick={onBack}>Back to Home</button>;
  if (!id || status === 404) {
    return <section className="briefing-page"><p className="briefing-note">That briefing is not here. Open it from the link in the email it came in.</p>{back}</section>;
  }
  if (loading && !data) return <section className="briefing-page" aria-busy="true"><p className="briefing-note">Opening your briefing...</p></section>;
  if (!data) return <section className="briefing-page"><p className="briefing-note">The briefing could not be loaded just now. Try again in a minute.</p>{back}</section>;

  return <BriefingContent data={data} back={back} />;
}

/** What one briefing looks like in each state; pure, so the three states are testable without a browser. */
export function BriefingContent({ data, back }: { data: BriefingView; back: ReactNode }) {
  const what = data.kind === "weekly" ? "Weekly briefing" : `Briefing: ${data.topic ?? "your topic"}`;
  return (
    <section className="briefing-page" aria-label={what}>
      <p className="briefing-kicker">{what} · {data.chief} · {dayWords(data.window.end)}</p>
      {data.status === "READY" && data.body_md ? (
        <>
          <h1 className="briefing-title">{data.headline}</h1>
          {data.one_thing && <p className="briefing-one-thing"><strong>The one thing to say: </strong>{data.one_thing}</p>}
          <div className="briefing-body"><MarkdownDocument source={data.body_md} testId="briefing-body" /></div>
        </>
      ) : data.status === "FAILED" ? (
        <>
          <h1 className="briefing-title">This briefing could not be written</h1>
          <p className="briefing-note" role="alert">{data.fail_reason ?? "It stopped without saying why."} Nothing was sent to anyone. Ask {data.chief} again when you are ready.</p>
        </>
      ) : (
        <>
          <h1 className="briefing-title">{data.chief} is still on it</h1>
          <p className="briefing-note" role="status">{data.status === "WRITING" ? "The sources are read; it is being written and checked." : "Reading the sources now."} You will get an email with a link the moment it is ready, or a note saying what stopped it.</p>
        </>
      )}
      {back}
    </section>
  );
}
