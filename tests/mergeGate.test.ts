import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { askMayMerge, landEnv, landWithTheYes, settleMayMerge, withMergedFacts } from "../scripts/duties/lib/merge-gate.mjs";

/**
 * THE YES IS ASKED FOR AGAIN RIGHT BEFORE THE MERGE (13 Dec 2026). `land` and `gh` here are small stand-ins; the front
 * that sits between them, the question over HTTP and the answer's effect on the merge are the real ones.
 */
let server: Server | null = null;
afterEach(() => server?.close());

/** An OS that answers the merge question with `say`, and a Mac whose `gh` records what reached it. */
async function mac(say: () => { status: number; body: unknown } | null) {
  const asked: Array<Record<string, unknown>> = [];
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      asked.push(JSON.parse(body));
      const a = say();
      if (!a) return void req.socket.destroy();
      res.writeHead(a.status, { "content-type": "application/json" });
      res.end(JSON.stringify(a.body));
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const dir = mkdtempSync(path.join(tmpdir(), "merge gate "));
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  const log = path.join(dir, "gh.log");
  const script = (file: string, text: string) => {
    writeFileSync(file, text);
    chmodSync(file, 0o755);
  };
  script(path.join(bin, "gh"), `#!/bin/bash\necho "$@" >> "${log}"\necho "real gh: $1 $2"\n`);
  const land = path.join(dir, "land");
  script(land, `#!/bin/bash\ngh pr view "$1" || exit 2\ngh pr merge "$1" --squash || { echo "STOPPED: merge failed"; exit 1; }\necho deployed\n`);
  const gated = landEnv({ PATH: `${bin}:${process.env.PATH}`, WP_OS_MAC_ACCESS_CLIENT_ID: "id", WP_OS_MAC_ACCESS_CLIENT_SECRET: "test" }, dir, { run_id: "run_1", device_id: "mac-1", base_url: `http://127.0.0.1:${port}` });
  const run = () =>
    new Promise<{ ok: boolean; output: string }>((resolve) => execFile(land, ["7"], { env: gated.env }, (err, out, errOut) => resolve({ ok: !err, output: `${out}${errOut}` })));
  return { run, gated, asked, ghSaw: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []) };
}
const yes = { status: 200, body: { accepted: true, may_merge: "YES", why: "the yes stands" } };

describe("the gh front in front of land", () => {
  it("merges when the yes stands, and every other gh command passes straight through unasked", async () => {
    const m = await mac(() => yes);
    const out = await m.run();
    expect(out.ok, out.output).toBe(true);
    expect(m.ghSaw()).toEqual(["pr view 7", "pr merge 7 --squash"]);
    expect(m.asked).toEqual([expect.objectContaining({ run_id: "run_1", device_id: "mac-1", before_merge: true })]);
    expect(m.gated.answer()).toMatchObject({ may: true });
  });

  it.each([
    ["a partner said stop", () => ({ status: 200, body: { may_merge: "NO", why: 'Scooter said stop: "stop"' } }), true],
    ["the run is closed or another machine's", () => ({ status: 409, body: { accepted: false, detail: "closed" } }), true],
    ["the OS errors", () => ({ status: 500, body: {} }), false],
    ["the OS says nothing about the yes (an older one)", () => ({ status: 200, body: { accepted: true } }), false],
    ["the connection drops", () => null, false],
  ])("does not merge when %s", async (_why, say, taken) => {
    const m = await mac(say);
    const out = await m.run();
    expect(out.ok).toBe(false);
    expect(m.ghSaw(), "the merge never reached GitHub").toEqual(["pr view 7"]);
    expect(m.gated.answer()).toMatchObject({ may: false, taken });
  });

  it("a landing that does not know which job it is never merges", async () => {
    expect(await askMayMerge({ baseUrl: "", runId: "", deviceId: "", headers: null })).toMatchObject({ may: false, taken: false });
  });

  it("unread words are waited for, then answered; words never read are never merged past", async () => {
    let n = 0;
    const clock = { t: 0 };
    const opts = { waitMs: 60_000, everyMs: 10_000, sleep: async (ms: number) => void (clock.t += ms), now: () => clock.t };
    expect(await settleMayMerge(async () => (++n < 3 ? { may: false, wait: true, why: "unread" } : { may: true, why: "" }), opts)).toMatchObject({ may: true });
    expect(n).toBe(3);
    expect(await settleMayMerge(async () => ({ may: false, wait: true, why: "Scooter wrote on this card" }), opts)).toMatchObject({ may: false, taken: false });
  });
});

