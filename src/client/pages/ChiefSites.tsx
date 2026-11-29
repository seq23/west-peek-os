// The sites a chief may use (her yes, 28 Nov 2026: "some way for me to add and remove sites at my leisure").
// Server rules: src/worker/services/chiefSites.ts. The browser that obeys them: scripts/chiefs/browser.mjs.
import { useState } from "react";
import { api, useApi } from "../lib/api";

type Mode = "READ" | "ACT" | "ASK";
interface Site { origin: string; mode: Mode; private: boolean; last_used_at: string | null }
interface SignIn { origin: string; status: "PENDING" | "OPENED" | "FAILED"; detail: string | null; created_at: string }
interface Sites { sites: Site[]; sign_ins: SignIn[]; may_sign_in: boolean; typed_yes: boolean }

const MODE_LABEL: Record<Mode, string> = { READ: "Read only", ACT: "Act", ASK: "Ask me first" };

function when(iso: string | null): string {
  if (!iso) return "never used";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "never used" : `last used ${date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`;
}

export function ChiefSites({ id, name, partner }: { id: string; name: string; partner: string }) {
  const path = `/api/workforce/employees/${id}/sites`;
  const { data, loading, status, reload } = useApi<Sites>(path);
  const [origin, setOrigin] = useState("");
  const [mode, setMode] = useState<Mode>("READ");
  const [isPrivate, setPrivate] = useState(false);
  const [consent, setConsent] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const typedYes = data?.typed_yes === true;
  const disabled = busy || (typedYes && consent !== "yes");

  async function change(body: Record<string, unknown>) {
    if (disabled) return;
    setBusy(true);
    setNotice("");
    const response = await api<{ detail?: string }>(path, { method: "POST", body: { ...body, ...(typedYes ? { consent } : {}) } });
    setBusy(false);
    setConsent("");
    setRemoving(null);
    if (response.status === 200 && body.operation === "add") { setOrigin(""); setMode("READ"); setPrivate(false); }
    setNotice(response.data?.detail ?? (response.status === 200 ? "Sites updated." : "Could not update the sites."));
    reload();
  }

  const latest = (site: string) => data?.sign_ins.find((row) => row.origin === site);

  return (
    <section aria-labelledby={`sites-${id}`}>
      <h4 id={`sites-${id}`}>{name}’s sites</h4>
      <p>{name} opens only the sites listed here, in {name}’s own browser on the Mac. Links, redirects and embedded pages
        that lead off the list are blocked, downloads are refused, {name} never types a password and paying is never done.</p>
      <ul className="small">
        <li><strong>Read only</strong>: {name} reads.</li>
        <li><strong>Act</strong>: {name} works inside the site, but sending, posting, deleting, accepting terms and changing
          account settings each wait for your one tap by email.</li>
        <li><strong>Ask me first</strong>: every action waits for your tap.</li>
        <li><strong>Private</strong>: for LP or deal pages; the text is read only by Claude or Codex.</li>
      </ul>
      {typedYes && <label htmlFor={`sites-yes-${id}`}>Type yes for each change
        <input id={`sites-yes-${id}`} value={consent} onChange={(event) => setConsent(event.target.value)} maxLength={3} autoComplete="off" />
      </label>}
      {loading && !data && <p>Loading sites…</p>}
      {status !== null && status !== 200 && <p>Could not load the sites. <button type="button" onClick={reload}>Try again</button></p>}
      {notice && <p role="status">{notice}</p>}
      {data && data.sites.length === 0 && <p className="muted">No sites yet. {name} can browse nothing until you add one.</p>}
      {!!data?.sites.length && <ul className="card-list" aria-label={`${name}’s listed sites`}>
      {data.sites.map((site) => {
        const signIn = latest(site.origin);
        return (
          <li className="form-row" key={site.origin} data-testid="chief-site">
            <p style={{ overflowWrap: "anywhere", flexBasis: "100%" }}>
              <strong>{site.origin}</strong>{site.private ? " · private" : ""} · {when(site.last_used_at)}
              {signIn && <span className="muted small"> · sign-in {signIn.status === "PENDING" ? "waiting for the Mac" : signIn.status === "OPENED" ? "window opened" : `failed: ${signIn.detail ?? "unknown"}`}</span>}
            </p>
            <label>Mode
              <select value={site.mode} disabled={disabled} onChange={(event) => void change({ operation: "mode", origin: site.origin, mode: event.target.value })}>
                {(Object.keys(MODE_LABEL) as Mode[]).map((key) => <option key={key} value={key}>{MODE_LABEL[key]}</option>)}
              </select>
            </label>
            <label><input type="checkbox" checked={site.private} disabled={disabled}
              onChange={(event) => void change({ operation: "private", origin: site.origin, private: event.target.checked })} /> Private</label>
            {data.may_sign_in
              ? <button type="button" disabled={disabled} onClick={() => void change({ operation: "sign_in", origin: site.origin })}>Sign in</button>
              : <span className="muted small">{partner} signs {name} in</span>}
            {removing === site.origin ? (
              <>
                <button type="button" className="btn-danger" disabled={disabled} onClick={() => void change({ operation: "remove", origin: site.origin })}>Confirm remove</button>
                <button type="button" disabled={busy} onClick={() => setRemoving(null)}>Cancel</button>
              </>
            ) : <button type="button" disabled={disabled} onClick={() => setRemoving(site.origin)}>Remove</button>}
          </li>
        );
      })}
      </ul>}
      <form className="form-row" style={{ borderTop: "1px solid var(--wp-line)", paddingTop: "var(--space-md)" }} onSubmit={(event) => { event.preventDefault(); void change({ operation: "add", origin, mode, private: isPrivate }); }}>
        <label htmlFor={`site-origin-${id}`} style={{ flexBasis: "100%" }}>Add a site
          <input id={`site-origin-${id}`} value={origin} onChange={(event) => setOrigin(event.target.value)} placeholder="https://example.com"
            inputMode="url" autoComplete="off" maxLength={300} required style={{ width: "100%" }} />
        </label>
        <label>Mode
          <select value={mode} onChange={(event) => setMode(event.target.value as Mode)}>
            {(Object.keys(MODE_LABEL) as Mode[]).map((key) => <option key={key} value={key}>{MODE_LABEL[key]}</option>)}
          </select>
        </label>
        <label><input type="checkbox" checked={isPrivate} onChange={(event) => setPrivate(event.target.checked)} /> Private</label>
        <button type="submit" disabled={disabled || !origin.trim()}>Add site</button>
      </form>
      <p className="muted small">Removing a site blocks it at {name}’s next page request. The sign-in stays saved in {name}’s
        browser until you sign out there.</p>
    </section>
  );
}
