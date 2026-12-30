import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SEAT_TOKEN_MISSING, SEAT_TOKEN_VAR, SeatTokenMissing, VAULT_INJECTED_VAR, claudeChildEnv, claudeSeatEnv, cleanKey, seatAccountNote, vaultNames, vaultRunEnv } from "../scripts/lib/vault-env.mjs";

/**
 * A MODEL NEVER SEES THE VAULT (23 Sep 2026). The Mac claimers run under `vault.mjs run --`; the
 * `claude` / `codex` child they start gets the ordinary environment minus exactly the names the
 * vault injected. Run end to end through a REAL child process: what `vault.mjs run` builds, what the
 * spawn sites pass (`claudeChildEnv(process.env)`, shared by Porter's jobs and the seat claimer), and what the child can actually read.
 */
describe("a key saved with the Enter of its paste", () => {
  it("is handed out without it, and a key of several lines is untouched", () => {
    const pem = "-----BEGIN KEY-----\nabc\n-----END KEY-----\n";
    expect([cleanKey("sk-token\r"), cleanKey("sk-token\r\n"), cleanKey("sk-token")]).toEqual(["sk-token", "sk-token", "sk-token"]);
    expect(cleanKey(pem)).toBe(pem);
    expect(cleanKey("{\r  \"a\": 1\r}\r")).toBe("{\r  \"a\": 1\r}\r");
  });
});

