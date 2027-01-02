import { useStaleAt } from "../lib/api";

/**
 * The one quiet line for a screen that is showing an earlier read because the newest one failed (1 Jan 2027). Drawn
 * once by each of the three shells (the app, the room window, the Meet panel); every `useApi` read that keeps its
 * screen (`keepOnFailure`) counts, and it names the oldest one that is behind. It does not say "reload": reloading
 * with no connection would lose whatever is half typed.
 */
export function StaleLine(): JSX.Element | null {
  const readAt = useStaleAt();
  if (readAt === null) return null;
  const at = new Date(readAt);
  const clock = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  // A tab left open overnight: a bare clock time would read as today's.
  const day = at.toDateString() === new Date().toDateString() ? "" : ` on ${at.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}`;
  return (
    <p className="muted small stale-line" data-testid="stale-line" role="status">
      Could not refresh. Showing what was read at {clock}{day}.
    </p>
  );
}
