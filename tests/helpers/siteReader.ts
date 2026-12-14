import { replyIntent } from "./aiShapes";
import { plainSites } from "./siteStandIn";
import { parseReplyIntent, type ReplyIntentReader } from "../../src/worker/services/replyIntent";

/**
 * A reader for `readWords`: answers `sites` (fixed, or picked from the words) whenever a site list is shown, and
 * otherwise answers as `base` does, or as a plain continue on a build.
 */
export function readsSites(pick?: string[] | ((text: string) => string[]), base?: ReplyIntentReader): ReplyIntentReader {
  return async (env, input) => {
    const read = base ? await base(env, input) : { ...parseReplyIntent(replyIntent({ intent: "CONTINUE", door: "BUILD", buildIn: "EXISTING", reason: "stand-in read" }), input.text), aiRunId: null };
    if (!input.sites) return read;
    const sites = pick === undefined ? plainSites(input.text, input.sites.list, input.sites.hints) : typeof pick === "function" ? pick(input.text) : pick;
    return { ...read, source: "MODEL" as const, sites };
  };
}

/** A chief's read that gives the email to `seat`. */
export const givesTo = (seat: string): ReplyIntentReader => async (_env, input) => ({ ...parseReplyIntent(replyIntent({ door: "ROUTE", seat, reason: `it is for ${seat}` }), input.text), aiRunId: null, chief: "aie_wren" });
