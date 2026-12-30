/**
 * THE ENVIRONMENT A MODEL CHILD RUNS IN — HER SEAT, NEVER A KEY, AND NOTHING FROM THE VAULT.
 *
 * ONE function, `claudeChildEnv`, used by every place a Mac script starts a model (`claude` for
 * Porter's jobs, `claude`/`codex` for the subscription seats). Until 23 Sep 2026 each of those two
 * files kept its own copy of a hand-written strip list, and both failed open.
 *
 * 21 Sep 2026 — HER SEAT: `claude -p` prefers an API key in its environment over the subscription
 * login, so every ANTHROPIC_* and CLAUDE_* auth variable is removed wherever it came from.
 *
 * 23 Sep 2026 — NOTHING FROM THE VAULT: the claimers run under `vault.mjs run --`, which injects
 * every vaulted secret (Cloudflare token, Resend key, KDP and IMAP passwords, Access secrets, provider
 * keys), and the model inherited all of them. Now every name the vault injected is removed too. The
 * names come from the vault itself, never from a list here: `vault.mjs run` records the names it
 * injected in VAULT_INJECTED_VAR (names only, never a value), and the vault's own manifest and alias
 * map are read as well, so a claimer started by an older `vault.mjs` still strips them and a key
 * vaulted tomorrow is stripped tomorrow. The ordinary environment is untouched: PATH, HOME,
 * SSH_AUTH_SOCK, and the Keychain logins the model pushes and opens PRs with (gh via keyring, git
 * via osxkeychain) — nothing it needs lives in the vault.
 *
 * Whatever the SCRIPT does on the model's behalf (Drive fetch, ~/bin/land, the deploy, Pages config,
 * the claimer's own calls to the Worker) runs in the script's process with its full environment.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const VAULT_INJECTED_VAR = "WP_OS_VAULT_INJECTED";
const MANIFEST = join(homedir(), ".west-peek-os", "vault", "manifest.json");
const MAPPING = fileURLToPath(new URL("../vault/cloudflare-mapping.json", import.meta.url));

/**
 * A one-line key without the line ending a paste leaves on it. 29 Dec 2026: Boss OS's Claude sign-in was saved with a
 * trailing "\r" and every job on that plan was refused. A key of several lines (a PEM) is left exactly as it is.
 */
export function cleanKey(value) {
  if (typeof value !== "string") return value;
  const bare = value.replace(/[\r\n]+$/, "");
  return /[\r\n]/.test(bare) ? value : bare;
}

/** The environment `vault.mjs run` gives its child: the secrets, and the list of their NAMES. */
export function vaultRunEnv(base, injected) {
  return { ...base, ...injected, [VAULT_INJECTED_VAR]: Object.keys(injected).sort().join(",") };
}

/** Every name the vault injects, from its own manifest (names only) and alias map. Empty if there is no vault. */
export function vaultNames(manifestPath = MANIFEST, mappingPath = MAPPING) {
  const names = new Set();
  try {
    if (existsSync(manifestPath)) for (const n of JSON.parse(readFileSync(manifestPath, "utf8")).keyNames ?? []) names.add(String(n));
  } catch {
    /* an unreadable manifest adds nothing; the run's own record still applies */
  }
  try {
    for (const [alias, target] of Object.entries(JSON.parse(readFileSync(mappingPath, "utf8")).secret_aliases ?? {})) if (names.has(target)) names.add(alias);
  } catch {
    /* no alias map: nothing to alias */
  }
  return names;
}

/**
 * `base` without any vault-injected name and without any ANTHROPIC_* / CLAUDE_* auth, plus REPLY_CHECK_HARD_ONLY=1
 * (below). `onStripped` is told the NAMES removed (never a value), so the job log says what the model was not given.
 */