describe("landWithTheYes: refused, landed, or already merged", () => {
  const base = (over: Record<string, unknown>) => ({ run: async () => ({ ok: true, output: "out", tail: "" }), state: async () => ({ state: "OPEN", sha: null }), ask: async () => ({ may: true, why: "" }), gate: () => null, ...over });

  it("a yes taken back before land starts runs nothing", async () => {
    let ran = 0;
    const out = await landWithTheYes(base({ ask: async () => ({ may: false, taken: true, why: "Scooter said stop" }), run: async () => (ran++, { ok: true, output: "" }) }) as never);
    expect(ran).toBe(0);
    expect(out).toMatchObject({ ok: false, reason: expect.stringContaining("YES_TAKEN_BACK") });
  });

  it("says nothing was merged only when GitHub shows it: an unreadable PR is not known", async () => {
    const no = async () => ({ may: false, taken: true, why: "Scooter said stop" });
    const gate = () => ({ may: false, taken: true, why: "Scooter said stop" });
    const stopped = async () => ({ ok: false, output: "", tail: "merge failed" });
    const open = { state: "OPEN", sha: null };
    for (const state of ["OPEN", "CLOSED"]) {
      expect(await landWithTheYes(base({ ask: no, state: async () => ({ state, sha: null }) }) as never)).toMatchObject({ reason: expect.stringContaining("nothing was merged") });
    }
    // Refused before land runs, then refused at the merge with GitHub unreadable afterwards.
    let reads = 0;
    for (const out of [
      await landWithTheYes(base({ ask: no, state: async () => null }) as never),
      await landWithTheYes(base({ run: stopped, gate, state: async () => (reads++ ? null : open) }) as never),
    ]) {
      expect(out).toMatchObject({ ok: false, reason: expect.stringContaining("YES_TAKEN_BACK") });
      expect((out as { reason: string }).reason).toContain("whether it merged is not known");
      expect((out as { reason: string }).reason).not.toContain("nothing was merged");
    }
  });

  it("already merged by an earlier try: land finishes main and the deploy, stop or no stop", async () => {
    const out = await landWithTheYes(base({ state: async () => ({ state: "MERGED", sha: "abc" }), ask: async () => ({ may: false, taken: true, why: "stop" }) }) as never);
    expect(out).toMatchObject({ ok: true, merge_sha: "abc" });
  });

  it("a merged PR is never a failed landing: land stopping after the merge is handed to the live check", async () => {
    const out = await landWithTheYes(base({ state: async () => ({ state: "MERGED", sha: "abc" }), run: async () => ({ ok: false, output: "1/5 already MERGED", tail: "main's run was still going" }) }) as never);
    expect(out).toMatchObject({ ok: true, merge_sha: "abc", output: expect.stringContaining("land DID NOT FINISH: main's run was still going") });
    expect(out).toMatchObject({ output: expect.stringContaining("Report ok only if the live pages show it") });
  });

  it("refused at the merge is said as that, not as a land fault", async () => {
    const out = await landWithTheYes(base({ run: async () => ({ ok: false, output: "", tail: "merge failed" }), gate: () => ({ may: false, taken: true, why: "Scooter said stop" }) }) as never);
    expect(out).toMatchObject({ ok: false, reason: expect.stringContaining("YES_TAKEN_BACK") });
  });

  it("a merge seen before land ran still stands when GitHub cannot be read afterwards", async () => {
    for (const ok of [true, false]) {
      let reads = 0;
      const out = await landWithTheYes(base({ state: async () => (reads++ ? null : { state: "MERGED", sha: "abc" }), run: async () => ({ ok, output: "", tail: "rate limit" }) }) as never);
      expect(out).toMatchObject({ ok: true, merge_sha: "abc" });
    }
  });
});

