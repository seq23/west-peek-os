import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
// @ts-expect-error — a plain .mjs script with no type declarations.
import { loadAllowlist, planGithubSync } from "../scripts/vault/github-sync.mjs";
// @ts-expect-error — a plain .mjs script with no type declarations.
import { runnerEnv } from "../scripts/claimer/runner-env.mjs";
// @ts-expect-error — a plain .mjs script with no type declarations.
import { jobLogText, stopCodeOf } from "../scripts/claimer/local-job-claimer.mjs";
import { chiefToolCall } from "../scripts/duties/partner-session.mjs";

/**
 * THE PUBLIC RUNNER HOLDS ONLY WHAT ITS JOBS READ (hostile review 18 Dec 2026, findings 1, 2, 17).
 * How it breaks, each proven here: a vault name nobody on the runner reads reaches the secret; a name the runner needs
 * is missing and the sync still sends; a bundle written before the allowlist loads everything; the workflow clones
 * seq-bin main; a partner's words reach a public log; a browser step starts on a runner with no signed-in Chrome.
 */
const ROOT = path.resolve(__dirname, "..");
const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
const allow = loadAllowlist();
const everyName = [...allow.required, ...allow.optional];
const fullVault = () => Object.fromEntries([...everyName, "STRIPE_SECRET_KEY", "CLOUDFLARE_API_TOKEN", "RESEND_API_KEY", "GOOGLE_PLAY_WKYS_SA_JSON", "ORACLE_OCI_API_KEY", "ANYTHING_ELSE_IN_THE_VAULT"].map((n) => [n, `v-${n}`]));

describe("the sync sends an allowlist, never a denylist", () => {
  it("sends only allowlisted names from a full vault", () => {
    const plan = planGithubSync(fullVault());
    expect(plan.error).toBeUndefined();
    expect([...plan.names].sort()).toEqual([...everyName].sort());
    for (const n of ["STRIPE_SECRET_KEY", "CLOUDFLARE_API_TOKEN", "RESEND_API_KEY", "ANYTHING_ELSE_IN_THE_VAULT"]) expect(plan.json).not.toContain(n);
  });
  it("a missing required name is a named stop and nothing is planned", () => {
    for (const name of allow.required) {
      const vault = fullVault();
      delete vault[name];
      const plan = planGithubSync(vault);
      expect(plan.error).toMatch(/^RUNNER_NAMES_MISSING/);
      expect(plan.error).toContain(name);
      expect(plan.json).toBeUndefined();
    }
    const empty = fullVault();
    empty[allow.required[0]] = "";
    expect(planGithubSync(empty).error).toMatch(/^RUNNER_NAMES_MISSING/);
  });
  it("every secret-looking name the github-lane scripts read is allowlisted or named as not a vault name", () => {
    const files = ["scripts/claimer/local-job-claimer.mjs", "scripts/claimer/runner-env.mjs", "scripts/duties/partner-session.mjs", "scripts/lib/vault-env.mjs",
      ...readdirSync(path.join(ROOT, "scripts/chiefs")).filter((f) => f.endsWith(".mjs")).map((f) => `scripts/chiefs/${f}`)];
    const notVault = new Set(["CLAUDE_CODE_OAUTH_TOKEN", "GH_TOKEN", "GITHUB_EVENT_PATH", "PATH", "WP_OS_JOBS_DEVICE_ID"]);
    const read_ = new Set<string>();
    for (const f of files) for (const m of read(f).matchAll(/\benv\??\.([A-Z][A-Z0-9_]+)/g)) if (/TOKEN|SECRET|KEY|JSON|PAT|PASSWORD|_ID$/.test(m[1] ?? "")) read_.add(m[1] ?? "");
    const unlisted = [...read_].filter((n) => !notVault.has(n) && !everyName.includes(n));
    expect(unlisted).toEqual([]);
  });
});

