import type { ProviderRequest } from "./providers/types";

/**
 * EVERY STRING A MODEL IS SENT, IN ONE PLACE (third review of PR #657, F1: the run's purpose, which every adapter sends
 * as its system prompt, was never fenced or masked).
 *
 * `ProviderRequest` is the only thing an adapter receives, and runAi builds it in one place (`executeAttempt`). Each of
 * its fields is sorted here into text a model or vendor reads and everything else. The fence reads `promptTexts` when
 * it classifies a run and again at the wire door before any adapter is called, so a field that reaches a vendor is a
 * field the fence has read. A NEW FIELD DOES NOT COMPILE until it is sorted below (`_EVERY_FIELD_SORTED`), and
 * tests/lpFenceModelPlan.test.ts reads providers/types.ts to prove the same at test time.
 */
export const PROMPT_TEXT_FIELDS = ["purpose", "inputs", "images", "documents", "responseSchema", "capabilityRequirement"] as const;
/** Fields no vendor reads as text: the model id, a local verifier, a token cap and a deadline. */
export const NOT_PROMPT_TEXT_FIELDS = ["model", "verify", "maxOutputTokens", "deadlineMs"] as const;

type Sorted = (typeof PROMPT_TEXT_FIELDS)[number] | (typeof NOT_PROMPT_TEXT_FIELDS)[number];
// Fails to compile when ProviderRequest gains a field that is in neither list, or a list names a field it lacks.
const _EVERY_FIELD_SORTED: [Exclude<keyof ProviderRequest, Sorted>, Exclude<Sorted, keyof ProviderRequest>] extends [never, never] ? true : never = true;
void _EVERY_FIELD_SORTED;

/** The text of every prompt field of a request (or of the run that will become one): what the fence must read. */
export function promptTexts(req: Partial<Pick<ProviderRequest, (typeof PROMPT_TEXT_FIELDS)[number]>>): string[] {
  const out: string[] = [];
  if (typeof req.purpose === "string") out.push(req.purpose);
  for (const input of req.inputs ?? []) out.push(String(input ?? ""));
  // A picture's or a file's label is sent as its name (openRouter's `filename`, the seat's attachment label).
  for (const image of req.images ?? []) out.push(String(image.label ?? ""));
  for (const doc of req.documents ?? []) out.push(String(doc.label ?? ""));
  if (req.responseSchema) out.push(req.responseSchema.name, JSON.stringify(req.responseSchema.schema));
  if (typeof req.capabilityRequirement === "string") out.push(req.capabilityRequirement);
  return out;
}