export function claudeChildEnv(base, onStripped, known = vaultNames()) {
  const vaulted = new Set([...known, ...String(base?.[VAULT_INJECTED_VAR] ?? "").split(",").filter(Boolean)]);
  const out = {};
  const stripped = [];
  for (const [k, v] of Object.entries(base ?? {})) {
    if (k === VAULT_INJECTED_VAR) continue;
    // 9 Dec 2026: the WP_-prefixed West Peek credentials too, even when no vault record names them.
    if (vaulted.has(k) || /^(?:WP_)?ANTHROPIC_/i.test(k) || /^(?:WP_)?CLAUDE_(API|AUTH|CODE_OAUTH|CODE_USE|CODE_API|OAUTH|TOKEN)/i.test(k)) {
      stripped.push(k);
      continue;
    }
    out[k] = v;
  }
  /*
   * A MACHINE JOB'S ANSWER IS PARSED BY ITS CALLER, NEVER READ BY HER (20 Dec 2026, wc_3dcb44f1). Every `claude` and
   * `codex` on this Mac loads her personal Stop hook (~/bin/reply-check.mjs), whose soft checks send a reply back until
   * its last line is her sign-off, and then ask for "only the one or two lines that fix it". A seat's JSON answer was
   * sent back, the model answered with the sign-off alone, the sign-off is stripped (stripSignOff), and every seat run
   * came back "exited 0 with no answer": Claude and Codex both, so Scooter's reply on a finished Top Barz card was read
   * by keywords and his voter-list ask was dropped. REPLY_CHECK_HARD_ONLY=1 is that hook's own switch for model jobs
   * (her ai-run sets it on every model it starts): the soft checks are off, the hard LIVE_CLAIM check still holds.
   */
  out.REPLY_CHECK_HARD_ONLY = "1";
  onStripped?.(stripped.sort());
  return out;
}

/**
 * 9 Dec 2026 — WEST PEEK'S OWN PLAN, NOT WHOEVER IS SIGNED IN (her words 9 Dec: "tie each system to its
 * own account so the sign-in stops deciding ... West Peek OS on a West Peek plan token"). A `claude` CLI
 * child gets `claudeChildEnv` plus exactly ONE credential: the West Peek plan token (vault
 * WP_CLAUDE_CODE_OAUTH_TOKEN, made with `claude setup-token` on info@westpeek.ventures) as
 * CLAUDE_CODE_OAUTH_TOKEN. The token is read from `tokenSource` (default `base`) so a caller that
 * narrows `base` first still passes it. Codex children never use this: they get `claudeChildEnv` alone.
 *
 * NO TOKEN, NO RUN (her words 9 Dec 2026: "the work needs to all flow via the info@westpeek usage"). Until
 * then a missing token fell back to the Mac's own login (seq.taylor), a silent bill to the wrong account.
 * Now it throws `SeatTokenMissing` (code WP_SEAT_TOKEN_MISSING) before any child starts; every caller
 * turns it into a named failure it reports, never a run on the Mac login.
 */
export const SEAT_TOKEN_VAR = "WP_CLAUDE_CODE_OAUTH_TOKEN";
export const SEAT_TOKEN_MISSING = "WP_SEAT_TOKEN_MISSING";
export const SEAT_TOKEN_MISSING_WHY = `${SEAT_TOKEN_MISSING}: ${SEAT_TOKEN_VAR} is not in this process's environment, so no claude run starts (it would bill this Mac's own login, not info@westpeek). Vault it (npm run vault:set ${SEAT_TOKEN_VAR}) and restart the job.`;

/** The named stop a caller reports. `code` is WP_SEAT_TOKEN_MISSING. */
export class SeatTokenMissing extends Error {
  constructor() {
    super(SEAT_TOKEN_MISSING_WHY);
    this.name = "SeatTokenMissing";
    this.code = SEAT_TOKEN_MISSING;
  }
}

/** True when `source` carries West Peek's plan token (non-blank). Names only, never the value. */
export function seatTokenPresent(source = process.env) {
  const token = source?.[SEAT_TOKEN_VAR];
  return typeof token === "string" && token.trim().length > 0;
}

export function claudeSeatEnv(base, onStripped, known = vaultNames(), tokenSource = base) {
  if (!seatTokenPresent(tokenSource)) throw new SeatTokenMissing();
  const out = claudeChildEnv(base, onStripped, known);
  out.CLAUDE_CODE_OAUTH_TOKEN = tokenSource[SEAT_TOKEN_VAR].trim();
  return out;
}

