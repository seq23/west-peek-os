import { questionAnswer } from "./helpers/aiShapes";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import * as ai from "../src/worker/ai/runAi";
import type { Env } from "../src/worker/env";
import { answerQuestionForCard, questionAnswerFormatProblem, type QuestionAnswerer } from "../src/worker/services/questionRouting";

/**
 * `answerQuestionForCard` — the routing half of Addendum 12, independent of any one card kind's
 * runner. Escalation (the safe default) is proven here for every reason it can fire BEFORE the
 * model is ever asked: no registered kind host, and a registered host who is not ACTIVE. The
 * model-call path itself (confident vs. not, and what reaches the partner) is proven end to end
 * against a real `WEB_PROPERTY_CHANGE` card in `tests/intakeActionability.test.ts`, alongside the
 * classifier it sits behind.
 */

let t: TestDb;
let env: Env;

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
});

afterAll(async () => {
  await disposeTestDb(t);
});

const shouldNeverBeCalled: QuestionAnswerer = async () => {
  throw new Error("the model must not be asked when there is no ACTIVE host to ask it as");
};

describe("answerQuestionForCard — escalates before ever asking a model, when there is nobody real to ask", () => {
  it("a kind with no registered host goes to the writing partner's chief of staff, never to nobody (2 Nov 2026: 11 days unread)", async () => {
    const asked: string[] = [];
    const answerer: QuestionAnswerer = async (_e, input) => (asked.push(input.employee.name), { confident: true, answer: "The list goes out Monday.", reason: "on the card", aiRunId: null });
    const scooter = await answerQuestionForCard(
      env,
      { cardId: "wc_test", firmScope: "west-peek", kind: "PRODUCTIONS_MONTHLY", cardTitle: "t", question: "when do the leads come?", partnerName: "Scooter Taylor" },
      answerer,
    );
    expect(scooter.employeeName).toBe("Walker");
    expect(scooter.confident).toBe(true);
    expect(scooter.answer).toBe("The list goes out Monday.");
    const sequoia = await answerQuestionForCard(env, { cardId: "wc_test", firmScope: "west-peek", kind: "ARTIFACT", cardTitle: "t", question: "what does this do?", partnerName: "Sequoia Taylor" }, answerer);
    expect(sequoia.employeeName).toBe("Wren");
    expect(asked, "the chief of staff is really asked").toEqual(["Walker", "Wren"]);
  });

  it("a null kind from an unknown writer still has someone to try it", async () => {
    const out = await answerQuestionForCard(env, { cardId: "wc_test", firmScope: "west-peek", kind: null, cardTitle: "t", question: "?" }, async () => ({ confident: false, answer: null, reason: "not sure", aiRunId: null }));
    expect(out.confident).toBe(false);
    expect(out.employeeName).toBe("Wren");
  });

  it("a registered host who is not ACTIVE right now is not confident, and the model is never called", async () => {
    // Deactivated by hand rather than assumed from a fresh firm's seed state — the point under
    // test is "status is not assumed, it comes from the database" (the same rule `pageHosts.ts`
    // holds a page host to), whatever Porter's status happens to default to elsewhere.
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'INACTIVE' WHERE id = 'aie_porter'").run();
    const before = await env.WP_OS_DB.prepare("SELECT status FROM ai_employee WHERE id = 'aie_porter'").first<{ status: string }>();
    expect(before?.status).toBe("INACTIVE");

    const out = await answerQuestionForCard(
      env,
      { cardId: "wc_test", firmScope: "west-peek", kind: "WEB_PROPERTY_CHANGE", cardTitle: "t", question: "is the preview link live?" },
      shouldNeverBeCalled,
    );
    expect(out.confident).toBe(false);
    expect(out.answer).toBeNull();
    expect(out.employeeName).toBe("Porter");
    expect(out.reason).toContain("not available to answer");
  });

  it("once Porter is ACTIVE, the model IS asked — and his real answer comes back through", async () => {
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_porter'").run();
    let sawEmployeeName = "";
    const out = await answerQuestionForCard(
      env,
      { cardId: "wc_test", firmScope: "west-peek", kind: "WEB_PROPERTY_CHANGE", cardTitle: "t", question: "is the preview link live?" },
      async (_e, input) => {
        sawEmployeeName = input.employee.name;
        return { confident: true, answer: "Yes, it's live now.", reason: "checked the branch's deploy status", aiRunId: null };
      },
    );
    expect(sawEmployeeName).toBe("Porter");
    expect(out.confident).toBe(true);
    expect(out.answer).toBe("Yes, it's live now.");
    expect(out.employeeName).toBe("Porter");
    expect(out.employeeId).toBe("aie_porter");
  });
});

describe("an answer without its format walks to the next route, never reads as a no (14 Nov 2026)", () => {
  it("Walker's bullets (prose, not the question_answer shape) are refused, so the router asks the next lane", () => {
    const bullets = "- **Cold (MDRC, ServiceSource): open on their news, give one line of proof.**\n- **Warm (Enterprise): lead with the relationship.**\nREASON: This is a request for my view.";
    expect(questionAnswerFormatProblem(bullets)).not.toBeNull();
    expect(questionAnswerFormatProblem(questionAnswer({ confident: true, answer: "", reason: "r" }))).not.toBeNull();
  });
  it("a well-formed yes or no passes", () => {
    expect(questionAnswerFormatProblem(questionAnswer({ confident: true, answer: "Lead with the vision.", reason: "r" }))).toBeNull();
    expect(questionAnswerFormatProblem(questionAnswer({ confident: false, reason: "no email on the card" }))).toBeNull();
  });
});


it("includes the end of a long partner question in the answer prompt", async () => {
  const ending = "Can you confirm which draft we should use?";
  const question = `${"Here is some project context. ".repeat(80)}${ending}`;
  await env.WP_OS_DB.prepare(
    "INSERT INTO work_card (id, title, state, priority, privacy_label, firm_scope, created_by) VALUES ('wc_long_question', 'Example draft', 'DONE', 'NORMAL', 'INTERNAL', 'west-peek', 'test')",
  ).run();
  const runAi = vi.spyOn(ai, "runAi");
  try {
    await answerQuestionForCard(env, { cardId: "wc_long_question", firmScope: "west-peek", kind: null, cardTitle: "Example draft", question });
    expect(runAi.mock.calls[0]?.[1].inputs[0]).toContain(question);
  } finally {
    runAi.mockRestore();
  }
});
