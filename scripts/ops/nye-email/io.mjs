// The outside world: files under ~/Work/scooter-nye (never the repo), Resend, D1, the contacts
// sheet, NeverBounce and Cloudflare. Every failed read throws; nothing here guesses.
import { createSign } from "node:crypto";
import { appendFileSync, chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Stop, low, sha256 } from "./core.mjs";

// Read on every call: a test that names its own folder late must never write into the real one.
export const dir = () => process.env.NYE_DIR || join(homedir(), "Work", "scooter-nye");
export const at = (name) => join(dir(), name);

export function need(key) {
  const v = process.env[key];
  if (!v) throw new Stop("MISSING_KEY", `${key} is not set; run through: node scripts/vault/vault.mjs run -- node <script>`);
  return v;
}

export const readJson = (name, fallback) => {
  if (!existsSync(at(name))) {
    if (fallback !== undefined) return fallback;
    throw new Stop("MISSING_FILE", `${at(name)} does not exist yet`);
  }
  return JSON.parse(readFileSync(at(name), "utf8"));
};

export function writeJson(name, value) {
  mkdirSync(join(at(name), ".."), { recursive: true, mode: 0o700 });
  const tmp = `${at(name)}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 1), { mode: 0o600 });
  renameSync(tmp, at(name));
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
export { sleepMs };

/** JSON over HTTPS; a rate limit is waited out and a dropped read is retried (never a POST), anything else that is not 2xx stops. */
export async function http(url, init = {}, { fetchImpl = fetch, sleep = sleepMs } = {}) {
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(60_000) });
    } catch (e) {
      if ((init.method ?? "GET") !== "GET" || attempt >= 5) throw e;
      await sleep(2000 * attempt);
      continue;
    }
    if (res.status === 429 && attempt < 5) { await sleep(2000 * attempt); continue; }
    const path = new URL(url).pathname;
    if (!res.ok) throw new Stop("HTTP", `${init.method ?? "GET"} ${new URL(url).host}${path} answered ${res.status}`);
    return { body: await res.json(), headers: res.headers };
  }
}

/** The send ledger: one line per fact, on disk before the send it describes. */
export function fileLedger() {
  const file = at("ledger.jsonl");
  const callFile = (key) => at(`calls/${sha256(key).slice(0, 32)}.json`);
  return {
    records: () => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []),
    append(record) {
      mkdirSync(dir(), { recursive: true, mode: 0o700 });
      const fd = openSync(file, "a", 0o600);
      try { appendFileSync(fd, `${JSON.stringify(record)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
    },
    saveCall: (key, messages) => writeJson(`calls/${sha256(key).slice(0, 32)}.json`, messages),
    loadCall: (key) => JSON.parse(readFileSync(callFile(key), "utf8")),
  };
}

/** One sender at a time. A lock left by a process that died is taken over. */
export function takeLock(name = "send.lock") {
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(at(name), String(process.pid), { flag: "wx" });
      return () => rmSync(at(name), { force: true });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const pid = Number(readFileSync(at(name), "utf8"));
      try { process.kill(pid, 0); } catch (dead) {
        if (dead.code === "ESRCH") { rmSync(at(name), { force: true }); continue; }
      }
      break;
    }
  }
  throw new Stop("ALREADY_RUNNING", `another send is running (${at(name)})`);
}

export function resendClient({ key = need("WESTPEEK_RESEND_ADMIN_KEY"), fetchImpl = fetch, sleep = sleepMs } = {}) {
  let freePlan = false;
  const call = async (path, init = {}) => {
    await sleep(150); // ten requests a second for the whole team; other senders share it
    const out = await http(`https://api.resend.com${path}`, { ...init, headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...init.headers } }, { fetchImpl, sleep });
    if (out.headers.get("x-resend-daily-quota") !== null) freePlan = true; // only free accounts get it
    return out.body;
  };
  const pages = async (path) => {
    const rows = [];
    let after = "";
    for (;;) {
      const body = await call(`${path}${path.includes("?") ? "&" : "?"}limit=100${after}`);
      if (!Array.isArray(body.data)) throw new Stop("RESEND_READ", `${path} did not answer with a list`);
      rows.push(...body.data);
      if (!body.has_more || !body.data.length) return rows;
      after = `&after=${body.data.at(-1).id}`;
    }
  };
  return {
    call,
    resend: async () => ({ domains: (await call("/domains")).data, freePlan }),
    suppressions: () => pages("/suppressions"),
    /** id -> last_event, reading the sent list until every id asked for is found or it runs out. */
    async events(ids) {
      const wanted = new Set(ids);
      const found = new Map();
      let after = "";
      while (wanted.size) {
        const body = await call(`/emails?limit=100${after}`);
        if (!Array.isArray(body.data)) throw new Stop("RESEND_READ", "/emails did not answer with a list");
        for (const e of body.data) if (wanted.delete(e.id)) found.set(e.id, e.last_event);
        if (!body.has_more || !body.data.length) break;
        after = `&after=${body.data.at(-1).id}`;
      }
      return found;
    },
    async send(messages, idempotencyKey) {
      const body = await call("/emails/batch", { method: "POST", headers: { "Idempotency-Key": idempotencyKey }, body: JSON.stringify(messages) });
      return { ids: (body.data ?? []).map((d) => d.id), freePlan };
    },
  };
}

