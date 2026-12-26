/**
 * The emergency Claude key switch on Settings, for the developer only (her ask, 26 Dec 2026). The server answers
 * anyone else with a 404. A switch it could not read says so, and offers only "off": never "on" over an unknown.
 */
import { useEffect, useState } from "react";
import { api, useApi } from "../lib/api";

export interface EmergencyKeyView {
  state: "on" | "off" | "unknown";
  until: number | null;
  spentCents: number | null;
  now: number;
  last: { turnedOnAt: number; until: number; endedAt: number | null; endReason: string | null; spentCents: number | null } | null;
}

const PATH = "/api/developer/emergency-key";
const money = (cents: number | null) => (cents === null ? "not read" : `$${(cents / 100).toFixed(2)}`);
const at = (ms: number) =>
  new Date(ms).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function timeLeft(ms: number): string {
  const minutes = Math.max(0, Math.ceil(ms / 60_000));
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function EmergencyKeyCard() {
  const { data, loading, reload } = useApi<EmergencyKeyView>(PATH, []);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [skew, setSkew] = useState(0);
  const [clock, setClock] = useState(() => Date.now());

  useEffect(() => {
    if (data) setSkew(data.now - Date.now());
  }, [data]);
  const on = data?.state === "on" && data.until !== null;
  useEffect(() => {
    if (!on) return;
    const tick = setInterval(() => setClock(Date.now()), 15_000);
    // The end and the spend are re-read once a minute, so a switch that turned itself off shows off.
    const refresh = setInterval(reload, 60_000);
    return () => {
      clearInterval(tick);
      clearInterval(refresh);
    };
  }, [on, reload]);

  async function flip(next: boolean) {
    setBusy(true);
    setProblem("");
    const res = await api<{ detail?: string }>(PATH, { method: "POST", body: { on: next } });
    if (res.status !== 200) {
      setProblem(res.data?.detail ?? "West Peek OS did not answer, so it is not known whether the switch changed.");
    }
    reload();
    setBusy(false);
  }

  if (loading && !data) return null;
  const state = data?.state ?? "unknown";
  return (
    <section className="card" data-testid="emergency-key-card">
      <h3>Emergency Claude key</h3>
      <p className="wc-quiet">
        Lets West Peek OS use your own Claude key when West Peek's Claude is out. West Peek's is still asked first. It
        turns itself off after 24 hours. Only you see this.
      </p>
      <p className="wc-quiet" data-testid="emergency-key-not-yet">
        Wren, Walker and first reads do not use your key yet, even while this is on.
      </p>
      <p data-testid="emergency-key-state" role="status">
        {state === "unknown" && "Could not read the switch, so it is not known whether it is on."}
        {state === "off" && "Off. Your key is not used."}
        {state === "on" && data?.until != null && (
          <>
            <strong>On.</strong> Turns itself off {at(data.until)} (in {timeLeft(data.until - Math.max(data.now, clock + skew))}). Spent on
            your key so far: {money(data.spentCents)}.
          </>
        )}
      </p>
      {problem && (
        <p className="notice notice-bad small" role="alert" data-testid="emergency-key-problem">
          {problem}
        </p>
      )}
      {state === "off" ? (
        <button type="button" className="btn-strong" disabled={busy} onClick={() => void flip(true)} data-testid="emergency-key-on">
          {busy ? "Turning on" : "Turn on for 24 hours"}
        </button>
      ) : (
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => void flip(false)} data-testid="emergency-key-off">
          {busy ? "Turning off" : "Turn it off now"}
        </button>
      )}
      {data?.last?.endedAt != null && (
        <p className="wc-quiet" data-testid="emergency-key-last">
          Last time: {at(data.last.turnedOnAt)} to {at(data.last.endedAt)},{" "}
          {data.last.endReason === "expired" ? "turned itself off" : "switched off"}, spend on your key{" "}
          {money(data.last.spentCents)}.
        </p>
      )}
    </section>
  );
}