describe("the model's child environment", () => {
  it("never holds a vault-injected key (including one vaulted after this was written), and keeps PATH, HOME, SSH_AUTH_SOCK and the rest", () => {
    const ordinary = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: "/Users/someone", SSH_AUTH_SOCK: "/private/tmp/agent.sock", LANG: "en_US.UTF-8", NODE_ENV: "test" };
    const vaulted = { RESEND_API_KEY: "re_planted", CLOUDFLARE_API_TOKEN: "cf_planted", KDP_ACCOUNT_PASSWORD: "kdp_planted", A_KEY_VAULTED_NEXT_YEAR: "new_planted", ANTHROPIC_API_KEY: "sk_planted" };
    // Her seat, never a key: API auth is withheld even when it did not come from the vault.
    const seatAuth = { ANTHROPIC_BASE_URL: "https://x_planted", CLAUDE_CODE_OAUTH_TOKEN: "o_planted" };
    const underVault = vaultRunEnv({ ...ordinary, ...seatAuth }, vaulted);
    expect(underVault[VAULT_INJECTED_VAR]).toBe(Object.keys(vaulted).sort().join(","));

    let told: string[] = [];
    // `new Set()`: only what THIS run injected counts, so the test does not depend on the Mac's own vault.
    const seen = JSON.parse(execFileSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify(process.env))"], { env: claudeChildEnv(underVault, (names) => (told = names), new Set()) }).toString()) as Record<string, string>;
    for (const name of [...Object.keys(vaulted), ...Object.keys(seatAuth), VAULT_INJECTED_VAR]) expect(seen, `${name} reached the model's child`).not.toHaveProperty(name);
    expect(Object.values(seen).some((v) => v.endsWith("_planted")), "a vaulted VALUE reached the child").toBe(false);
    expect(told, "the job log is told the NAMES withheld").toEqual([...Object.keys(vaulted), ...Object.keys(seatAuth)].sort());
    for (const [name, value] of Object.entries(ordinary)) expect(seen[name], `${name} must still reach the child`).toBe(value);

    // A claimer started by an OLDER vault.mjs carries no record of names: the vault's own manifest
    // (names only) and alias map still strip them, alias included.
    const dir = mkdtempSync(join(tmpdir(), "vault-names-"));
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ keyNames: ["RESEND_API_KEY", "GSC_SERVICE_ACCOUNT_JSON"] }));
    writeFileSync(join(dir, "mapping.json"), JSON.stringify({ secret_aliases: { WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: "GSC_SERVICE_ACCOUNT_JSON", NOT_IN_VAULT_ALIAS: "ABSENT" } }));
    const names = vaultNames(join(dir, "manifest.json"), join(dir, "mapping.json"));
    const old = claudeChildEnv({ ...ordinary, RESEND_API_KEY: "re_planted", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: "{}", NOT_IN_VAULT_ALIAS: "kept" }, undefined, names);
    expect(Object.keys(old).sort()).toEqual([...Object.keys(ordinary), "NOT_IN_VAULT_ALIAS", "REPLY_CHECK_HARD_ONLY"].sort());
  });

  /*
   * 9 Dec 2026 — WEST PEEK'S OWN PLAN (her words: "tie each system to its own account so the sign-in stops
   * deciding"). A `claude` child holds ONE credential: the West Peek plan token, as CLAUDE_CODE_OAUTH_TOKEN.
   */
  const childEnv = (env: Record<string, string>) =>
    JSON.parse(execFileSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify(process.env))"], { env }).toString()) as Record<string, string>;
  const ordinary = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: "/Users/someone", LANG: "en_US.UTF-8" };
  const vaulted = { RESEND_API_KEY: "re_planted", ANTHROPIC_API_KEY: "sk_planted", WP_ANTHROPIC_API_KEY: "wpk_planted" };

  it("with West Peek's plan token in the vault, the claude child holds exactly CLAUDE_CODE_OAUTH_TOKEN = that token, and no other vaulted value", () => {
    const underVault = vaultRunEnv({ ...ordinary, CLAUDE_CODE_OAUTH_TOKEN: "seq_login_planted" }, { ...vaulted, [SEAT_TOKEN_VAR]: "wp_plan_token" });
    const seen = childEnv(claudeSeatEnv(underVault, undefined, new Set()));
    expect(seen.CLAUDE_CODE_OAUTH_TOKEN).toBe("wp_plan_token");
    expect(seen).not.toHaveProperty(SEAT_TOKEN_VAR);
    expect(Object.values(seen).some((v) => v.endsWith("_planted")), "another vaulted or login VALUE reached the child").toBe(false);
    for (const [name, value] of Object.entries(ordinary)) expect(seen[name]).toBe(value);
  });

  it("without the token (absent or blank) no claude env is made at all: the named stop WP_SEAT_TOKEN_MISSING, never the Mac's own login (seq.taylor)", () => {
    for (const token of [undefined, "", "   "]) {
      const injected: Record<string, string> = { ...vaulted, ...(token === undefined ? {} : { [SEAT_TOKEN_VAR]: token }) };
      const underVault = vaultRunEnv({ ...ordinary, CLAUDE_CODE_OAUTH_TOKEN: "seq_login_planted" }, injected);
      let thrown: unknown = null;
      try {
        claudeSeatEnv(underVault, undefined, new Set());
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(SeatTokenMissing);
      expect((thrown as { code?: string }).code).toBe(SEAT_TOKEN_MISSING);
      // A narrowed env with the token only in the full one is the same rule: the full one is what is read.
      expect(() => claudeSeatEnv({ PATH: ordinary.PATH }, undefined, new Set(), underVault)).toThrow(SEAT_TOKEN_MISSING);
    }
    expect(seatAccountNote({})).toContain(SEAT_TOKEN_MISSING);
  });

  it("a caller that narrows the environment first still passes the token from the full one (Porter's partner sessions)", () => {
    const full = { ...ordinary, [SEAT_TOKEN_VAR]: "wp_plan_token", RESEND_API_KEY: "re_planted" };
    const e = claudeSeatEnv({ PATH: ordinary.PATH, HOME: ordinary.HOME }, undefined, new Set(), full);
    expect(Object.keys(e).sort()).toEqual(["CLAUDE_CODE_OAUTH_TOKEN", "HOME", "PATH", "REPLY_CHECK_HARD_ONLY"]);
  });

  it("the West Peek API key and plan token never ride through under their own names, even with no vault record of them", () => {
    const e = claudeChildEnv({ PATH: "/bin", WP_ANTHROPIC_API_KEY: "wpk", [SEAT_TOKEN_VAR]: "tok" }, undefined, new Set());
    expect(Object.keys(e)).toEqual(["PATH", "REPLY_CHECK_HARD_ONLY"]);
  });

  /*
   * 20 Dec 2026, wc_3dcb44f1: her personal Stop hook sent every seat's JSON answer back for a sign-off line, the model
   * answered with the sign-off alone and both seats returned "no answer" for 13 minutes. Every child a West Peek job
   * starts (Claude seat, Codex, Porter's builds) carries the hook's own model-job switch, whatever the parent said.
   */
  it("every model child carries REPLY_CHECK_HARD_ONLY=1, so her reply hook never sends a machine answer back for a sign-off", () => {
    for (const base of [{ PATH: "/bin" }, { PATH: "/bin", REPLY_CHECK_HARD_ONLY: "0" }]) {
      expect(claudeChildEnv(base, undefined, new Set()).REPLY_CHECK_HARD_ONLY).toBe("1");
      expect(claudeSeatEnv({ ...base, [SEAT_TOKEN_VAR]: "tok" }, undefined, new Set()).REPLY_CHECK_HARD_ONLY).toBe("1");
    }
    const seen = JSON.parse(execFileSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify(process.env))"], { env: claudeChildEnv({ PATH: process.env.PATH ?? "/usr/bin:/bin" }, undefined, new Set()) }).toString()) as Record<string, string>;
    expect(seen.REPLY_CHECK_HARD_ONLY, "the switch must reach the real child process").toBe("1");
  });
});
