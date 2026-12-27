#!/usr/bin/env node
/**
 * The walled agy lane's one sign-in (agy-lane.mjs). The lane keeps its sign-in in a file in its own folder, so the login
 * Keychain can stay shut; until a partner signs in once, the lane is skipped by name (AGY_SIGNIN_NEEDED).
 *
 *   npm run chiefs:agy-signin   agy asks to sign in; this opens its sign-in page in the default browser and prints the
 *                               link. Choose Google, pick the account and allow. It waits 10 minutes.
 *
 * No model runs here. Copied from: seq23/boss-os scripts/ops/noelle-agy-signin.mjs and lib/noelle-lane.mjs (signinLink,
 * OPEN_SHIM) @ a3807839489b2bef80e212369784b7693f7031af
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { agyBinary, agyLaneHome, agyTokenFile } from "./agy-lane.mjs";

const SIGNIN_LINK_FILE = ".agy-signin-url";
// agy opens its link with `open`; this one only writes it down, so it is checked before anything is opened.
const OPEN_SHIM = `#!/bin/sh\nprintf '%s\\n' "$*" > "$HOME/${SIGNIN_LINK_FILE}"\n`;

/** Only agy's own page on this Mac, or Google's sign-in page coming back to agy on this Mac; anything else is never shown. */
export function signinLink(raw) {
  const text = String(raw ?? "").trim();
  const odd = (why) => ({ stop: `AGY_SIGNIN_LINK_ODD: agy's sign-in link was neither its own page on this Mac nor Google's sign-in page (${why}), so it is not shown` });
  if (!text || /\s/.test(text)) return odd("empty or more than one word");
  let url;
  let back;
  try { url = new URL(text); } catch { return odd("not a link"); }
  // agy 1.6.4 hands over its own sign-in page, served by agy on this Mac, which goes on to Google.
  if (url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port && url.pathname === "/onboarding" && !url.username) return { link: text };
  if (url.protocol !== "https:" || url.hostname !== "accounts.google.com") return odd(`host ${url.hostname || "none"}`);
  if (url.searchParams.get("response_type") !== "code" || !url.searchParams.get("code_challenge")) return odd("no PKCE code request");
  try { back = new URL(url.searchParams.get("redirect_uri") ?? ""); } catch { return odd("no redirect"); }
  if (back.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(back.hostname) || !/^\d+$/.test(back.port) || back.pathname !== "/auth/callback") return odd(`redirect ${back.origin}${back.pathname}`);
  return { link: text };
}

/** agy's ACP sign-in in the lane's own folder. Resolves "" when agy answered it done, else the named stop. */
export function signIn({ bin, home, env = process.env, show, waitMs = 600_000, linkMs = 60_000 }) {
  mkdirSync(path.dirname(agyTokenFile(home)), { recursive: true, mode: 0o700 });
  const caught = path.join(home, SIGNIN_LINK_FILE);
  rmSync(caught, { force: true }); // a link from an earlier run is dead
  const shimDir = mkdtempSync(path.join(tmpdir(), "chiefs-agy-open-"));
  writeFileSync(path.join(shimDir, "open"), OPEN_SHIM);
  chmodSync(path.join(shimDir, "open"), 0o755);
  const child = spawn(bin, ["acp"], {
    cwd: home, stdio: ["pipe", "pipe", "ignore"], detached: true,
    env: { ...env, HOME: home, PATH: `${shimDir}:${env.PATH || "/usr/bin:/bin"}`, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" },
  });
  const send = (id, method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  return new Promise((done) => {
    let shown = false;
    let over = false;
    let buffer = "";
    const started = Date.now();
    const finish = (stop) => {
      if (over) return;
      over = true;
      clearInterval(poll);
      clearTimeout(timer);
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
      rmSync(caught, { force: true });
      rmSync(shimDir, { recursive: true, force: true });
      done(stop);
    };
    const timer = setTimeout(() => finish("AGY_SIGNIN_TIMEOUT: no sign-in in time; run it again for a fresh link"), waitMs);
    const poll = setInterval(() => {
      if (shown) return;
      if (!existsSync(caught)) {
        if (Date.now() - started > linkMs) finish("AGY_SIGNIN_NO_LINK: agy did not ask to open a sign-in link");
        return;
      }
      const found = signinLink(readFileSync(caught, "utf8"));
      if (found.stop) return finish(found.stop);
      shown = true;
      show(found.link);
    }, 250);
    child.stdout.on("data", (data) => {
      buffer += data;
      for (let end; (end = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(end + 1)) {
        let message;
        try { message = JSON.parse(buffer.slice(0, end)); } catch { continue; }
        if (message.id === 1) {
          if (message.error) return finish("AGY_SIGNIN_FAILED: agy refused to start its sign-in");
          send(2, "authenticate", { methodId: "oauth-personal" });
        }
        if (message.id === 2) finish(message.error ? "AGY_SIGNIN_FAILED: agy answered that the sign-in failed" : "");
      }
    });
    child.stdin.on("error", () => { /* the exit handler names it */ });
    child.on("error", () => finish("AGY_SIGNIN_EXITED: agy could not be started"));
    child.on("exit", (code) => finish(`AGY_SIGNIN_EXITED: agy stopped (exit ${code}) before the sign-in finished`));
    send(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
  });
}

const real = (file) => { try { return realpathSync(file); } catch { return null; } };
if (process.argv[1] && fileURLToPath(import.meta.url) === real(process.argv[1])) {
  const bin = agyBinary();
  const home = agyLaneHome();
  const stop = !bin ? "AGY_MISSING: the agy program is not on this Mac's PATH" : await signIn({
    bin, home,
    show: (link) => {
      console.log("Choose Google sign-in, pick the account and allow; this finishes by itself. The link:");
      console.log(link);
      spawnSync("/usr/bin/open", [link]);
    },
  });
  if (stop || !existsSync(agyTokenFile(home))) {
    console.log(`NAMED STOP [${stop || "AGY_SIGNIN_NOT_SAVED: agy answered, but no sign-in file is in the lane's folder"}]`);
    process.exit(3);
  }
  console.log(`OUTPUT the walled agy lane is signed in (${home})`);
}
