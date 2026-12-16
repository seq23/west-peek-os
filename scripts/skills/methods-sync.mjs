#!/usr/bin/env node
/**
 * methods-sync — copies the shared methods this repo lists from seq-bin's methods/ library into this repo's own
 * `.claude/skills/`, each followed by this repo's add-on (her ask, 16 Dec 2026: "i likle the idea of a shared
 * methods repo but cgant we use the bin repo?").
 *
 * ONE WAY ONLY. Methods come IN from the library; nothing here is ever written back to it. The library holds plain
 * method text that passed seq-bin's allowlist check, so the only way a skill reaches this repo from outside is as a
 * generic method this repo chose to list. A skill that belongs to another system lives in that system's repo and
 * can never arrive here, and this repo's own skills and add-ons never leave it.
 *
 *   skills/methods.json        what this repo uses ("use"), the seq-bin commit it copied ("ref"), and a sha256 of
 *                              every file it copied ("copied"), which is what --check compares against
 *   skills/addons/_all.md      this repo's add-on, put under every method it copies (its facts and its boundary)
 *   skills/addons/<name>.md    an extra add-on for one method (optional)
 *   .claude/skills/<name>/     the output: the method's files, its SKILL.md carrying the add-on at the end
 *
 *   node scripts/skills/methods-sync.mjs --update [--ref <sha>]   copy from seq-bin main (or <sha>); rewrites the
 *        output and methods.json. METHODS_SOURCE=<a seq-bin checkout> (on the Mac: ~/bin) reads that instead of
 *        fetching. The library's own methods-check must pass on what is read, or nothing is copied.
 *   node scripts/skills/methods-sync.mjs --check      offline: each copied file still matches the library's bytes,
 *        each add-on part matches skills/addons, no copied method is missing or unlisted. Listed methods the
 *        library does not have yet are named as WAITING, never passed over in silence.
 *   node scripts/skills/methods-sync.mjs --self-test  proves each rule above catches what it exists to catch.
 *
 * RULE 0: no copied method at all is NAMED STOP [NO_METHODS], never a pass.
 * Exit: 0 clean · 1 problems, each named · 2 nothing to check · 64 usage.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const LIBRARY = "seq23/seq-bin";
const LIB_PATH = "methods";
const MARK_TOP = "<!-- methods-sync: copied from the shared methods library";
const MARK_ADDON = "<!-- methods-sync: this repo's add-on starts here (skills/addons/). Everything above is the shared method. -->";

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

function paths(root) {
  return {
    config: path.join(root, "skills", "methods.json"),
    addons: path.join(root, "skills", "addons"),
    out: path.join(root, ".claude", "skills"),
  };
}

function readConfig(root) {
  const p = paths(root).config;
  if (!fs.existsSync(p)) return { stop: `NAMED STOP [NO_CONFIG] ${path.relative(root, p)} is missing` };
  const c = JSON.parse(fs.readFileSync(p, "utf8"));
  if (c.library !== LIBRARY || c.path !== LIB_PATH) return { stop: `NAMED STOP [WRONG_LIBRARY] methods come only from ${LIBRARY} ${LIB_PATH}/` };
  if (!Array.isArray(c.use)) return { stop: "NAMED STOP [NO_USE_LIST] methods.json has no \"use\" list" };
  c.copied = c.copied || {};
  return { config: c };
}

function addonText(root, name) {
  const { addons } = paths(root);
  const parts = [];
  for (const f of ["_all.md", `${name}.md`]) {
    const p = path.join(addons, f);
    if (fs.existsSync(p)) parts.push(fs.readFileSync(p, "utf8").trim());
  }
  return parts.join("\n\n");
}

// SKILL.md out = front matter, the marker line, the method's body, the add-on marker, the add-on.
function compose(source, name, ref, addon) {
  const lines = source.split("\n");
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  if (end < 0) throw new Error(`${name}/SKILL.md has no front matter`);
  const front = lines.slice(0, end + 1).join("\n");
  const body = lines.slice(end + 1).join("\n");
  const top = `${MARK_TOP} (${LIBRARY} ${LIB_PATH}/${name} at ${ref.slice(0, 12)}). Do not edit here: change the method in seq-bin, or this repo's add-on in skills/addons/. -->`;
  return `${front}\n${top}${body}\n${MARK_ADDON}\n\n${addon}\n`;
}

// The inverse: the method's own bytes and the add-on, read back out of a generated SKILL.md.
function decompose(out) {
  const lines = out.split("\n");
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  if (end < 0 || !lines[end + 1] || !lines[end + 1].startsWith(MARK_TOP)) return null;
  const front = lines.slice(0, end + 1).join("\n");
  const rest = lines.slice(end + 1).join("\n");
  const afterTop = rest.slice(rest.indexOf("-->") + 3);
  const at = afterTop.lastIndexOf(`\n${MARK_ADDON}\n\n`);
  if (at < 0) return null;
  const body = afterTop.slice(0, at);
  const addon = afterTop.slice(at + MARK_ADDON.length + 3).replace(/\n$/, "");
  return { source: `${front}\n${body}`, addon };
}

function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(dir, p).split(path.sep).join("/"));
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out.sort();
}

function isGenerated(dir) {
  const p = path.join(dir, "SKILL.md");
  return fs.existsSync(p) && decompose(fs.readFileSync(p, "utf8")) !== null;
}

// ---------------- check ----------------
export function check(root) {
  const r = readConfig(root);
  if (r.stop) return { stop: r.stop };
  const { config } = r;
  const { out } = paths(root);
  const problems = [];
  const waiting = config.use.filter((n) => !config.copied[n]);
  for (const name of Object.keys(config.copied)) {
    if (!config.use.includes(name)) problems.push(`${name}: copied but not in "use" (run --update to remove it)`);
    const dir = path.join(out, name);
    if (!fs.existsSync(dir)) { problems.push(`${name}: listed as copied but .claude/skills/${name} is missing`); continue; }
    const want = config.copied[name];
    const have = listFiles(dir);
    for (const f of have) if (!(f in want)) problems.push(`${name}/${f}: not from the library (add it to the method in seq-bin, or to skills/addons/)`);
    for (const [f, h] of Object.entries(want)) {
      const p = path.join(dir, f);
      if (!fs.existsSync(p)) { problems.push(`${name}/${f}: missing`); continue; }
      const text = fs.readFileSync(p, "utf8");
      if (f === "SKILL.md") {
        const d = decompose(text);
        if (!d) { problems.push(`${name}/SKILL.md: the methods-sync markers are gone (edited by hand?)`); continue; }
        if (sha(d.source) !== h) problems.push(`${name}/SKILL.md: the method differs from the library copy at ${config.ref.slice(0, 12)} (edited by hand?)`);
        if (d.addon !== addonText(root, name)) problems.push(`${name}/SKILL.md: the add-on differs from skills/addons (run --update)`);
      } else if (sha(text) !== h) problems.push(`${name}/${f}: differs from the library copy (edited by hand?)`);
    }
  }
  for (const name of fs.existsSync(out) ? fs.readdirSync(out) : []) {
    if (!config.copied[name] && isGenerated(path.join(out, name))) problems.push(`${name}: a copied method nobody listed in skills/methods.json`);
  }
  const copied = Object.keys(config.copied).length;
  if (copied === 0) return { stop: "NAMED STOP [NO_METHODS] no method copied: 0 checked is never a pass", waiting };
  return { problems, copied, waiting };
}

// ---------------- update ----------------
function fetchLibrary(ref) {
  const local = process.env.METHODS_SOURCE;
  if (local) {
    const head = spawnSync("git", ["-C", local, "rev-parse", "HEAD"], { encoding: "utf8" });
    return { dir: local, ref: head.status === 0 ? head.stdout.trim() : "local-unversioned", cleanup: () => {} };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "methods-sync-"));
  const git = (...a) => spawnSync("git", a, { cwd: tmp, encoding: "utf8" });
  const steps = [
    ["init", "-q"],
    ["fetch", "-q", "--depth", "1", `https://github.com/${LIBRARY}`, ref || "main"],
    ["checkout", "-q", "FETCH_HEAD", "--", LIB_PATH, "methods-check"],
  ];
  for (const s of steps) {
    const res = git(...s);
    if (res.status !== 0) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error(`git ${s[0]} failed: ${res.stderr.trim()}`); }
  }
  const head = git("rev-parse", "FETCH_HEAD").stdout.trim();
  return { dir: tmp, ref: head, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

export function update(root, { ref } = {}) {
  const r = readConfig(root);
  if (r.stop) return { stop: r.stop };
  const { config } = r;
  const lib = fetchLibrary(ref);
  try {
    const checker = path.join(lib.dir, "methods-check");
    if (!fs.existsSync(checker)) return { stop: "NAMED STOP [NO_LIBRARY_CHECK] the library has no methods-check; nothing copied" };
    const gate = spawnSync(process.execPath, [checker, path.join(lib.dir, LIB_PATH)], { encoding: "utf8" });
    if (gate.status !== 0) return { stop: `NAMED STOP [LIBRARY_CHECK_FAILED] the library's own check did not pass; nothing copied\n${gate.stdout}` };
    const { out } = paths(root);
    const copied = {}, waiting = [], removed = [];
    // Every refusal is decided before any file changes, so a stop leaves the copies and methods.json as they were.
    const present = config.use.filter((name) => fs.existsSync(path.join(lib.dir, LIB_PATH, name, "SKILL.md")));
    for (const name of present) {
      const dest = path.join(out, name);
      if (fs.existsSync(dest) && !isGenerated(dest)) return { stop: `NAMED STOP [OWN_SKILL_IN_THE_WAY] .claude/skills/${name} is this repo's own skill; rename one of them. Nothing was changed.` };
    }
    for (const name of config.use) {
      const src = path.join(lib.dir, LIB_PATH, name);
      if (!present.includes(name)) { waiting.push(name); continue; }
      const dest = path.join(out, name);
      fs.rmSync(dest, { recursive: true, force: true });
      copied[name] = {};
      for (const f of listFiles(src)) {
        const text = fs.readFileSync(path.join(src, f), "utf8");
        fs.mkdirSync(path.dirname(path.join(dest, f)), { recursive: true });
        fs.writeFileSync(path.join(dest, f), f === "SKILL.md" ? compose(text, name, lib.ref, addonText(root, name)) : text);
        copied[name][f] = sha(text);
      }
    }
    for (const name of fs.existsSync(out) ? fs.readdirSync(out) : []) {
      if (!copied[name] && isGenerated(path.join(out, name))) { fs.rmSync(path.join(out, name), { recursive: true, force: true }); removed.push(name); }
    }
    const next = { ...config, ref: lib.ref, copied };
    fs.writeFileSync(paths(root).config, `${JSON.stringify(next, null, 2)}\n`);
    return { ref: lib.ref, copied: Object.keys(copied), waiting, removed };
  } finally {
    lib.cleanup();
  }
}

// ---------------- self-test ----------------
function selfTest() {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), "methods-sync-test-"));
  let n = 0, bad = 0;
  const ok = (c, w) => { n += 1; if (c) console.log(`  ok   ${w}`); else { bad += 1; console.log(`  FAIL ${w}`); } };
  const lib = path.join(T, "lib");
  const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
  mk(path.join(lib, "methods-check"), "process.exit(process.env.FAKE_LIB_BAD ? 1 : 0);\n");
  mk(path.join(lib, LIB_PATH, "tidy", "SKILL.md"), "---\nname: tidy\ndescription: Use when tidying.\n---\n\n# Tidy\n\nDo it well.\n");
  mk(path.join(lib, LIB_PATH, "tidy", "more.md"), "More.\n");
  mk(path.join(lib, LIB_PATH, "other", "SKILL.md"), "---\nname: other\ndescription: Another system's choice.\n---\n\nBody.\n");
  const repo = path.join(T, "repo");
  const cfg = (use) => mk(path.join(repo, "skills", "methods.json"), JSON.stringify({ library: LIBRARY, path: LIB_PATH, ref: "", use, copied: {} }));
  mk(path.join(repo, "skills", "addons", "_all.md"), "This repo's boundary.\n");
  mk(path.join(repo, "skills", "addons", "tidy.md"), "This repo's facts for tidy.\n");
  mk(path.join(repo, ".claude", "skills", "own", "SKILL.md"), "---\nname: own\ndescription: This repo's own skill.\n---\n\nMine.\n");
  process.env.METHODS_SOURCE = lib;
  const codes = () => { const c = check(repo); return c.stop ? ["STOP"] : c.problems; };

  cfg([]);
  ok(check(repo).stop?.includes("NO_METHODS"), "nothing copied is NAMED STOP, never a pass (Rule 0)");
  cfg(["tidy", "later"]);
  let u = update(repo);
  ok(u.copied.join() === "tidy" && u.waiting.join() === "later", "--update copies what is listed and names what the library lacks as waiting");
  ok(!fs.existsSync(path.join(repo, ".claude", "skills", "other")), "a method this repo did not list never arrives");
  const skill = fs.readFileSync(path.join(repo, ".claude", "skills", "tidy", "SKILL.md"), "utf8");
  ok(skill.startsWith("---\nname: tidy") && skill.includes("Do it well.") && skill.includes("This repo's boundary.") && skill.includes("This repo's facts for tidy."),
    "SKILL.md keeps its front matter first, then the method, then both add-ons");
  ok(codes().length === 0 && check(repo).waiting.join() === "later", "--check passes the fresh copy and still names the waiting one");
  ok(fs.readFileSync(path.join(repo, ".claude", "skills", "own", "SKILL.md"), "utf8").includes("Mine."), "this repo's own skill is left alone");

  const p = path.join(repo, ".claude", "skills", "tidy", "SKILL.md");
  fs.writeFileSync(p, skill.replace("Do it well.", "Do it badly."));
  ok(codes().some((x) => x.includes("differs from the library")), "a hand edit to the method is caught");
  fs.writeFileSync(p, skill.replace("This repo's facts for tidy.", "Other facts."));
  ok(codes().some((x) => x.includes("add-on differs")), "a hand edit to the add-on part is caught");
  fs.writeFileSync(p, skill);
  fs.writeFileSync(path.join(repo, "skills", "addons", "tidy.md"), "Changed facts.\n");
  ok(codes().some((x) => x.includes("add-on differs")), "an add-on changed without --update is caught");
  fs.writeFileSync(path.join(repo, "skills", "addons", "tidy.md"), "This repo's facts for tidy.\n");
  fs.writeFileSync(path.join(repo, ".claude", "skills", "tidy", "more.md"), "Changed.\n");
  ok(codes().some((x) => x.includes("more.md: differs")), "a hand edit to another method file is caught");
  fs.writeFileSync(path.join(repo, ".claude", "skills", "tidy", "more.md"), "More.\n");
  fs.writeFileSync(path.join(repo, ".claude", "skills", "tidy", "extra.md"), "Smuggled.\n");
  ok(codes().some((x) => x.includes("extra.md: not from the library")), "a file added beside a copied method is caught");
  fs.rmSync(path.join(repo, ".claude", "skills", "tidy", "extra.md"));
  fs.cpSync(path.join(repo, ".claude", "skills", "tidy"), path.join(repo, ".claude", "skills", "stray"), { recursive: true });
  ok(codes().some((x) => x.includes("stray: a copied method nobody listed")), "a copied method nobody listed is caught");
  fs.rmSync(path.join(repo, ".claude", "skills", "stray"), { recursive: true });
  ok(codes().length === 0, "back to the library's bytes, --check passes again");

  cfg(["later"]);
  fs.writeFileSync(path.join(repo, "skills", "methods.json"), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(lib, "..", "repo", "skills", "methods.json"), "utf8")), copied: { tidy: { "SKILL.md": "x" } } }));
  ok(codes().some((x) => x.includes("copied but not in \"use\"")), "a method dropped from the use list but still copied is caught");
  u = update(repo);
  ok(u.removed.includes("tidy") && !fs.existsSync(path.join(repo, ".claude", "skills", "tidy")), "--update removes a copied method that is no longer listed");

  cfg(["tidy"]);
  process.env.FAKE_LIB_BAD = "1";
  ok(update(repo).stop?.includes("LIBRARY_CHECK_FAILED") && !fs.existsSync(path.join(repo, ".claude", "skills", "tidy")),
    "if the library's own check fails, nothing is copied");
  delete process.env.FAKE_LIB_BAD;
  cfg(["own"]);
  mk(path.join(lib, LIB_PATH, "own", "SKILL.md"), "---\nname: own\ndescription: Same name.\n---\n\nTheirs.\n");
  ok(update(repo).stop?.includes("OWN_SKILL_IN_THE_WAY") && fs.readFileSync(path.join(repo, ".claude", "skills", "own", "SKILL.md"), "utf8").includes("Mine."),
    "a library method never overwrites this repo's own skill of the same name");
  cfg(["tidy"]);
  update(repo);
  const before = fs.readFileSync(path.join(repo, ".claude", "skills", "tidy", "SKILL.md"), "utf8");
  mk(path.join(lib, LIB_PATH, "tidy", "SKILL.md"), "---\nname: tidy\ndescription: Use when tidying.\n---\n\n# Tidy\n\nDo it better.\n");
  const kept = JSON.parse(fs.readFileSync(path.join(repo, "skills", "methods.json"), "utf8"));
  fs.writeFileSync(path.join(repo, "skills", "methods.json"), JSON.stringify({ ...kept, use: ["tidy", "own"] }));
  const stopped = update(repo);
  fs.writeFileSync(path.join(repo, "skills", "methods.json"), JSON.stringify(kept));
  ok(stopped.stop?.includes("OWN_SKILL_IN_THE_WAY") && fs.readFileSync(path.join(repo, ".claude", "skills", "tidy", "SKILL.md"), "utf8") === before && codes().length === 0,
    "a refused update changes nothing: an earlier method is not half-updated, and --check still passes");
  mk(path.join(repo, "skills", "methods.json"), JSON.stringify({ library: "someone/else", path: LIB_PATH, use: ["tidy"] }));
  ok(check(repo).stop?.includes("WRONG_LIBRARY"), "methods come only from seq-bin's methods/");

  delete process.env.METHODS_SOURCE;
  fs.rmSync(T, { recursive: true, force: true });
  console.log(`methods-sync --self-test: ${n - bad}/${n} ok`);
  return bad ? 1 : 0;
}

function main(argv) {
  const root = process.env.METHODS_SYNC_ROOT || path.resolve(path.dirname(SELF), "..", "..");
  if (argv[0] === "--self-test") return selfTest();
  if (argv[0] === "--check" && argv.length === 1) {
    const c = check(root);
    for (const w of c.waiting || []) console.log(`  WAITING ${w}: listed here, not in the library yet`);
    if (c.stop) { console.log(c.stop); return 2; }
    for (const p of c.problems) console.log(`  x ${p}`);
    console.log(`methods-sync --check: ${c.copied} copied method(s), ${c.waiting.length} waiting, ${c.problems.length} problem(s).`);
    return c.problems.length ? 1 : 0;
  }
  if (argv[0] === "--update") {
    const ref = argv[1] === "--ref" ? argv[2] : undefined;
    const u = update(root, { ref });
    if (u.stop) { console.log(u.stop); return 2; }
    console.log(`methods-sync --update: from ${LIBRARY} at ${u.ref.slice(0, 12)}: copied ${u.copied.join(", ") || "none"}; waiting ${u.waiting.join(", ") || "none"}; removed ${u.removed.join(", ") || "none"}.`);
    return u.copied.length ? 0 : 2;
  }
  console.log("usage: methods-sync.mjs --update [--ref <sha>] | --check | --self-test");
  return 64;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) process.exit(main(process.argv.slice(2)));