/**
 * THE CHIEFS' LAST LANE (her ruling 14 Dec 2026: "... openrouter claude api"): a `claude` child on West Peek's own API
 * key (info@, WP_ANTHROPIC_API_KEY), never her personal key and never the Mac's login. The same strip as every child,
 * then that one key. Its caller must cap the run (`--max-budget-usd`); validate:duty-executor checks it does.
 * Returns null when the key is not in `tokenSource`, so the caller reports a named failure instead of starting.
 */
export const API_KEY_VAR = "WP_ANTHROPIC_API_KEY";
export function claudeApiEnv(base, onStripped, known = vaultNames(), tokenSource = base) {
  const key = String(tokenSource?.[API_KEY_VAR] ?? "").trim();
  if (!key) return null;
  const out = claudeChildEnv(base, onStripped, known);
  out.ANTHROPIC_API_KEY = key;
  return out;
}

/** Which account a `claude` child bills, for the run's log line. Names the account, never the value. */
export function seatAccountNote(env) {
  return env?.CLAUDE_CODE_OAUTH_TOKEN ? "claude seat account: West Peek plan token (WP_CLAUDE_CODE_OAUTH_TOKEN, info@westpeek)" : `claude seat account: none (${SEAT_TOKEN_MISSING})`;
}

/** One line for a job log or a failure reason: which names the model was not given. Names only. */
export function strippedNote(names) {
  return names.length ? `withheld from the model's environment (vault / API auth, by design): ${names.join(", ")}` : "nothing was withheld from the model's environment";
}

// ── The vault is checked first (0253; owner, 6 Oct 2026: "we have many api keys in the vault and any
// job should always check the vault first") ────────────────────────────────────────────────────────

/** The vendor a secret name belongs to: its first token ("RESEND_API_KEY" → "RESEND"). Empty for a bare word. */
export function vendorPrefixOf(name) {
  const m = /^([A-Z][A-Z0-9]*)_/.exec(String(name ?? "").trim());
  return m ? m[1] : "";
}

/**
 * LOOK THE VAULT UP BY NAME, THEN BY VENDOR — names only, never a value. `wanted` is what the repo's
 * RUNBOOK lists under `## Secrets` (or what its source reads as `env.X`); every exact name present is
 * `found`; for each wanted name that is absent, any vault entry sharing its vendor prefix is offered
 * under `by_vendor` (a repo wanting GIPHY_KEY gets the vault's GIPHY_API_KEY); what is left is
 * `missing`. `searched` records every name and prefix looked for, so a report that names a missing
 * secret can prove the vault was checked.
 */
export function vaultLookup(wanted, names = vaultNames()) {
  const have = new Set([...names]);
  const want = [...new Set((Array.isArray(wanted) ? wanted : []).map((n) => String(n).trim()).filter((n) => /^[A-Z][A-Z0-9_]{2,}$/.test(n)))];
  const found = want.filter((n) => have.has(n));
  const by_vendor = {};
  const missing = [];
  const searched = [...want];
  for (const n of want) {
    if (have.has(n)) continue;
    const vendor = vendorPrefixOf(n);
    if (vendor) {
      searched.push(`${vendor}_*`);
      const matches = [...have].filter((h) => h.startsWith(`${vendor}_`)).sort();
      if (matches.length) {
        by_vendor[n] = matches;
        continue;
      }
    }
    missing.push(n);
  }
  // Everything the job may inject: the exact names, plus every vendor match.
  const allowed = [...new Set([...found, ...Object.values(by_vendor).flat()])].sort();
  return { searched: [...new Set(searched)], found, by_vendor, missing, allowed };
}

/**
 * THE ENVIRONMENT A REPO'S OWN SCRIPT RUNS IN (0253): the model's environment (no vault names, no
 * API auth) plus exactly the vault names the registry allows for that repo, copied from the
 * script's own vault-injected environment. A name not in `allowed` is never passed, whatever the
 * script asks for; a name allowed but absent from the vault is simply absent.
 */
export function envForRepoRun(base, allowed, known = vaultNames()) {
  const out = claudeChildEnv(base, undefined, known);
  for (const name of allowed ?? []) {
    if (typeof base?.[name] === "string" && !/^ANTHROPIC_/i.test(name)) out[name] = base[name];
  }
  return out;
}
