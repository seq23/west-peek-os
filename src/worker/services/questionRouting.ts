import type { Env } from "../env";
import type { Actor } from "./authorize";
import { z } from "zod/v4";
import { readStructured, structuredOutput } from "../ai/structuredOutput";
import { runAi } from "../ai/runAi";
import { personaPrompt } from "../../shared/registry/aiEmployeePersonas";
import { kindHost } from "../../shared/work/kindHosts";
import { chiefOfStaffFor } from "../../shared/work/chiefOfStaff";
import { PARTNER_ANSWER_MAX } from "../../shared/work/blocks";

/**
 * WHOEVER OWNS THE KIND ANSWERS FIRST (Addendum 12, 22 Sep 2026).
 *
 * Her question: shouldn't `QUESTION_NEEDS_REPLY` (Addendum 10) try the right AI employee first —
 * "each page has someone who can answer questions about it" — rather than every question landing
 * on her directly? `askLiveHelp`/`askRoom` (`services/liveHelp.ts`, `services/meetingRoom.ts`) are
 * the real, working "ask an AI employee, get a grounded answer" shape in this repo — grounded in
 * the employee's actual persona (`personaPrompt`), never a generic response. Both are meeting-
 * scoped, so this is the same shape lifted out for a card that has no meeting: the persona, the
 * question, a strict answer format, a real model call, nothing invented.
 *
 * THE SAME "WHEN IN DOUBT, DON'T GUESS" POSTURE AS THE INTAKE CLASSIFIER
 * (`webPropertyChange.ts`'s `defaultClassifyActionability`). A wrong guessed answer reaching a
 * partner is worse than the current behaviour of asking her — she is the fallback, and she is
 * always available. So the prompt asks the model to bias hard toward NOT confident, and the parser
 * repeats that bias: anything it cannot read cleanly as "yes, confident" is read as not confident,
 * the same way `parseActionabilityVerdict` reads anything it cannot parse as the safer default.
 *
 * WHAT "CONFIDENCE" MEANS HERE, DECIDED RATHER THAN LEFT OPEN. Not a numeric score — a model
 * inventing "0.82 confident" would be pseudo-precision with nothing behind it, and this repo's own
 * classifier (`ACTIONABILITY_VERDICTS`) already establishes the pattern for a boundary that gates
 * real infrastructure: a categorical, self-reported `confident` boolean in a checked JSON shape, read
 * strictly, with the prompt spelling out what "yes" is supposed to mean ("you would stake your name
 * on it"). That is auditable and testable the same way the three-way classifier is; a float would
 * be neither.
 */

export interface QuestionAnswerInput {
  cardId: string;
  firmScope: string;
  /** `work_card.kind` — looked up against `kindHosts.ts`, never assumed by the caller. */
  kind: string | null;
  cardTitle: string;
  /** The partner's own words — the question actually asked. */
  question: string;
  /** What the card itself records right now (preview link, what is being built, what is still to come). Answered from first. */
  facts?: string[];
  /**
   * The partner who wrote, by full name. A kind with no registered owner goes to THEIR chief of staff
   * (Walker for Scooter, Wren for Sequoia), never to nobody (2 Nov 2026: a reply on a Productions card
   * reached "no owning employee" and sat unread for 11 days).
   */
  partnerName?: string | null;
}

export interface QuestionAnswerResult {
  /** The kind's host, or the partner's chief of staff when the kind has none. */
  employeeName: string | null;
  employeeId: string | null;
  confident: boolean;
  /** Set only when `confident` is true. */
  answer: string | null;
  /** One short sentence either way — for the audit event and, on escalation, the block detail. */
  reason: string;
  aiRunId: string | null;
  /** The model read the question as asking where the work stands or where to see it. Absent is unknown. */
  asksWhereItStands?: boolean;
}

/** The seam a test proves the ROUTING through, without a model — same shape as `ActionabilityClassifier`. */
export type QuestionAnswerer = (
  env: Env,
  input: QuestionAnswerInput & { employee: { id: string; name: string; role: string } },
) => Promise<{ confident: boolean; answer: string | null; reason: string; aiRunId: string | null; asksWhereItStands?: boolean }>;

/** THE ANSWERER'S REPLY, AS FIELDS (22 Nov 2026, engineering sweep row 6): checked at the AI boundary, never read from prose. */
export const QUESTION_ANSWER_OUTPUT = structuredOutput(
  "question_answer",
  z.object({
    confident: z.boolean().describe("true only when you would stake your name on the answer exactly as written"),
    answer: z.string().nullable().describe("your answer, in your own voice, only when confident; otherwise null"),
    reason: z.string().describe("one short sentence either way"),
    asks_where_it_stands: z.boolean().describe("true only when the question asks where the work stands, when it will be ready, or where to see it, whatever your confidence"),
  }),
);

/** Read from the checked fields. Anything unreadable, or "not confident", reads as not confident. */
export function parseQuestionAnswer(outputText: string | null | undefined): { confident: boolean; answer: string | null; reason: string; asksWhereItStands?: boolean } {
  const text = (outputText ?? "").trim();
  const read = readStructured(QUESTION_ANSWER_OUTPUT, text);
  const reason = (read?.reason ?? "").trim().slice(0, 400);
  if (!read || !read.confident) {
    return {
      confident: false,
      // Read and said no is false; nothing read is absent, and only then does the caller fall back.
      ...(read ? { asksWhereItStands: read.asks_where_it_stands } : {}),
      answer: null,
      reason: reason || (text ? `could not read a confident answer. Raw: "${text.slice(0, 200)}"` : "the model returned nothing"),
    };
  }
  const answer = (read.answer ?? "").trim().slice(0, 2000);
  if (!answer) {
    // Said yes but gave nothing to send — treated as not confident. A confident answer with no
    // text is a malformed reply, never something a partner should receive.
    return { confident: false, answer: null, reason: "said confident but gave no answer text — treated as not confident" };
  }
  return { confident: true, answer, reason: reason || "(no reason given)" };
}

