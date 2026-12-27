#!/usr/bin/env node
/**
 * no-direct-provider-calls.mjs — static AI-boundary scan (P4, `npm run validate:ai-boundary`).
 *
 * Proves, by construction, that the governed boundary in src/worker/ai/runAi.ts is
 * the ONLY path to a model provider: outside src/worker/ai/providers/, no source
 * file under src/ may contain
 *   (a) provider SDK imports (openai, @anthropic-ai/sdk, @google/generative-ai, …),
 *   (b) model API hostnames (api.openai.com, api.anthropic.com,
 *       generativelanguage.googleapis.com, api.perplexity.ai, openrouter.ai), or
 *   (c) bearer-token model calls (fetch + Bearer authorization in the same file).
 *
 * Scope note: the scan covers src/** (worker/client/shared — executable code).
 * migrations/ and scripts/seed/ legitimately carry provider hostnames as
 * CONFIG DATA (seeded provider_registry rows, D9: providers are configuration);
 * they can perform no calls.
 *
 * The scan FAILS LOUDLY (exit 1, named violations). `--self-test` feeds synthetic
 * violating sources through the same check function and asserts they are caught.
 */

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { stripCommentsFor } from "./lib/strip-comments.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SRC_DIR = path.join(ROOT, "src");
const PROVIDERS_PREFIX = "src/worker/ai/providers/";

/**
 * Provider SDK import. A PACKAGE import whose specifier names a vendor is a breach; an import
 * of one of OUR OWN adapter modules under `ai/providers/` is the sanctioned pattern and is not
 * (P16: `ai/routing.ts` imports the OpenRouter and Fireworks adapter factories by design —
 * that is precisely how the boundary is supposed to be crossed). Relative specifiers pointing
 * into `providers/` are therefore excluded before the vendor-name test.
 */
const OWN_ADAPTER_IMPORT = /(?:from|require\()\s*["']\.{1,2}\/(?:[^"']*\/)?providers\/[^"']*["']/;
const SDK_IMPORT = /(?:from|require\()\s*["'][^"']*(openai|anthropic|generative-ai|perplexity|openrouter)[^"']*["']/i;
// api.search.brave.com (5 Nov 2026): the $0 search lane's second route. Reached only from providers/freeSearch.ts.
const MODEL_HOSTNAMES = /(api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|api\.perplexity\.ai|openrouter\.ai|api\.search\.brave\.com)/;
const BEARER = /bearer/i;

function listSourceFiles() {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|mjs|jsx)$/.test(entry.name)) out.push(full);
    }
  };
  walk(SRC_DIR);
  return out;
}

/**
 * Run all checks over a map of { relativePath: source }. Returns violation strings.
 * Pure — the same function scans the real tree and the self-test fixtures.
 */
/**
 * Files permitted a direct vendor call because what they call is NOT a reasoning model.
 *
 * THE RULE THIS BENDS AND WHY IT STILL HOLDS. Everything that reasons goes through `runAi`, so that
 * every such call passes the privacy label, the credential scrubber, the egress decision and the
 * cost ledger. A completion call outside that pipeline is how firm data leaves without a decision
 * being made, which is what this scan exists to prevent.
 *
 * Runware turns a prompt into a picture. It receives only text the caller composed, returns image
 * bytes, and feeds nothing back into anything that reasons. Routing it through `runAi` would mean
 * modelling an image generator as a text completion — inventing token counts and an `output_text`
 * that do not exist — which would corrupt the one clean abstraction this codebase has in order to
 * satisfy a rule about a risk that is not present.
 *
 * THE COST OF THE EXEMPTION IS PAID, not waved through. Sitting outside `runAi` means sitting
 * outside the AI cost ledger, which would have made firm spend under-report by whatever pictures
 * cost — a total that is quietly incomplete being worse than one that is obviously missing, because
 * it gets believed. So `vendor_spend` (migration 0080) records every image against the vendor's own
 * reported price, and the cost centre adds it to the firm total while keeping the model ledger
 * clean. An unpriced call is counted as unpriced, never as zero.
 *
 * Adding an entry here is a deliberate act and needs the same kind of written reason.
 */
