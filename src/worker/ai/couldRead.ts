/**
 * THE MODEL SAYS WHETHER IT READ IT (28 Dec 2026). Required in both answers about a partner's words (the reply's
 * intent and the first read of an email), so a refusal, an error or unreadable words are told by the model that met
 * them, never guessed from how it worded them. A leaf module: both readers import it at load.
 */
import { z } from "zod/v4";

export const COULD_READ = z.boolean().describe("true only when you really read their words and judged them in this answer. false when you could not or would not: a refusal, an error, or words that are garbled or never reached you. When false, nothing else in your answer is used");

export const COULD_READ_LINE = "could_read comes first. true only when you really read what they wrote and judged it. If you cannot or will not, for any reason, answer could_read false: nothing is then closed or acted on, and someone else reads it. Never report that there is nothing to do for words you did not read.";