describe("a landing that failed says what GitHub shows", () => {
  const failed = { phase: "LAND", status: "failed", reason: "x" };
  it("open is NO, merged is YES with its commit, unreadable says nothing", () => {
    expect(withMergedFacts(failed, [{ repo: "a", state: "OPEN", sha: null }], false)).toMatchObject({ merged: "NO" });
    expect(withMergedFacts(failed, [{ repo: "a", state: "MERGED", sha: "abc" }], false)).toMatchObject({ merged: "YES", merge_sha: "abc" });
    expect(withMergedFacts(failed, [{ repo: "a", state: null, sha: null }], false)).not.toHaveProperty("merged");
  });
  it("several repos: the merged ones are named, and one unread repo means no NO", () => {
    const two = withMergedFacts(failed, [{ repo: "a", state: "MERGED", sha: "abc" }, { repo: "b", state: "OPEN", sha: null }], true);
    expect(two).toMatchObject({ parts: [{ repo: "a", merge_sha: "abc" }] });
    expect(two).not.toHaveProperty("merged");
    expect(withMergedFacts(failed, [{ repo: "a", state: "OPEN", sha: null }, { repo: "b", state: null, sha: null }], true)).not.toHaveProperty("merged");
  });
});

/**
 * THE DUTY ITSELF, NOT ITS HELPER (13 Dec 2026). The import of this module once sat inside the duty's header comment:
 * every test above passed and every landing on the Mac would have stopped on a name that did not exist.
 */
describe("the duty that lands, run for real", () => {
  const realPath = process.env.PATH;
  afterEach(() => void (process.env.PATH = realPath));
  const ghSays = (state: string) => {
    const bin = mkdtempSync(path.join(tmpdir(), "duty gh "));
    writeFileSync(path.join(bin, "gh"), `#!/bin/bash\necho '{"state":"${state}","mergeCommit":null}'\n`);
    chmodSync(path.join(bin, "gh"), 0o755);
    process.env.PATH = `${bin}:${realPath}`;
    return bin;
  };

  it("a landing that does not go says what GitHub shows", async () => {
    ghSays("OPEN");
    const duty = (await import(`${"../scripts/duties/web-property-change.mjs"}`)) as { run: (job: unknown, ctx: unknown) => Promise<Record<string, unknown>> };
    const report = await duty.run({ phase: "LAND", target_repo: "x", pr: { url: "https://github.com/seq23/x/pull/7", number: 7 } }, {});
    expect(report).toMatchObject({ phase: "LAND", status: "failed", merged: "NO", reason: expect.stringContaining("LAND refused") });
  });

  it("one PR is landed only through the question: with no answer, land never runs", async () => {
    const dir = ghSays("OPEN");
    const ran = path.join(dir, "ran");
    const land = path.join(dir, "land");
    writeFileSync(land, `#!/bin/bash\ntouch "${ran}"\n`);
    chmodSync(land, 0o755);
    const duty = (await import(`${"../scripts/duties/web-property-change.mjs"}`)) as { landOne: (input: unknown) => Promise<unknown> };
    const out = await duty.landOne({ land, pr: { url: "https://github.com/seq23/x/pull/7", number: 7 }, cwd: dir, jobDir: dir, ctx: {},
      read: async () => ({ ok: true, reads: "expert: a small copy change only | buyer: the page reads as asked | lawyer: nothing here makes any claim" }) });
    expect(out).toMatchObject({ ok: false, reason: expect.stringContaining("YES_NOT_CONFIRMED") });
    expect(existsSync(ran)).toBe(false);
  });

  it("a land that stops passes on its named stop, not the lines git wrote to stderr after it (28 Dec 2026)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "duty gh "));
    writeFileSync(path.join(dir, "gh"), `#!/bin/bash\necho '{"state":"MERGED","mergeCommit":{"oid":"abc123"}}'\n`);
    chmodSync(path.join(dir, "gh"), 0o755);
    process.env.PATH = `${dir}:${realPath}`;
    const land = path.join(dir, "land");
    writeFileSync(land, `#!/bin/bash\nprintf 'STOPPED: the deploy did not finish\\n  what happened: the deploy did not finish\\n  where to look: gh run list\\n'\nprintf 'warning: one\\nwarning: two\\nwarning: three\\n' >&2\nexit 1\n`);
    chmodSync(land, 0o755);
    const duty = (await import(`${"../scripts/duties/web-property-change.mjs"}`)) as { landOne: (input: unknown) => Promise<{ ok: boolean; output: string }> };
    const out = await duty.landOne({ land, pr: { url: "https://github.com/seq23/x/pull/7", number: 7 }, cwd: dir, jobDir: dir, ctx: {},
      read: async () => ({ ok: true, reads: "expert: a small copy change only | buyer: the page reads as asked | lawyer: nothing here makes any claim" }) });
    expect(out.ok).toBe(true);
    expect(out.output).toContain("DID NOT FINISH:   what happened: the deploy did not finish |   where to look: gh run list");
  });
});
