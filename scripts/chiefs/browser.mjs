// A CHIEF'S OWN BROWSER ON THE MAC (her yes, 28 Nov 2026). One Chrome profile per chief, kept at
// ~/.west-peek-os/chiefs/<chief>/chrome, signed in by the chief's partner by hand ("Sign in" on the Sites page).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const CHIEFS = new Set(["wren", "walker"]);
export const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export function profileDir(chief, home = homedir()) {
  if (!CHIEFS.has(chief)) throw new Error("not a chief");
  return path.join(home, ".west-peek-os", "chiefs", chief, "chrome");
}

/** An exact https origin, or null (the Worker checked it; the Mac checks again before opening anything). */
export function exactOrigin(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === "https:" && url.origin === String(value) ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * "SIGN IN": a visible Chrome window on the chief's own profile, at the site, for the partner to sign in by hand.
 * No automation drives this window; the session's browser (below) reuses the same profile later.
 */
export function openSignInWindow({ chief, origin }, deps = {}) {
  const site = exactOrigin(origin);
  if (!site || !CHIEFS.has(chief)) return { ok: false, detail: "That is not a chief's listed site." };
  const chrome = deps.chrome ?? CHROME;
  if (!(deps.exists ?? existsSync)(chrome)) return { ok: false, detail: "Google Chrome is not installed on the Mac." };
  const dir = profileDir(chief, deps.home);
  (deps.mkdir ?? mkdirSync)(dir, { recursive: true, mode: 0o700 });
  try {
    const child = (deps.spawn ?? spawn)(chrome, [`--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "--new-window", site],
      { detached: true, stdio: "ignore" });
    child.on?.("error", () => {});
    child.unref?.();
    return { ok: true, detail: `Opened ${chief}'s browser at ${site}.` };
  } catch (error) {
    return { ok: false, detail: `Chrome did not open: ${String(error?.message ?? error).slice(0, 200)}` };
  }
}