export async function d1Client(databaseName) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${need("CLOUDFLARE_ACCOUNT_ID")}/d1/database`;
  const headers = { authorization: `Bearer ${need("CLOUDFLARE_API_TOKEN")}`, "content-type": "application/json" };
  const db = (await http(`${base}?name=${databaseName}`, { headers })).body.result?.find((d) => d.name === databaseName);
  if (!db) throw new Stop("D1", `database ${databaseName} was not found`);
  return async (sql, params = []) => {
    const { body } = await http(`${base}/${db.uuid}/query`, { method: "POST", headers, body: JSON.stringify({ sql, params }) });
    if (!body.success || !body.result?.[0]?.success) throw new Stop("D1", `a query on ${databaseName} failed`);
    return body.result[0].results;
  };
}

const column = async (q, sql) => (await q(sql)).map((r) => low(r.a)).filter(Boolean);

/** Everyone who said stop, bounced or complained, from West Peek OS and Boss OS. */
export async function optOutReader() {
  const os = await d1Client("west-peek-os-db");
  const boss = await d1Client("boss-os");
  return async () => new Set([
    ...(await column(os, "SELECT address a FROM outside_email_stop")),
    ...(await column(os, "SELECT contact_email a FROM tlc_deal WHERE stop_reason IN ('UNSUBSCRIBED','DECLINED','BOUNCED')")),
    ...(await column(os, "SELECT email a FROM tlc_address_check WHERE result IN ('bounced','invalid','disposable')")),
    ...(await column(boss, "SELECT value a FROM outreach_suppression WHERE kind='email' AND source NOT IN ('lp_replied','lp_call_booked')")),
  ]);
}

const LP_MAPPING = `
  WITH lp_mapping AS (
    SELECT m.internal_type, m.internal_id, m.snapshot_json, m.firm_scope
    FROM lp_contact_link l
    JOIN network_external_mapping m ON m.external_id = l.network_external_id
      AND m.firm_scope = l.firm_scope AND m.resource = 'contact'
  )`;

/**
 * Read the current addresses recorded for LPs in West Peek OS on every send batch. One query per
 * place an address can sit: D1 refuses a compound SELECT of more than five terms.
 */
export async function osLpReader() {
  const os = await d1Client("west-peek-os-db");
  return async () => new Set([
    ...(await column(os, `${LP_MAPPING}
      SELECT p.email a FROM person p
      WHERE p.email IS NOT NULL AND (
        EXISTS (SELECT 1 FROM lp_contact_link l WHERE l.firm_scope = p.firm_scope
          AND LOWER(TRIM(l.contact_label)) = LOWER(TRIM(p.full_name)))
        OR EXISTS (SELECT 1 FROM lp_record r WHERE r.firm_scope = p.firm_scope
          AND (LOWER(TRIM(r.legal_name)) = LOWER(TRIM(p.organization))
            OR (r.lp_type = 'INDIVIDUAL' AND LOWER(TRIM(r.legal_name)) = LOWER(TRIM(p.full_name)))))
        OR EXISTS (SELECT 1 FROM lp_mapping m WHERE m.firm_scope = p.firm_scope
          AND m.internal_type = 'person' AND m.internal_id = p.id)
      )`)),
    ...(await column(os, `${LP_MAPPING} SELECT json_extract(snapshot_json, '$.email') a FROM lp_mapping`)),
    ...(await column(os, "SELECT contact_label a FROM lp_contact_link WHERE instr(contact_label, '@') > 0")),
    ...(await column(os, "SELECT legal_name a FROM lp_record WHERE instr(legal_name, '@') > 0")),
    ...(await column(os, "SELECT recipient_ref a FROM data_room_access_record WHERE lp_record_id IS NOT NULL AND instr(recipient_ref, '@') > 0")),
    ...(await column(os, "SELECT recipient_label a FROM data_room_access_record WHERE lp_record_id IS NOT NULL AND instr(recipient_label, '@') > 0")),
  ]);
}

export async function lpAddresses() {
  const boss = await d1Client("boss-os");
  return new Set([
    ...(await column(boss, "SELECT email a FROM prospects")),
    ...(await column(boss, "SELECT address a FROM lp_reply_drafts")),
    ...(await column(boss, "SELECT value a FROM outreach_suppression WHERE source IN ('lp_replied','lp_call_booked')")),
  ]);
}

/** The door's own tokens (outsideFooter.ts): one row per address, added and never changed. */
export async function tokenStore() {
  const q = await d1Client("west-peek-os-db");
  return async (emails) => {
    const keys = emails.map((e) => JSON.stringify([low(e)]));
    const tokens = new Map();
    for (let i = 0; i < keys.length; i += 40) {
      const part = keys.slice(i, i + 40);
      await q(`INSERT OR IGNORE INTO outside_email_unsubscribe (token, addresses) VALUES ${part.map(() => "(lower(hex(randomblob(16))), ?)").join(",")}`, part);
      for (const r of await q(`SELECT token, addresses FROM outside_email_unsubscribe WHERE addresses IN (${part.map(() => "?").join(",")})`, part)) tokens.set(JSON.parse(r.addresses)[0], r.token);
    }
    return tokens;
  };
}

export async function sheetValues() {
  const sa = JSON.parse(need("GOOGLE_APPROVALPREP_SERVICE_ACCOUNT_JSON"));
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/spreadsheets.readonly", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 900 })}`;
  const jwt = `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(sa.private_key).toString("base64url")}`;
  const token = (await http("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }) })).body.access_token;
  const { body } = await http(`https://sheets.googleapis.com/v4/spreadsheets/${need("WP_NETWORK_OS_GOOGLE_SHEET_ID")}/values/contacts!A:AB`, { headers: { authorization: `Bearer ${token}` } });
  if (!body.values?.length) throw new Stop("SHEET_SHAPE", "the contacts tab came back empty");
  return body.values;
}

export function neverBounce({ key = need("NEVERBOUNCE_API_KEY"), fetchImpl = fetch, sleep = sleepMs } = {}) {
  const base = "https://api.neverbounce.com/v4.2";
  const ok = (body, what) => {
    if (body.status !== "success") throw new Stop("NEVERBOUNCE", `${what} answered ${body.status ?? "nothing"}`);
    return body;
  };
  const get = async (path, params) => ok((await http(`${base}${path}?${new URLSearchParams({ key, ...params })}`, {}, { fetchImpl, sleep })).body, path);
  return {
    async credits() {
      const info = (await get("/account/info", {})).credits_info;
      const n = Number(info?.paid_credits_remaining) + Number(info?.free_credits_remaining ?? 0);
      if (!Number.isFinite(n)) throw new Stop("NEVERBOUNCE", "the credit balance could not be read");
      return n;
    },
    async create(emails, filename) {
      const body = { key, input_location: "supplied", filename, auto_parse: true, auto_start: true, input: emails.map((email) => ({ email })) };
      return ok((await http(`${base}/jobs/create`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, { fetchImpl, sleep })).body, "/jobs/create").job_id;
    },
    async results(jobId) {
      for (let attempt = 1; ; attempt++) {
        const { job_status: status } = await get("/jobs/status", { job_id: jobId });
        if (status === "complete") break;
        if (status === "failed" || status === "under_review") throw new Stop("NEVERBOUNCE", `the job is ${status}; nothing counts as valid`);
        if (attempt >= 240) throw new Stop("NEVERBOUNCE", `the job is still ${status}; rerun to pick it up`);
        await sleep(15_000);
      }
      const results = {};
      for (let page = 1; ; page++) {
        const body = await get("/jobs/results", { job_id: jobId, page: String(page), items_per_page: "1000" });
        for (const r of body.results ?? []) results[low(r.data?.email)] = r.verification?.result;
        if (page >= (body.total_pages ?? 0)) return results;
      }
    },
  };
}

export const chmodPrivate = () => { mkdirSync(dir(), { recursive: true, mode: 0o700 }); chmodSync(dir(), 0o700); };