const NON_REASONING_VENDORS = new Set(["src/worker/effects/runwareClient.ts"]);
// This adapter uses Google user OAuth against fixed Workspace API origins. It remains
// subject to both the model hostname and the model SDK checks above the bearer heuristic.
const WORKSPACE_OAUTH_ADAPTER = "src/worker/effects/chiefGoogleWorkspace.ts";
// Reads one pull request from api.github.com with the runner's GitHub token: not a model call. Like the
// Workspace adapter it is excused from the bearer heuristic only; hostname and SDK checks still apply.
const GITHUB_READ_ADAPTER = "src/worker/effects/githubPullState.ts";
// Calls Boss OS's tech door over a service binding: a Worker, not a model. Excused from the bearer heuristic ONLY
// while every call in it is `binding.fetch`; hostname and SDK checks still apply.
const BOSS_TECH_DOOR_ADAPTER = "src/worker/effects/bossTechDoor.ts";
/** A `fetch(` that is not `binding.fetch(`: the open internet, whatever it is called through. */
const OPEN_FETCH = /(?<!\bbinding\.)\bfetch\s*\(/;

export function checkSources(files) {
  const violations = [];

  for (const [rel, source] of Object.entries(files)) {
    if (rel.startsWith(PROVIDERS_PREFIX)) continue; // adapters are the allowed exception
    // The one file outside providers/ that legitimately holds a bearer-token call to a model
    // vendor. Named individually, not pattern-matched, so nothing else can drift into the
    // exemption. Its reason is written at NON_REASONING_VENDORS.
    if (NON_REASONING_VENDORS.has(rel)) continue;
    // Strip imports of our own adapter modules before testing for vendor SDK imports, so
    // `import { createOpenRouterAdapter } from "./providers/openRouter"` is not mistaken for
    // `import OpenAI from "openai"`. Everything else in the file is still scanned.
    const withoutOwnAdapters = source.replace(new RegExp(OWN_ADAPTER_IMPORT.source, "g"), "");
    if (SDK_IMPORT.test(withoutOwnAdapters)) {
      violations.push(`${rel}: provider SDK import outside src/worker/ai/providers/ (run_ai boundary breach)`);
    }
    if (MODEL_HOSTNAMES.test(source)) {
      violations.push(`${rel}: model API hostname outside src/worker/ai/providers/ (run_ai boundary breach)`);
    }
    const excused = rel === WORKSPACE_OAUTH_ADAPTER || rel === GITHUB_READ_ADAPTER
      || (rel === BOSS_TECH_DOOR_ADAPTER && !OPEN_FETCH.test(source));
    if (!excused && /\bfetch\s*\(/.test(source) && BEARER.test(source)) {
      violations.push(`${rel}: fetch + Bearer authorization outside src/worker/ai/providers/ (bearer-token model call)`);
    }
  }

  return violations;
}

function scanRealTree() {
  const files = {};
  for (const full of listSourceFiles()) {
    const rel = path.relative(ROOT, full).split(path.sep).join("/");
    files[rel] = stripCommentsFor(full, readFileSync(full, "utf8"));
  }
  return files;
}

function selfTest() {
  const clean = {
    "src/worker/services/aiRuns.ts": 'import { runAi } from "../ai/runAi";\nawait runAi(env, input);',
    "src/worker/ai/providers/httpExternal.ts":
      'await fetch(`${baseUrl}/complete`, { headers: { authorization: `Bearer ${apiKey}` } });\n// api.openai.com is fine HERE',
    // P16: importing our OWN adapter factory is the sanctioned way to reach a vendor.
    "src/worker/ai/routing.ts": 'import { createOpenRouterAdapter } from "./providers/openRouter";\nconst a = createOpenRouterAdapter(opts);',
    [WORKSPACE_OAUTH_ADAPTER]: 'await fetch("https://docs.googleapis.com/v1/documents/fixture", { headers: { authorization: "Bearer " + grant } });',
    [GITHUB_READ_ADAPTER]: 'await fetch("https://api.github.com/repos/o/r/pulls/1", { headers: { authorization: "Bearer " + token } });',
    [BOSS_TECH_DOOR_ADAPTER]: 'await binding.fetch(DOOR, { headers: { authorization: "Bearer " + token } });',
  };
  const failures = [];
  if (checkSources(clean).length !== 0) failures.push("clean fixture was flagged (providers dir must be the allowed exception)");

  const cases = {
    "provider SDK import in a service": {
      ...clean,
      "src/worker/services/sneaky.ts": 'import OpenAI from "openai";\nconst c = new OpenAI();',
    },
    "scoped provider SDK import": {
      ...clean,
      "src/worker/services/sneaky.ts": 'import { Anthropic } from "@anthropic-ai/sdk";',
    },
    "model hostname literal": {
      ...clean,
      "src/worker/ai/sneaky.ts": 'const url = "https://api.openai.com/v1/chat/completions";',
    },
    "model hostname in Workspace adapter": {
      ...clean,
      [WORKSPACE_OAUTH_ADAPTER]: 'await fetch("https://generativelanguage.googleapis.com", { headers: { authorization: "Bearer " + grant } });',
    },
    "model hostname in GitHub adapter": {
      ...clean,
      [GITHUB_READ_ADAPTER]: 'await fetch("https://api.openai.com/v1/chat/completions", { headers: { authorization: "Bearer " + token } });',
    },
    "model hostname in the tech door adapter": {
      ...clean,
      [BOSS_TECH_DOOR_ADAPTER]: 'await binding.fetch("https://api.anthropic.com/v1/messages", { headers: { authorization: "Bearer " + token } });',
    },
    "open fetch in the tech door adapter": {
      ...clean,
      [BOSS_TECH_DOOR_ADAPTER]: 'await binding.fetch(DOOR); await fetch(url, { headers: { authorization: "Bearer " + token } });',
    },
    "global fetch in the tech door adapter": {
      ...clean,
      [BOSS_TECH_DOOR_ADAPTER]: 'await globalThis.fetch(url, { headers: { authorization: "Bearer " + token } });',
    },
    "bearer-token model call": {
      ...clean,
      "src/client/sneaky.tsx": 'await fetch(url, { headers: { authorization: "Bearer " + key } });',
    },
    // The P16 exemption must not become a hiding place: a real vendor SDK import in the same
    // file as a legitimate adapter import is still a breach.
    "real SDK import alongside a legitimate adapter import": {
      ...clean,
      "src/worker/ai/routing.ts":
        'import { createOpenRouterAdapter } from "./providers/openRouter";\nimport OpenAI from "openai";',
    },
  };
  for (const [name, files] of Object.entries(cases)) {
    if (checkSources(files).length === 0) failures.push(`violating fixture NOT caught: ${name}`);
  }
  return { failures, caseCount: Object.keys(cases).length };
}

if (process.argv.includes("--self-test")) {
  const { failures, caseCount } = selfTest();
  if (failures.length > 0) {
    console.error("SELF-TEST FAILED:");
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(
    `SELF-TEST PASSED: clean fixtures pass; all ${caseCount} violating fixtures are caught.`,
  );
  process.exit(0);
}

const realTree = scanRealTree();
const scannedCount = Object.keys(realTree).length;
// A scan that finds nothing to check is not a pass — it is a scan that stopped reaching its own
// target. If SRC_DIR is ever renamed, moved, or the walk silently returns nothing, this used to
// print "PASSED" having examined zero files. Reproduced 2026-09: pointing the scan at an empty
// directory still printed "AI BOUNDARY SCAN PASSED". A guard on the count, not just the content.
if (scannedCount === 0) {
  console.error(`AI BOUNDARY SCAN FAILED — examined 0 source files under ${path.relative(ROOT, SRC_DIR)}.`);
  console.error("A scan that checks nothing is not a passing scan. Confirm SRC_DIR resolves to the real");
  console.error("source tree before trusting this result.");
  process.exit(1);
}
const violations = checkSources(realTree);
if (violations.length > 0) {
  console.error("AI BOUNDARY SCAN FAILED — direct-provider-call violations:");
  for (const v of violations) console.error(`  ✗ ${v}`);
  // What to do about it. A scan that names the breach and not the fix costs more than it saves:
  // the reader who trips this is usually the one who least knows where the boundary is.
  console.error("\nEvery model call goes through run_ai(src/worker/ai/runAi.ts), which applies the");
  console.error("privacy mode, the cost mode, the egress rules and the spend record. If the provider");
  console.error("is genuinely new, add an adapter under src/worker/ai/providers/ and reach it from");
  console.error("run_ai — never from a service. A call that skips run_ai skips all four of those.");
  process.exit(1);
}
console.log("AI BOUNDARY SCAN PASSED: no provider SDK imports, model API hostnames, or bearer-token model calls outside src/worker/ai/providers/.");
