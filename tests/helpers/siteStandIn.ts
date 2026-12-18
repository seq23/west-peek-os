import { replyIntent } from "./aiShapes";
import { askReadingAnswer } from "./askReadingStandIn";

/**
 * A STAND-IN for the model's read of which site an email is about, in tests (9 Dec 2026). Since the site comes from the
 * model's read of the whole email (`dealIntake.ts#openAssignmentCard`, `emailRouting.ts#siteCardDecision`), a test that
 * files or routes a site job needs a reader that answers `sites`, as the model would. Test-only: nothing in src/ imports it.
 *
 * Imports nothing from src/ (only types), so `vi.mock` of `runAi` can load it without a cycle.
 *
 * `plainSites` reads a plain fixture the way a careful model does: the listed sites whose host or listed name the
 * partner's own words use, never a signature's (the lines after a sign-off are not his words about the work).
 */
export function plainSites(text: string, list: string, hints = ""): string[] {
  const words = ownWords(text).toLowerCase();
  const out: string[] = [];
  // His own names for a site, from his profile, as the hints line gives them: '"top barz", "tb" means voting.topbarz.xyz'.
  const profile = /names he uses for sites \(his profile\): ([^\n]*?)(?:; his open|$)/.exec(hints)?.[1] ?? "";
  const named = profile.split(/;\s*/).map((part) => /^(.*) means (\S+)$/.exec(part.trim())).filter((m): m is RegExpExecArray => !!m);
  const lines = [...list.split("\n"), ...named.map((m) => `- ${m[2]} (repo -): also called ${m[1]}`)];
  for (const line of lines) {
    const m = /^- (\S+) \(repo [^)]*\)(?:: also called (.*))?$/.exec(line.trim());
    if (!m) continue;
    const names = [m[1]!, ...[...(m[2] ?? "").matchAll(/"([^"]+)"/g)].map((n) => n[1]!)];
    if (!out.includes(m[1]!) && names.some((n) => new RegExp(`(?<![\\w@.-])${n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(words))) out.push(m[1]!);
  }
  // A site that is not listed but that his own words are about: its host as written (the prompt asks this of the model).
  // An address, a file name or a Google/GitHub link is not a site.
  const known = lines.map((l) => /^- (\S+) /.exec(l.trim())?.[1]).filter((h): h is string => !!h);
  for (const m of words.matchAll(/(?<![\w@.-])((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(?![\w-])/g)) {
    const host = m[1]!.replace(/^www\./, "");
    if (/\.(?:png|jpe?g|gif|svg|pdf|docx?|xlsx?|csv|txt|md|json|zip|mp[34]|mov|html?)$/.test(host)) continue;
    if (/(^|\.)(github\.com|google\.com|googleapis\.com|pages\.dev|workers\.dev|gmail\.com)$/.test(host)) continue;
    if (!known.some((k) => k === host || host.endsWith(`.${k}`)) && !out.includes(host)) out.push(host);
  }
  return out;
}

/** The words above a sign-off block ("Sequoia Taylor\nGeneral Partner\n…"): a test fixture's signature starts at a line naming a person and title. */
function ownWords(text: string): string {
  const lines = text.split("\n");
  const cut = lines.findIndex((l, i) => i > 0 && /^(?:--\s*|sequoia taylor|scooter taylor|best,?|thanks,?)$/i.test(l.trim()));
  return (cut > 0 ? lines.slice(0, cut) : lines).join("\n");
}

type RunAi = typeof import("../../src/worker/ai/runAi");

/**
 * The same stand-in at the model call, for tests that go through the real door (`handleInboundEmail`), which has no
 * reader to inject:
 *
 *   vi.mock("../src/worker/ai/runAi", async (orig) => (await import("./helpers/siteReader")).withSiteRead(await orig()));
 *
 * Only the read of a new email that is shown a site list is answered here; every other call goes to the real `runAi` unchanged.
 */
export function withSiteRead(actual: RunAi): RunAi {
  return {
    ...actual,
    runAi: (async (env: Parameters<RunAi["runAi"]>[0], input: Parameters<RunAi["runAi"]>[1]) => {
      const prompt = (input as { inputs?: string[] }).inputs?.join("\n") ?? "";
      const reading = askReadingAnswer(prompt);
      if (reading !== null) return { run: { id: "run_ask_reading_stand_in", status: "COMPLETED", output_text: reading, failure_reason: null } } as never;
      const list = /\nThe sites:\n([\s\S]*?)\nHints \(not the answer\)/.exec(prompt)?.[1];
      const words = /"""\n([\s\S]*?)\n"""/.exec(prompt)?.[1];
      const hints = /\nHints \(not the answer\): ([^\n]*)/.exec(prompt)?.[1] ?? "";
      // Only the read of a NEW email (the door's, the follow-up router's) is answered here; a reply's read goes on as before.
      const newEmail = prompt.includes("a new email to the firm's operating system (os@)");
      if (list === undefined || words === undefined || !newEmail) return actual.runAi(env, input);
      // An email that speaks to a chief by name is theirs, as the door's prompt asks of the model.
      const chief = /\n\s*(?:hey |hi )?(wren|walker)\b/i.exec(`\n${words}`)?.[1]?.toLowerCase();
      const who = chief ? { door: "ROUTE" as const, seat: chief === "wren" ? "Wren" : "Walker" } : { door: "BUILD" as const, buildIn: "EXISTING" as const };
      const sites = plainSites(words, list, hints);
      const soleJobId = /\nOpen website jobs:\n([^\n]+)\n\n/.exec(prompt)?.[1]?.split(": ", 1)[0];
      const websiteJob = sites.length === 0 ? soleJobId : undefined;
      return { run: { id: "run_site_stand_in", status: "COMPLETED", output_text: replyIntent({ intent: "CONTINUE", ...who, reason: "stand-in read", sites, websiteJob }), failure_reason: null } } as never;
    }) as RunAi["runAi"],
  };
}