/**
 * THE ANSWER MUST COME IN ITS SHAPE, OR THE NEXT ROUTE IS ASKED (14 Nov 2026). Walker's recommendation to Scooter came
 * back from the Mac's seat as bullets with no header, and a good answer became a notice. The boundary now refuses any
 * reply that is not the JSON shape; this adds the one rule the shape cannot say: confident with no answer text is a
 * reply the router walks past, never a silent no.
 */
export function questionAnswerFormatProblem(text: string): string | null {
  const read = readStructured(QUESTION_ANSWER_OUTPUT, text);
  if (!read) return "the reply is not the question_answer shape";
  if (read.confident && !(read.answer ?? "").trim()) return "confident with no answer text";
  return null;
}

/** THE DEFAULT ANSWERER — one model call, grounded in the owning employee's real persona. */
const defaultAnswerQuestion: QuestionAnswerer = async (env, input) => {
  const actor: Actor = { type: "AI", aiEmployeeId: input.employee.id, roles: [], firmScopes: [input.firmScope] };
  const { run } = await runAi(env, {
    purpose: `${input.employee.name} tries to answer a partner's question on a ${input.kind ?? "work"} card before it reaches Sequoia`,
    actor,
    inputs: [
      [
        personaPrompt(input.employee.name, input.employee.role),
        "",
        "A partner asked a plain question on a work card in a domain you own. Read it and decide, in " +
          "your own judgement, whether you genuinely know the answer — never guess, never invent a " +
          "fact, a number or a date to appear complete.",
        "",
        `CARD: ${input.cardTitle}`,
        ...(input.facts?.length ? [`WHAT THE CARD ITSELF RECORDS RIGHT NOW (true; when the question is about this job, answer from these and be confident):\n${input.facts.map((f) => `- ${f}`).join("\n")}`] : []),
        `THE QUESTION, IN THE PARTNER'S OWN WORDS:\n"""\n${input.question.slice(0, PARTNER_ANSWER_MAX)}\n"""`,
        "",
        "WHEN THEY ASK FOR YOUR VIEW (which to lead with, how to approach someone, what you would do), " +
          "your recommendation and its reason, drawn from what the card records, is an answer you can " +
          "stake your name on: give it, say it is your recommendation and that the call is theirs, and " +
          "never state a fact the card does not record. What the partner tells you in the message is " +
          "given: build on it, never ask to verify it. Only a fact you would have to supply yourself " +
          "and do not have is a reason to say no.",
        "",
        "FOR A QUESTION OF FACT, BIAS HARD TOWARD NOT CONFIDENT. Sequoia is the fallback and she is always available — a wrong " +
          "guessed answer reaching a partner is worse than her answering it herself. Say confident " +
          "only when you would stake your name on the answer exactly as written; anything short of that " +
          "is not confident, whatever the reason.",
        "",
        "Answer with whether you are confident, your answer only if you are (null otherwise), one short reason either way, and whether the question asks where the work stands or where to see it.",
      ].join("\n"),
    ],
    sensitivity: "INTERNAL" as never,
    budgetContext: { judgement: true, expectedOutputTokens: 300 },
    output: QUESTION_ANSWER_OUTPUT,
    verify: questionAnswerFormatProblem,
    routing: { category: "OPERATIONS", taskClass: "question-routing-answer", workCardId: input.cardId },
  });
  if (run.status !== "COMPLETED" || !run.output_text) {
    return { confident: false, answer: null, reason: `no answer available (${run.failure_reason ?? run.status})`, aiRunId: run.id };
  }
  const parsed = parseQuestionAnswer(run.output_text);
  return { ...parsed, aiRunId: run.id };
};

/**
 * Try the employee who owns this card's KIND before anybody escalates to her.
 *
 * A kind with no registered host is tried by the partner's chief of staff (never nobody). Refuses
 * to try anyone when that employee is not ACTIVE — the same "status is not assumed, it comes from the database" rule `pageHosts.ts` holds
 * for a page host. Either way this returns `confident: false` rather than throwing, so the caller's
 * fallback (the existing `a_question_for_you` block) is always the safe default path.
 */
export async function answerQuestionForCard(
  env: Env,
  input: QuestionAnswerInput,
  answer: QuestionAnswerer = defaultAnswerQuestion,
): Promise<QuestionAnswerResult> {
  // A kind with no fixed owner is the writing partner's chief of staff's: someone always tries it.
  const host = kindHost(input.kind) ?? { name: chiefOfStaffFor(String(input.partnerName ?? "")) };
  const emp = await env.WP_OS_DB.prepare("SELECT id, name, role, status FROM ai_employee WHERE name = ?1")
    .bind(host.name)
    .first<{ id: string; name: string; role: string; status: string }>();
  if (!emp || emp.status !== "ACTIVE") {
    return {
      employeeName: host.name,
      employeeId: emp?.id ?? null,
      confident: false,
      answer: null,
      reason: emp ? `${emp.name} is ${emp.status.toLowerCase()}, not available to answer` : `nobody named ${host.name} is employed`,
      aiRunId: null,
    };
  }
  const out = await answer(env, { ...input, employee: emp });
  return { employeeName: emp.name, employeeId: emp.id, confident: out.confident, answer: out.confident ? out.answer : null, reason: out.reason, aiRunId: out.aiRunId, asksWhereItStands: out.asksWhereItStands };
}
