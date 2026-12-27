/**
 * THE ONE LIST OF WHAT WREN MAY NOT PUBLISH BY HERSELF (approved plan, 26 Dec 2026).
 *
 * An own repair (scripts/chiefs/own-repair.mjs) lands with no partner's words, so a change to any of these never goes
 * that way, however harmless the files beside it are:
 *   · "owner": the agents' own limits and safety checks, authority and approval gates, outgoing mail, both-partners
 *     checks, .github, vault and permissions, migrations, price and lock-in rules, the fund deck, LP and legal text.
 *     It stays for a partner.
 *   · "second_read": private-data routing. It goes by itself only after Simone passed that exact head.
 *
 * This file, the judge and the merge pin are all under scripts/chiefs/, which the list holds: it protects itself.
 * The names are matched as whole words of a path, never as a guess at what a change means; a model judges that
 * (own-repair.mjs). Widen it freely. Narrowing it is a change to the agents' own limits: her decision.
 */
import { protectedChiefPath } from "./chief-signoff.mjs";

/** west-peek-os only: the files that decide which model may read private text. */
const SECOND_READ = [
  /^src\/shared\/ai\//,
  /^src\/worker\/ai\//,
  /^src\/shared\/privacy\.ts$/,
  /^src\/worker\/services\/providerRouter\.ts$/,
  /^scripts\/lib\/(?:model-roles|private-proof)(?:\.d)?\.m?t?s$/,
];

/** Any file or folder whose name starts with a dot: .github, .claude, .codex, .env and the rest. */
const HIDDEN = /(?:^|\/)\./;
const FOLDERS = /(?:^|\/)(?:migrations|legal)\//;
/** West Peek OS folders whose whole contents are limits, gates, outgoing mail or instructions to the agents. */
const OS_FOLDERS = /^(?:scripts\/(?:chiefs|claimer|vault|validate|seed|lib|ci|deploy)\/|skills\/|docs\/plans\/|src\/shared\/(?:chiefs|policy|governance|email|tlc|community|approvals|fund|deck|registry|intake|work)\/|src\/worker\/effects\/)/;
/**
 * West Peek OS files that are a gate, a limit, a way out or the schedule, whose names carry none of the words below.
 * Each must exist (tests/chiefOwnRepair.test.ts): a rename cannot drop one from the list unseen.
 */
export const OS_GATE_FILES = Object.freeze([
  "src/worker/index.ts", "src/worker/events.ts",
  // Which tests run at all: a change to either can drop one from CI unseen.
  "vitest.config.ts", "playwright.config.ts", "tests/lanes.json",
  ...["aiRuns", "browserTask", "capabilities", "communityActs", "connectors", "crossOffice", "dutyOverrides", "effects", "emergencyKey",
    "googleConnect", "inboundRead", "instruction", "jobs", "kindRules", "learningClub", "networkAdapter", "noActionPurge", "notifications", "requestMessage",
    "simoneAsk", "webPropertyChange", "workCards", "workforce"].map((name) => `src/worker/services/${name}.ts`),
]);
/** The agents' own written limits and instructions. */
const INSTRUCTIONS = /(?:^|\/)(?:AGENTS|CLAUDE|CODEOWNERS|RUNBOOK)(?:\.md)?$|(?:^|\/)(?:wrangler\.(?:toml|jsonc?)|package(?:-lock)?\.json)$|partner-session-prompt|AUTHORITY_MODEL|AI_GOVERNANCE|PARTNER_SERVICE_RULES/i;

const WORDS = new Set(("auth authz authn authorize authorization authority access permission permissions approval approvals approve approved gate gates guard guards limit limits "
  + "policy policies governance privacy private secret secrets vault token tokens credential credentials password passwords session sessions lockdown safety security "
  + "mail mailbox email emails send sender sends outbound outgoing outside outreach reply replies footer unsubscribe newsletter "
  + "partner partners price prices pricing term terms lock locks payment payments pay paid billing checkout stripe invoice invoices money spend cost budget "
  + "fund funds deck decks lp lps investor investors investment legal consent disclaimer contract contracts deal deals sponsor sponsors tlc ic "
  + "chief chiefs agent agents employee employees persona personas prompt prompts skill skills preview publish land").split(" "));

export const pathWords = (file) => String(file).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** "owner", "second_read" or null (an own repair may carry it). Pure. */
export function repairTier(repo, file) {
  const name = String(file ?? "");
  if (!name) return "owner";
  const os = repo === "west-peek-os";
  if (os && SECOND_READ.some((rule) => rule.test(name))) return "second_read";
  if (HIDDEN.test(name) || FOLDERS.test(name) || INSTRUCTIONS.test(name)) return "owner";
  if (os && (OS_FOLDERS.test(name) || OS_GATE_FILES.includes(name) || protectedChiefPath(name))) return "owner";
  return pathWords(name).some((word) => WORDS.has(word)) ? "owner" : null;
}

/**
 * A pull request's files, each with where it came from when it was renamed: the worst tier of any name wins, so a
 * rename into or out of a protected path is caught. A removed test is a check taken away: the owner's.
 */
export function repairFilesTier(repo, files) {
  if (!Array.isArray(files) || !files.length) return { tier: "owner", held: [] };
  const held = [];
  let tier = null;
  for (const file of files) {
    const removedTest = file.status === "removed" && /(?:^|\/)(?:tests?|e2e|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file.filename);
    for (const name of [file.filename, file.previous_filename].filter(Boolean)) {
      const found = removedTest ? "owner" : repairTier(repo, name);
      if (!found) continue;
      held.push(name);
      if (found === "owner" || tier === null) tier = found;
    }
  }
  return { tier, held };
}
