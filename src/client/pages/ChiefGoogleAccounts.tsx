// Copied from: seq23/boss-os src/client/boss/pages/EmployeePage.tsx @ bcd6d75929056b65f89d42b55be8a44162b2cf3b
import { useEffect, useState } from "react";
import { api, useApi } from "../lib/api";

interface Account {
  address: string;
  enabled: boolean;
  disconnecting: boolean;
  /** A mailbox the firm reads itself: nobody connects it, and there is nothing to disconnect. */
  by_firm: boolean;
}

export function ChiefGoogleAccounts({ id, name }: { id: string; name: string }) {
  const path = `/api/workforce/employees/${id}/google-accounts`;
  const { data, loading, status, reload } = useApi<{ accounts: Account[] }>(path);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [disconnect, setDisconnect] = useState<string | null>(null);
  const disabled = busy;

  useEffect(() => {
    const location = new URL(window.location.href);
    const result = location.searchParams.get("chief-google");
    if (location.searchParams.get("chief") !== id || !result) return;
    setNotice(result === "connected" ? "Google account connected." : "Could not connect this account. Try again.");
    location.searchParams.delete("chief-google");
    location.searchParams.delete("chief");
    window.history.replaceState(window.history.state, "", location);
  }, [id]);

  async function change(action: Record<string, unknown>) {
    if (disabled) return;
    setBusy(true);
    setNotice("");
    const response = await api<{ url?: string; detail?: string }>(path, {
      method: "POST", body: action,
    });
    if (response.status === 200 && response.data?.url) {
      window.location.assign(response.data.url);
      return;
    }
    setBusy(false);
    setDisconnect(null);
    setNotice(response.status === 200 ? "Google access updated." : response.data?.detail ?? "Could not update Google access.");
    reload();
  }

  return (
    <section aria-labelledby={`google-accounts-${id}`}>
      <h4 id={`google-accounts-${id}`}>{name}’s Google accounts</h4>
      <p>{name} always reads your West Peek mailbox and the firm’s info mailbox, with nothing to connect. Connecting a Google account adds more: it lets {name} read and change its Gmail, Calendar, Drive, Docs and Sheets: sort,
        label, archive or trash mail, add filters, save plain-text drafts, move events, and make or edit your own files.
        {name} never sends mail from it, never shares or deletes a file for good, and never invites anyone outside the firm.
        It changes only files and events no one outside the firm can see, so it also reads who your calendar is shared with.
        Personal Gmail is included.</p>
      {loading && !data && <p>Loading accounts…</p>}
      {status !== null && status !== 200 && <p>Could not load Google accounts. <button type="button" onClick={reload}>Try again</button></p>}
      {notice && <p role="status">{notice}</p>}
      {data?.accounts.filter((account) => account.by_firm).map((account) => (
        <p key={account.address} style={{ overflowWrap: "anywhere" }}>{account.address} · On · read through West Peek itself, no sign-in needed</p>
      ))}
      {data?.accounts.filter((account) => !account.by_firm).map((account) => (
        <div className="form-row" key={account.address}>
          <p style={{ overflowWrap: "anywhere" }}>{account.address} · {account.disconnecting ? "Revocation pending" : account.enabled ? "On" : "Off"}</p>
          <button type="button" role="switch" aria-checked={account.enabled} aria-label={`Access to ${account.address}`}
            disabled={disabled || account.disconnecting}
            onClick={() => void change({ operation: "switch", address: account.address, enabled: !account.enabled })}>
            {account.enabled ? "Turn off" : "Turn on"}
          </button>
          {disconnect === account.address ? (
            <>
              <button type="button" className="btn-danger" disabled={disabled}
                onClick={() => void change({ operation: "disconnect", address: account.address, confirm: true })}>Confirm disconnect</button>
              <button type="button" disabled={busy} onClick={() => setDisconnect(null)}>Cancel</button>
            </>
          ) : (
            <button type="button" disabled={disabled} onClick={() => setDisconnect(account.address)}>
              {account.disconnecting ? "Retry disconnect" : "Disconnect"}
            </button>
          )}
        </div>
      ))}
      <button type="button" disabled={disabled} onClick={() => void change({ operation: "connect" })}>Connect a Google account</button>
    </section>
  );
}
