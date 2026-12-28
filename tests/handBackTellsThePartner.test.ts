import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { sweepIdentity } from "../src/worker/services/workSweep";
import { developerDirector, handBackCard, handleDeveloperEmail, handleDeveloperHandBack, takeOverCard } from "../src/worker/services/developerDirection";
import { partnerMailHeld } from "../src/worker/services/webPropertyChange";
import { startThread } from "../src/worker/services/emailThread";
import { approverNamedIn } from "../src/shared/work/partnerOwnership";

/**
 * A JOB LANDED BY HAND TELLS THE PARTNER WHO ASKED THAT IT IS LIVE (13 Dec 2026, "why hasnt scooter been email ?"):
 * wc_3dcb44f1 was handed back DONE with a landed PR and nobody was emailed.
 */

let t: TestDb;
let env: Env;
let down = false;
const sent: Array<{ to: string[]; subject: string; text: string; headers: Record<string, string> }> = [];
const SCOOTER = "scooter@westpeek.ventures";
const MAC = { id: "fu_subscription_claimer", email: "subscription-claimer@joinwestpeek.com", fullName: "Mac", status: "ACTIVE", roles: [] as string[], authorityScopes: [] };

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).includes("api.resend.com")) throw new Error(`unexpected fetch in test: ${String(url)}`);
    if (down) return new Response(JSON.stringify({ message: "upstream down" }), { status: 500 });
    const b = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string; headers?: Record<string, string> };
    sent.push({ to: b.to, subject: b.subject, text: b.text, headers: b.headers ?? {} });
    return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
  });
  await env.WP_OS_DB.prepare("UPDATE work_kind_rule SET value = 'off' WHERE rule_key = 'done_reply_preview_first'").run();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

const row = (id: string) => env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Record<string, unknown>>();
async function takenOver(): Promise<{ id: string; by: NonNullable<Awaited<ReturnType<typeof developerDirector>>> }> {
  const by = (await developerDirector(env, "tail:fu_sequoia_taylor"))!;
  const c = (await createWorkCardInternal(env, sweepIdentity(), { title: "Porter: Change voting.topbarz.xyz", description: "test", owner_type: "AI", owner_id: "aie_porter", firm_scope: "west-peek" } as never)) as { id: string };
  await env.WP_OS_DB.prepare("UPDATE work_card SET kind = 'WEB_PROPERTY_CHANGE', state = 'IN_PROGRESS', requested_by_email = ?2 WHERE id = ?1").bind(c.id, SCOOTER).run();
  await env.WP_OS_DB.prepare("INSERT INTO web_property_change (work_card_id, target_repo, firm_scope, phase) VALUES (?1, 'topbarz-voting', 'west-peek', 'BUILD')").bind(c.id).run();
  expect((await takeOverCard(env, c.id, { why: "by hand", by, enteredBy: "test" })).ok).toBe(true);
  return { id: c.id, by };
}
let pr = 40;
const landed = (over: Record<string, unknown> = {}) => ({ prUrl: `https://github.com/seq23/topbarz-voting/pull/${++pr}`, mergeSha: `abc1234def${pr}`, checkGreenAt: "2026-12-13T15:00:00Z", approvedBy: "Scooter (reply inm_test1)", liveProof: "curl https://voting.topbarz.xyz -> 200", ...over });