describe("the runner loads only the allowlist", () => {
  it("a bundle written before the allowlist: extra names are never in the environment, and are counted", () => {
    const r = runnerEnv({ PATH: "/bin", WP_RUNNER_ENV: JSON.stringify({ ...fullVault() }) });
    expect(r.error).toBeUndefined();
    expect(r.env.STRIPE_SECRET_KEY).toBeUndefined();
    expect(r.env.ANYTHING_ELSE_IN_THE_VAULT).toBeUndefined();
    expect(r.env.WP_OS_VAULT_INJECTED).not.toContain("STRIPE");
    expect(r.ignored).toBe(6);
    expect(r.count).toBe(everyName.length);
  });
});

describe("the workflow installs only pinned tools", () => {
  const wf = read(".github/workflows/local-jobs-runner.yml");
  const pin = read("scripts/claimer/runner.pin");
  it("the pin file holds a 40-character seq-bin commit and an exact claude-code version", () => {
    expect(pin).toMatch(/^seq-bin=[0-9a-f]{40}$/m);
    expect(pin).toMatch(/^claude-code=\d+\.\d+\.\d+$/m);
  });
  it("the workflow reads the pin, checks the commit out, and never clones main or installs latest", () => {
    expect(wf).toContain("scripts/claimer/runner.pin");
    expect(wf).toMatch(/fetch -q --depth 1 https:\/\/github\.com\/seq23\/seq-bin\.git "\$SEQ_BIN_SHA"/);
    expect(wf).toMatch(/rev-parse HEAD.*SEQ_BIN_SHA/);
    expect(wf).not.toMatch(/git clone[^\n]*seq-bin/);
    expect(wf).not.toMatch(/npm i(nstall)? -g @anthropic-ai\/claude-code(\s|$)/);
    expect(wf).toContain('@anthropic-ai/claude-code@$CLAUDE_CODE_VERSION');
  });
});

describe("the public runner log carries the job id and the stop code only", () => {
  const body = "SEAT_STOPPED: Wynn wrote to jane@example.com about the Q3 deal";
  it("on the github lane an error body is reduced to its code", () => {
    expect(stopCodeOf(body)).toBe("SEAT_STOPPED");
    expect(jobLogText("github", body)).toBe("SEAT_STOPPED");
    expect(jobLogText("github", "plain words with a name Jane Doe")).toBe("FAILED");
    expect(jobLogText("github", undefined)).toBe("FAILED");
  });
  it("the Mac keeps the full text", () => {
    expect(jobLogText("mac", body)).toBe(body);
  });
  it("the claimer's source prints no note, purpose or error body on the github lane", () => {
    const src = read("scripts/claimer/local-job-claimer.mjs");
    expect(src).toContain('if (LANE !== "github") console.log(`[${run.id}] ${lastNote}`)');
    expect(src).toContain('LANE === "github" ? `claimed ${run.id}`');
    expect(src).toContain("FAILED ${stopCodeOf(result.error)}");
  });
});

describe("a browser step on the github runner is a named stop", () => {
  const job = { card: { id: "c1" }, employee: { name: "Wren" }, model: "x" };
  const workspace = async () => ({ ok: true });
  it("browser_open, browser_read and browser_act stop with BROWSER_MAC_ONLY on the github lane", async () => {
    const call = chiefToolCall(workspace, job, { WP_OS_JOBS_LANE: "github" }, new AbortController().signal);
    for (const tool of ["browser_open", "browser_read", "browser_act"]) {
      const out = await call(tool, { url: "https://example.com" });
      expect(out).toMatchObject({ ok: false, code: "BROWSER_MAC_ONLY" });
    }
  });
  it("on the Mac the step is not stopped by that rule", async () => {
    const opened: unknown[] = [];
    const call = chiefToolCall(workspace, job, { WP_OS_JOBS_LANE: "mac" }, new AbortController().signal, undefined, undefined, undefined,
      { engine: { launchPersistentContext: async (...a: unknown[]) => { opened.push(a); throw new Error("stub"); } } });
    const out = await call("browser_open", { url: "https://example.com" }).catch((e: unknown) => ({ thrown: String(e) }));
    expect(JSON.stringify(out)).not.toContain("BROWSER_MAC_ONLY");
  });
});
