import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chiefDraftPrivacy, chiefToolCall } from "../scripts/duties/partner-session.mjs";
import { asAdded, type Outgoing } from "../scripts/lib/push-checked.mjs";

/**
 * A CHIEF'S DRAFT GOES TO A PUBLIC FORK, so the check a site build runs reads it first (2 Jan 2027), over the files the
 * chief's turn holds. Every word is invented.
 */

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "chiefpriv-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const SECRET = "The cellar should hold 90 barrels and the shop price moves to twelve dollars a bottle by spring.";
const READING = { privacy: "The ledger doc is for you two only, so please don't copy it." };
const out = (line: string): Outgoing => ({ diff: asAdded("docs/notes.md", line), blobs: new Map() });
const emailedFile = () => {
  const localPath = path.join(root, "orchard-ledger.md");
  writeFileSync(localPath, `Money and targets\n${SECRET}\n`);
  return { filename: "orchard-ledger.md", localPath };
};
const drive = [{ title: "Orchard ledger v3", text: `Money and targets\n${SECRET}` }];
const job = { card: { id: "wc_1" }, employee: { name: "Wren" }, request: "Please tidy the notes.", attachments: [] as unknown[], drive_files: drive };
const check = (over: Partial<Parameters<typeof chiefDraftPrivacy>[0]>, line: string) =>
  chiefDraftPrivacy({ job, reading: READING, staged: [], env: {}, signal: new AbortController().signal, ...over }, out(line), root);

describe("the privacy check on a chief's draft", () => {
  it("holds a passage from a Drive file he asked to keep private, and passes a draft without it", async () => {
    expect(await check({}, SECRET)).toMatchObject({ ok: false });
    expect((await check({}, SECRET)).unknown).toBeFalsy();
    expect(await check({}, "The page says we open in spring.")).toMatchObject({ ok: true });
  });

  it("holds the same passage from an emailed file", async () => {
    const held = await check({ job: { ...job, drive_files: [], attachments: [{ filename: "orchard-ledger.md" }] }, staged: [emailedFile()] }, SECRET);
    expect(held.ok).toBe(false);
    expect(held.unknown).toBeFalsy();
  });

  it("two Drive files with one title are both read", async () => {
    const twins = [{ title: "Orchard ledger v3", text: "nothing here" }, ...drive];
    expect(await check({ job: { ...job, drive_files: twins } }, SECRET)).toMatchObject({ ok: false });
    expect(await check({ job: { ...job, drive_files: [...twins].reverse() } }, SECRET)).toMatchObject({ ok: false });
  });

  it("no reading is unknown, and a reading that found no such ask passes", async () => {
    expect(await check({ reading: null }, SECRET)).toMatchObject({ ok: false, unknown: true });
    expect(await check({ reading: { privacy: null } }, SECRET)).toMatchObject({ ok: true });
  });

  it("a turn that does not hold every file proves nothing when he asked for privacy", async () => {
    const missing = { ...job, attachments: [{ filename: "orchard-ledger.md" }] };
    expect(await check({ job: missing, staged: [] }, "harmless")).toMatchObject({ ok: false, unknown: true });
    expect(await check({ job: { ...job, materials_readable: false } as never }, "harmless")).toMatchObject({ ok: false, unknown: true });
    expect(await check({ job: { ...job, drive_files: [...drive, { title: "Scanned page", text: "" }] } }, "harmless")).toMatchObject({ ok: false, unknown: true });
    expect(await check({ job: missing, staged: [], reading: { privacy: null } }, "harmless")).toMatchObject({ ok: true });
  });

  it("the chief's GitHub tool hands the broker a check built from the Worker's reading and the staged files", async () => {
    const staged = [emailedFile()];
    const workspace = async (_name: string, args: unknown) =>
      ({ ok: true, chief: "wren", ...((args as { title?: string })?.title !== undefined ? { reading: READING } : {}) });
    const verdicts: Array<{ ok: boolean; unknown?: boolean }> = [];
    const call = chiefToolCall(workspace, { ...job, drive_files: [], attachments: [{ filename: "orchard-ledger.md" }] }, {}, new AbortController().signal,
      async (_who: unknown, args: { title: string; patch: string }, _config: unknown, deps: { publicContent: (t: string, p: string) => Promise<boolean>; privacyCheck: (s: Outgoing, w: string) => Promise<{ ok: boolean; unknown?: boolean }> }) => {
        expect(await deps.publicContent(args.title, args.patch)).toBe(true);
        verdicts.push(await deps.privacyCheck(out(SECRET), root), await deps.privacyCheck(out("harmless"), root));
        return { ok: true };
      }, undefined, undefined, undefined, { attachments: () => staged });
    await call("github", { action: "draft", base: "a".repeat(40), title: "Notes", patch: "a patch" });
    expect(verdicts.map((v) => [v.ok, Boolean(v.unknown)])).toEqual([[false, false], [true, false]]);
  });
});
