import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { renderExecEmail, lintExecEmail, type ExecEmailInput } from "../src/shared/email/execEmail";
import { reAskEmail } from "../src/shared/work/blocks";
import { readLocalJobReport } from "../src/shared/work/localJobs";
import { yourYesIsEnough } from "../src/shared/work/partnerOwnership";
import { changeTitle } from "../src/shared/work/porterNotices";
import { porterContext } from "../src/worker/services/porterContext";
import { applyReport, porterNoticeEmail, readWebPropertyChange } from "../src/worker/services/webPropertyChange";
// @ts-expect-error — a plain .mjs script, imported for its one pure function
import { changeNameOf } from "../scripts/duties/web-property-change.mjs";

/**
 * A PREVIEW EMAIL SAYS THE READER'S OWN YES IS ENOUGH, AND ITS SUBJECT NAMES THE CHANGE (her yes, 13 Dec 2026). Scooter
 * got "Change voting.topbarz.xyz: Preview ready" for his beats button and asked Sequoia whether he could approve it.
 */

let t: TestDb;
let env: Env;
const SCOOTER = "scooter@westpeek.ventures";
const SEQUOIA = "sequoia@westpeek.ventures";
const LINE = /Your yes is enough/;

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, {} as Partial<Env>);
});
afterAll(async () => {
  await disposeTestDb(t);
});

let n = 0;
async function beats(asked: string | null, change_name: string | null = "Take me to the beats button", more: { answer?: string; parts?: boolean } = {}): Promise<string> {
  const id = `wc_beats_${++n}`;
  await env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, state, kind, owner_type, owner_id, created_by, requested_by_email, block_answer, firm_scope) VALUES (?1, 'Change voting.topbarz.xyz', 'OPEN', 'WEB_PROPERTY_CHANGE', 'AI', 'aie_porter', 'fu_x', ?2, ?3, 'west-peek')").bind(id, asked, more.answer ?? null).run();
  await env.WP_OS_DB.prepare("INSERT INTO web_property_change (work_card_id, target_repo, property_host, request_text, firm_scope, phase, plan_approved_at, pr_url, check_state, check_green_at, preview_url, preview_only, change_name) VALUES (?1, 'topbarz-voting', 'voting.topbarz.xyz', 'Change voting.topbarz.xyz', 'west-peek', 'BUILD', '2026-12-13T10:00:00Z', 'https://github.com/x/y/pull/1', 'GREEN', '2026-12-13T11:00:00Z', 'https://abc.topbarz-voting.pages.dev', 1, ?2)").bind(id, change_name).run();
  if (more.parts) for (const [i, r] of ["site-a", "site-b"].entries()) await env.WP_OS_DB.prepare("INSERT INTO web_property_change_part (work_card_id, position, repo, property_host, pr_url, preview_url) VALUES (?1, ?2, ?3, ?4, ?5, ?6)").bind(id, i, r, `${r}.example`, `https://github.com/x/${r}/pull/1`, `https://abc.${r}.pages.dev`).run();
  return id;
}
async function rendered(id: string) {
  const e = (await porterNoticeEmail(env, id, "PREVIEW"))!;
  const input = { employee: "Porter", ...e } as ExecEmailInput;
  const out = renderExecEmail(input);
  expect(lintExecEmail(out.subject, out.text)).toEqual([]);
  return { e, ...out };
}

