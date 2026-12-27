import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { partnerByName } from "../src/shared/registry/partners";
import { HOME_FIRM_SCOPE } from "../src/worker/services/authorize";
import { sendPartnerEmail, sendPartnersEmail, sendPartnersLetter } from "../src/worker/services/execEmail";

/**
 * SCOOTER IS UNCHANGED (26 Dec 2026). The gate on the owner's inbox must not alter one word of what reaches him. The
 * snapshot beside this file was recorded on the code BEFORE the gate (origin/main) and is checked against it after.
 * Kinds that are held for her are used on purpose: they are the ones that could take his copy down with hers.
 */

const HER = partnerByName("Sequoia")!.email;
const HIM = partnerByName("Scooter")!.email;

let t: TestDb;
let env: Env;
const posted: Array<Record<string, unknown> & { to: string[]; cc?: string[] }> = [];

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).includes("api.resend.com")) throw new Error(`unexpected fetch in test: ${String(url)}`);
    posted.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ id: `re_${posted.length}` }), { status: 200 });
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

/** Everything he reads, with the run's own ids and dates taken out. Who else is on the To line is not his mail. */
function his(payload: Record<string, unknown> & { to: string[]; cc?: string[] }): unknown {
  const { to, cc, ...rest } = payload;
  const scrubbed = JSON.stringify(rest)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>")
    .replace(/\b[a-z]{2,6}_[0-9a-f]{12,}\b/g, "<id>")
    .replace(/\b[0-9a-f]{16,}\b/g, "<id>")
    .replace(/\b20\d\d-\d\d-\d\d(T[\d:.]+Z)?\b/g, "<date>");
  return { heIsOn: to.includes(HIM) ? "to" : (cc ?? []).includes(HIM) ? "cc" : "nothing", ...(JSON.parse(scrubbed) as object) };
}

const email = (employee: "Wren" | "Walker", what: string) => ({ employee, what, tldr: "A test note.", sections: [{ label: "What to know", bullets: ["One line."] }, { label: "Your call", bullets: ["Nothing."] }], details: null });

describe("every notice to Scooter is the same before and after the gate", () => {
  it("one-partner notes, both-partner notes and plain letters reach him word for word", async () => {
    for (const [kind, what] of [["receipt", "got it, on it"], ["progress", "your site change is being built"], ["question", "which photo should go first?"], ["stuck_note", "your site change stopped"], ["relay", "a note from Walker"], ["request_result", "your site change is live"]] as const) {
      expect(await sendPartnerEmail(env, { kind, to: HIM, email: email("Walker", what), objectType: "work_card", objectId: `wc_s_${kind}`, firmScope: HOME_FIRM_SCOPE, actorId: "aie_walker" }), what).toMatchObject({ sent: true });
    }
    expect(await sendPartnersEmail(env, { kind: "daily_note", to: [HER, HIM], email: email("Wren", "what happened today"), objectType: "deliverable", objectId: "dlv_s_1", firmScope: HOME_FIRM_SCOPE, actorId: "aie_wren" })).toMatchObject({ sent: true });
    expect(await sendPartnersLetter(env, { kind: "progress", to: [HER, HIM], employee: "Wren", subject: "Where the site stands", text: "The new page for the site is built and checked on the preview link.\n\nThe contact form sends, the photos load on a phone and on a laptop, and nothing else on the site changed.\n\nIt goes live once the checks pass, and you will get the live address then.\n\n— Wren", objectType: "work_card", objectId: "wc_s_letter", firmScope: HOME_FIRM_SCOPE, actorId: "aie_wren" })).toMatchObject({ sent: true });

    const reachedHim = posted.filter((p) => p.to.includes(HIM) || (p.cc ?? []).includes(HIM));
    expect(reachedHim).toHaveLength(8);
    expect(reachedHim.map(his)).toMatchSnapshot();
  });
});