describe("a landed hand-back tells the partner who asked", () => {
  it("one email to him, on his own thread, naming what went live and who approved it", async () => {
    const { id, by } = await takenOver();
    const { token } = await startThread(env, { objectType: "work_card", objectId: id, cardKind: "WEB_PROPERTY_CHANGE", employee: "Porter", to: SCOOTER, subject: "Porter: got it", firmScope: "west-peek" });
    await env.WP_OS_DB.prepare("INSERT INTO work_card_notice (id, work_card_id, kind, cause, sent_to, message_id, sent, firm_scope) VALUES ('wcnt_root', ?1, 'RECEIVED', 'intake', ?2, ?3, 1, 'west-peek')").bind(id, SCOOTER, token).run();
    const from = sent.length;
    const l = landed();
    const back = await handBackCard(env, id, { note: "Live.", allDone: true, by, enteredBy: "test", landed: l });
    expect(back).toMatchObject({ ok: true, state: "DONE", partner_email: { sent: true, to: SCOOTER } });
    expect(sent.length - from).toBe(1);
    const mail = sent[from]!;
    expect(mail.to).toEqual([SCOOTER]);
    expect(mail.text).toContain("https://voting.topbarz.xyz");
    expect(mail.text).toContain(l.prUrl);
    expect(mail.text).toContain("Approved by Scooter");
    expect(mail.text, "no internal id reaches him").not.toContain("inm_test1");
    expect(JSON.stringify(mail.headers), "under the first note he got about this job").toContain(token);
  });

  it("not sent twice: a developer email that reached him during the takeover is the email", async () => {
    const { id, by } = await takenOver();
    const res = await handleDeveloperEmail({ request: new Request(`https://os.joinwestpeek.com/api/work-cards/${id}/developer-email`, { method: "POST", body: JSON.stringify({ subject: "It's live", text: "Your voting page is live now." }) }), env, identity: MAC, params: { id } } as never);
    expect(res.status).toBe(200);
    const from = sent.length;
    const back = await handBackCard(env, id, { note: "Live.", allDone: true, by, enteredBy: "test", landed: landed() });
    expect(sent.length, "nothing more is sent").toBe(from);
    expect(back).toMatchObject({ ok: true, state: "DONE", partner_email: { sent: false, to: SCOOTER } });
    expect(back.ok && back.partner_email!.detail).toMatch(/already went/);
  });

  it("a developer email from BEFORE the takeover, or one that failed, does not count as telling him", async () => {
    const { id, by } = await takenOver();
    const ev = (n: string, at: string, ok: boolean) => env.WP_OS_DB.prepare("INSERT INTO event_record (id, event_type, actor_type, actor_id, object_type, object_id, firm_scope, payload_json, created_at) VALUES (?1, 'work_card.developer_email', 'firm_user', 'fu_x', 'work_card', ?2, 'west-peek', ?3, ?4)").bind(n, id, JSON.stringify({ to: SCOOTER, cc: [], sent: ok }), at).run();
    await ev("ev_before", "2026-01-01T00:00:00.000Z", true);
    await ev("ev_failed", new Date(Date.now() + 1000).toISOString(), false);
    const from = sent.length;
    const back = await handBackCard(env, id, { note: "Live.", allDone: true, by, enteredBy: "test", landed: landed() });
    expect(back).toMatchObject({ partner_email: { sent: true } });
    expect(sent.length - from).toBe(1);
  });

  it("the send fails: the card stays DONE, and the JSON and the card both say the email did not go", async () => {
    const { id, by } = await takenOver();
    down = true;
    try {
      const back = await handBackCard(env, id, { note: "Live.", allDone: true, by, enteredBy: "test", landed: landed() });
      expect(back).toMatchObject({ ok: true, state: "DONE", partner_email: { sent: false, to: SCOOTER } });
      expect(back.ok && back.partner_email!.detail).toMatch(/DID NOT GO/);
    } finally {
      down = false;
    }
    const r = (await row(id))!;
    expect(r.state).toBe("DONE");
    expect(String(r.description)).toMatch(/DID NOT GO/);
  });

  it("a staged developer rebuild, whose outcomes are kept from him, still tells him once it is live", async () => {
    const { id, by } = await takenOver();
    const words = "changes: fix the beats button";
    await env.WP_OS_DB.prepare("UPDATE web_property_change SET branch = 'porter/x-next', refresh_intent = 'CHANGES', rebuilt_for = ?2 WHERE work_card_id = ?1").bind(id, words).run();
    await env.WP_OS_DB.prepare("INSERT INTO event_record (id, event_type, actor_type, actor_id, object_type, object_id, firm_scope, payload_json) VALUES ('ev_staged', 'work_card.directed_by_developer', 'system', 'web_property_change', 'work_card', ?1, 'west-peek', ?2)").bind(id, JSON.stringify({ for: "fu_sequoia_taylor", taken_up: true, words, partner_holds_preview: true, own_job: false })).run();
    expect(await partnerMailHeld(env, id, { kind: "DONE", cause: "any other ending" }), "the fixture really is held").toBeTruthy();
    const back = await handBackCard(env, id, { note: "Live.", allDone: true, by, enteredBy: "test", landed: landed() });
    expect(back).toMatchObject({ partner_email: { sent: true } });
  });

  it("he already knows: the preview-only job closes with its approver, PR and merge recorded, no email, and why none went (28 Dec 2026)", async () => {
    const previewOnly = async () => {
      const { id, by } = await takenOver();
      await env.WP_OS_DB.prepare("UPDATE web_property_change SET preview_only = 1 WHERE work_card_id = ?1").bind(id).run();
      return { id, by };
    };
    const door = (id: string, l: ReturnType<typeof landed>, extra: Record<string, unknown>) =>
      handleDeveloperHandBack({ request: new Request(`https://os.joinwestpeek.com/api/work-cards/${id}/developer-hand-back`, { method: "POST", body: JSON.stringify({ note: "Live.", all_done: true, landed: { pr_url: l.prUrl, merge_sha: l.mergeSha, check_green_at: l.checkGreenAt, approved_by: l.approvedBy, live_proof: l.liveProof, ...extra } }) }), env, identity: MAC, params: { id } } as never);

    const { id } = await previewOnly();
    const l = landed();
    const from = sent.length;
    // Said without how he knows, it is refused and nothing changes: never a silent close, never a surprise email.
    for (const bad of ["", "yes", true]) {
      expect((await door(id, l, { already_told: bad })).status, JSON.stringify(bad)).toBe(400);
      expect((await row(id))?.state).toBe("IN_PROGRESS");
    }
    const res = await door(id, l, { already_told: "Scooter opened the live page on our call" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, state: "DONE", partner_email: { sent: false, to: SCOOTER } });
    expect(sent.length, "no email at all").toBe(from);
    const change = await env.WP_OS_DB.prepare("SELECT pr_url, merge_sha, land_approved_by, phase FROM web_property_change WHERE work_card_id = ?1").bind(id).first();
    expect(change).toEqual({ pr_url: l.prUrl, merge_sha: l.mergeSha, land_approved_by: "fu_scooter_taylor", phase: "DONE" });
    expect(String((await row(id))!.description)).toMatch(/No email to scooter@westpeek\.ventures: .*Scooter opened the live page on our call/);
    const ev = await env.WP_OS_DB.prepare("SELECT json_extract(payload_json, '$.landed.already_told') AS why FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.handed_back_by_developer'").bind(id).first<{ why: string }>();
    expect(ev?.why).toBe("Scooter opened the live page on our call");

    // The same job without the option emails him once, as before.
    const other = await previewOnly();
    expect((await door(other.id, landed(), {})).status).toBe(200);
    expect(sent.length - from).toBe(1);
  });

  it("a hand-back that is not landed emails nobody", async () => {
    const { id, by } = await takenOver();
    const from = sent.length;
    const back = await handBackCard(env, id, { note: "Preview is up.", allDone: true, by, enteredBy: "test" });
    expect(back.ok).toBe(true);
    expect(back.ok && back.partner_email).toBeUndefined();
    expect(sent.length).toBe(from);
  });

  it("the approver is the one partner named, never a guess", async () => {
    expect(approverNamedIn("Scooter's reply")?.firstName).toBe("Scooter");
    expect(approverNamedIn("fu_sequoia_taylor")?.firstName).toBe("Sequoia");
    for (const w of ["Scooter asked, Sequoia approved", "scooter@westpeek.ventures.evil.com", "scooter@gmail.example", "Porter", "", null]) expect(approverNamedIn(w), String(w)).toBeNull();
    const { id, by } = await takenOver();
    expect(await handBackCard(env, id, { note: "Live.", allDone: true, by, enteredBy: "test", landed: landed({ approvedBy: "a friend of the firm" }) })).toMatchObject({ ok: false, status: 400 });
  });

  it("a job over two repos closes only when each repo's PR is given, each on its own part", async () => {
    const { id, by } = await takenOver();
    for (const [i, repo, host] of [[0, "topbarz-voting", "voting.topbarz.xyz"], [1, "west-peek-network-os", "network.joinwestpeek.com"]] as const) {
      await env.WP_OS_DB.prepare("INSERT INTO web_property_change_part (work_card_id, repo, position, property_host) VALUES (?1, ?2, ?3, ?4)").bind(id, repo, i, host).run();
    }
    const one = await handBackCard(env, id, { note: "Live.", allDone: true, by, enteredBy: "test", landed: landed() });
    expect(one, "the record refuses it").toMatchObject({ ok: false, status: 409 });
    expect(!one.ok && one.detail, "and names the repo whose PR is missing").toContain("west-peek-network-os");
    expect((await row(id))?.state, "nothing changed").toBe("IN_PROGRESS");
    const stray = await handBackCard(env, id, { note: "Live.", allDone: true, by, enteredBy: "test", landed: landed({ parts: [{ prUrl: "https://github.com/seq23/west-peek-network-os/pull/41", mergeSha: "46460a2c", checkGreenAt: "2026-12-24T21:30:06Z" }, { prUrl: "https://github.com/seq23/some-other-repo/pull/2", mergeSha: "abcdef12", checkGreenAt: "2026-12-24T21:30:06Z" }] }) });
    expect(!stray.ok && stray.detail, "a PR for a repo the card does not span is refused").toContain("some-other-repo");
    const both = await handBackCard(env, id, { note: "Live.", allDone: true, by, enteredBy: "test", landed: landed({ parts: [{ prUrl: "https://github.com/seq23/west-peek-network-os/pull/41", mergeSha: "46460a2c", checkGreenAt: "2026-12-24T21:30:06Z" }] }) });
    expect(both).toMatchObject({ ok: true, state: "DONE" });
    const parts = (await env.WP_OS_DB.prepare("SELECT repo, pr_number, check_state, merge_sha FROM web_property_change_part WHERE work_card_id = ?1 ORDER BY position").bind(id).all<Record<string, unknown>>()).results;
    expect(parts.map((p) => [p.repo, p.check_state, Boolean(p.merge_sha)])).toEqual([["topbarz-voting", "GREEN", true], ["west-peek-network-os", "GREEN", true]]);
    expect(parts[1]?.pr_number).toBe(41);
  });

  it("a one-repo job given a second PR is refused, not half-recorded", async () => {
    const { id, by } = await takenOver();
    const back = await handBackCard(env, id, { note: "Live.", allDone: true, by, enteredBy: "test", landed: landed({ parts: [{ prUrl: "https://github.com/seq23/west-peek-network-os/pull/41", mergeSha: "46460a2c", checkGreenAt: "2026-12-24T21:30:06Z" }] }) });
    expect(back).toMatchObject({ ok: false, status: 400 });
    expect((await row(id))?.state).toBe("IN_PROGRESS");
  });
});