describe("the reader's own yes is enough, by name", () => {
  it("Scooter reads it about Sequoia, beside the reply instruction at the top", async () => {
    const { text } = await rendered(await beats(SCOOTER));
    const top = text.split("\n").find((l) => l.includes('Reply "approved"'))!;
    expect(top).toContain("Your yes is enough, no need to check with Sequoia");
    expect(text.match(/Your yes is enough/g)).toHaveLength(1);
  });

  it("Sequoia reads it about Scooter", async () => {
    expect((await rendered(await beats(SEQUOIA))).text).toContain("Your yes is enough, no need to check with Scooter");
  });

  it("anyone else, or nobody, gets no such line", async () => {
    for (const who of ["info@westpeek.ventures", "scooter@westpeek.ventures.evil.com", "Scooter", null]) {
      expect(yourYesIsEnough(who), String(who)).toBeNull();
      const { text } = await rendered(await beats(who));
      expect(text).toContain('Reply "approved"');
      expect(text).not.toMatch(LINE);
    }
  });

  it("nothing is being approved yet: the line stays out", async () => {
    const { text } = await rendered(await beats(SCOOTER, "Take me to the beats button", { answer: "Please don't ask me to reply approved until I say so. Nothing goes live yet." }));
    expect(text, "the fixture really is the not-asking-yet email").toContain("Nothing to approve yet");
    expect(text).not.toMatch(LINE);
  });

  it("a new preview, one over two sites, and every reminder carry it", async () => {
    const id = await beats(SCOOTER);
    await env.WP_OS_DB.prepare("INSERT INTO work_card_notice (id, work_card_id, kind, cause, sent_to, sent, firm_scope) VALUES ('n1', ?1, 'PREVIEW', 'first', ?2, 1, 'west-peek')").bind(id, SCOOTER).run();
    const again = await rendered(id);
    expect(again.subject).toContain("New preview ready");
    expect(again.text).toMatch(LINE);
    expect((await rendered(await beats(SCOOTER, null, { parts: true }))).text).toMatch(LINE);
    const title = (await porterContext(env, id))!.title;
    for (const nag of [1, 2, 3]) {
      const re = reAskEmail({ nag, days: nag * 2, title, cardId: id, needed: "", nextAskAt: "2026-12-20T15:00:00Z", now: new Date("2026-12-13T15:00:00Z"), stage: again.e });
      const out = renderExecEmail({ employee: "Porter", ...re } as ExecEmailInput);
      expect(out.text, `reminder ${nag}`).toContain("no need to check with Sequoia");
      expect(out.subject, `reminder ${nag}`).toContain("beats button");
    }
  });
});

describe("the subject names the change", () => {
  it("with a name: the change, the site, the stage, whole", async () => {
    expect((await rendered(await beats(SCOOTER))).subject).toBe("ACTION REQUIRED: Porter: Take me to the beats button on voting.topbarz.xyz: Preview ready");
  });

  it("with none: today's subject", async () => {
    expect((await rendered(await beats(SCOOTER, null))).subject).toBe("ACTION REQUIRED: Porter: Change voting.topbarz.xyz: Preview ready");
  });

  it("the site is named once, and left off rather than cutting the change", () => {
    expect(changeTitle("Fix voting.topbarz.xyz sign-up", "voting.topbarz.xyz")).toBe("Fix voting.topbarz.xyz sign-up");
    expect(changeTitle("Show the three newest beats on the front page", "voting.topbarz.xyz")).toBe("Show the three newest beats on the front page");
    expect(changeTitle("  ", "voting.topbarz.xyz")).toBeNull();
  });

  it("the report's name is taken whole or not at all, never cut", () => {
    const read = (change_name: unknown) => readLocalJobReport(JSON.stringify({ phase: "BUILD", status: "ok", pr_url: "https://x/pull/1", change_name })).report?.change_name;
    expect(read(" Take me to\n the beats button. ")).toBe("Take me to the beats button");
    expect(read("x".repeat(61))).toBeUndefined();
    expect(read({ a: 1 })).toBeUndefined();
    expect(changeNameOf({ change_name: " Swap the founders photo " })).toEqual({ change_name: "Swap the founders photo" });
    expect(changeNameOf({})).toEqual({});
  });

  it("a build's name is kept on the job; a rebuild for new words that names none drops the old one", async () => {
    const id = await beats(SCOOTER, "Old round");
    const report = async (extra: Record<string, unknown>) => {
      const card = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first()) as never;
      const row = (await readWebPropertyChange(env, id))!;
      const run = { id: "run_x", status: "REPORTED", output_text: JSON.stringify({ phase: "BUILD", status: "ok", pr_url: "https://github.com/x/y/pull/1", check_state: "RED", changed: true, head_sha: "abc1234", items: [{ item: "the beats button", state: "done", done_when: [{ check: "it opens the beats", met: true, note: "clicked it" }] }], ...extra }) } as never;
      const out = await applyReport(env, card, row, run, {});
      expect(out.detail, "the report was applied, not refused").toContain("checks are RED");
      return (await readWebPropertyChange(env, id))!.change_name;
    };
    expect(await report({})).toBe("Old round");
    expect(await report({ change_name: "Take me to the beats button" })).toBe("Take me to the beats button");
    await env.WP_OS_DB.prepare("UPDATE web_property_change SET refresh_intent = 'CHANGES' WHERE work_card_id = ?1").bind(id).run();
    expect(await report({})).toBeNull();
  });
});
