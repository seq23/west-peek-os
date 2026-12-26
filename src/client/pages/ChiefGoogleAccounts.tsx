// Copied from: seq23/boss-os src/client/boss/pages/EmployeePage.tsx @ bcd6d75929056b65f89d42b55be8a44162b2cf3b
import { useEffect, useState } from "react";
import type { Cover } from "../../worker/services/chiefAccounts";
import type { ChiefSwitch } from "../../worker/services/chiefReplies";
import { api, useApi } from "../lib/api";

interface Account {
  address: string;
  enabled: boolean;
  disconnecting: boolean;
  by_firm: boolean;
  covers: readonly Cover[];
}

const coverage: Record<Cover, string> = {
  read: "Read mail",
  draft: "Draft mail",
  send_replies: "Send replies from your address",
  calendar: "Manage calendar",
  sort: "Sort mail",
  filters: "Manage Gmail filters",
  drive: "Work in Drive, Docs and Sheets",
};

type Switches = Record<ChiefSwitch, boolean>;
const inboxSwitches = [
  { key: "auto_send", label: "Auto-send replies", description: "Send eligible replies and new emails once the checks pass. The first of each kind, LPs and brokerage mail still require approval, and money or lock-ins need both partners." },
  { key: "watch", label: "Daytime inbox watch", description: "Check for new mail every 30 minutes, 8 AM to 8 PM Central, to sort it and draft replies." },
] as const;

export function ChiefGoogleAccounts({ id, name }: { id: string; name: string }) {
  const path = `/api/workforce/employees/${id}/google-accounts`;
  const { data, loading, status, reload } = useApi<{ accounts: Account[] }>(path);
  const settingsPath = `/api/workforce/employees/${id}/chief-settings`;
  const settings = useApi<{ switches: Switches }>(settingsPath);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [disconnect, setDisconnect] = useState<string | null>(null);
  const switches = settings.data?.switches;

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
    if (busy) return;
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

  async function changeSetting(key: ChiefSwitch, enabled: boolean) {
    if (busy || settings.loading) return;
    setBusy(true);
    setNotice("");
    const response = await api<{ switches?: Switches; detail?: string }>(settingsPath, {
      method: "POST", body: { key, enabled },
    });
    setBusy(false);
    settings.reload();
    const saved = response.status === 200 && response.data?.switches?.[key] === enabled;
    setNotice(saved
      ? key === "reminders_off" ? enabled ? "Reminders stopped." : "Reminders resumed." : "Inbox settings updated."
      : response.data?.detail ?? "Could not update inbox settings.");
  }

  return (
    <section aria-labelledby={`google-accounts-${id}`}>
      <h4 id={`google-accounts-${id}`}>{name}’s Google accounts</h4>
      {loading && !data && <p>Loading accounts…</p>}
      {status !== null && status !== 200 && <p>Could not load Google accounts. <button type="button" onClick={reload}>Try again</button></p>}
      {notice && <p role="status">{notice}</p>}
      {data?.accounts.length === 0 && <p>No Google accounts are available.</p>}
      {data?.accounts.filter((account) => account.by_firm).map((account) => (
        <div key={account.address}>
          <p style={{ overflowWrap: "anywhere" }}><strong>{account.address}</strong> · West Peek Workspace access</p>
          <p>{account.covers.map((cover) => coverage[cover]).join(" · ")}</p>
          {account.covers.includes("send_replies") && !account.covers.includes("sort") && (
            <p>Connect your West Peek Google account to enable mail sorting and filters.</p>
          )}
        </div>
      ))}
      {data?.accounts.filter((account) => !account.by_firm).map((account) => (
        <div key={account.address}>
          <p style={{ overflowWrap: "anywhere" }}><strong>{account.address}</strong> · {account.disconnecting ? "Revocation pending" : account.enabled ? "Google connection on" : "Google connection off"}</p>
          {account.enabled && !account.disconnecting && <p>{account.covers.map((cover) => coverage[cover]).join(" · ")}</p>}
          <div className="form-row">
            <button type="button" role="switch" aria-checked={account.enabled} aria-label={`Access to ${account.address}`}
              disabled={busy || account.disconnecting}
              onClick={() => void change({ operation: "switch", address: account.address, enabled: !account.enabled })}>
              {account.enabled ? "Turn off" : "Turn on"}
            </button>
            {disconnect === account.address ? (
              <>
                <button type="button" className="btn-danger" disabled={busy}
                  onClick={() => void change({ operation: "disconnect", address: account.address, confirm: true })}>Confirm disconnect</button>
                <button type="button" disabled={busy} onClick={() => setDisconnect(null)}>Cancel</button>
              </>
            ) : (
              <button type="button" disabled={busy} onClick={() => setDisconnect(account.address)}>
                {account.disconnecting ? "Retry disconnect" : "Disconnect"}
              </button>
            )}
          </div>
        </div>
      ))}
      <button type="button" disabled={busy} onClick={() => void change({ operation: "connect" })}>Connect a Google account</button>
      <h4>Inbox settings</h4>
      {settings.loading && !switches && <p>Loading inbox settings…</p>}
      {settings.status !== null && settings.status !== 200 && <p>Could not load inbox settings. <button type="button" onClick={settings.reload}>Try again</button></p>}
      {switches && (
        <>
          {inboxSwitches.map(({ key, label, description }) => (
            <div key={key}>
              <p id={`${id}-${key}`}>{description}</p>
              <button type="button" role="switch" aria-checked={switches[key]} aria-label={label} aria-describedby={`${id}-${key}`}
                disabled={busy || settings.loading} onClick={() => void changeSetting(key, !switches[key])}>
                {label} · {switches[key] ? "On" : "Off"}
              </button>
            </div>
          ))}
          <p id={`${id}-reminders`}>Stop reminders and follow-ups while keeping access for requests you make.</p>
          <button type="button" role="switch" aria-checked={!switches.reminders_off} aria-label="Reminders" aria-describedby={`${id}-reminders`}
            disabled={busy || settings.loading} onClick={() => void changeSetting("reminders_off", !switches.reminders_off)}>
            {switches.reminders_off ? "Resume reminders" : "Stop reminders"}
          </button>
        </>
      )}
    </section>
  );
}
