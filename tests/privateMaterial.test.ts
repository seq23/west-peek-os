import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { privateProofFor } from "../scripts/duties/web-property-change.mjs";
import { privateMaterialConstraint } from "../src/shared/intake/askReading";
import { PASSAGE_WORDS, privateDocsIn, privateProof, privateSentenceOf } from "../scripts/lib/private-proof.mjs";

/**
 * #357 (13 Nov 2026), reworked 15 Dec 2026 (wc_540eb071): a partner's "keep this private" is what the chief READS in his
 * words (`askReading.ts`), never a word list. The sentence below is the 13 Nov request's own, quoted by her ruling; the
 * rest is invented. The model's reading is stubbed; `tests/askReading.test.ts` runs it through the real first-read path.
 */
describe("the constraint a private reading puts on a job", () => {
  it("the constraint quotes the partner and forbids every public surface", () => {
    const c = privateMaterialConstraint("Keep this private.");
    expect(c).toContain('"Keep this private."');
    for (const surface of ["repo", "commit", "PR", "preview", "email"]) expect(c).toContain(surface);
  });
});

/**
 * #357, the proof (owner's ruling, 13 Nov 2026): what is private in a private document is its substance — figures,
 * names, and its finance, contract, pay and targets sections. Those fail the build. Plain prose used as site copy,
 * when the partner's own material names the document as the source, is recorded and does not fail it. Every word
 * below is invented for this test; nothing here is a partner's document.
 */
describe("BUILD proves what is private in the private document stayed out of the PR (#357)", () => {
  const SENTENCE = "The ledger doc is for you two and me only, so please don't copy or forward it.";
  const READING = { privacy: SENTENCE, live: "unstated" as const };
  const PATHS = ["00-start/Read me first.txt", "00-start/Orchard ledger v3", "01-site/Site brief.txt"];
  const DOC = "00-start/Orchard ledger v3";
  const SECRET = [
    "Who we are",
    "We grow pears on the north hill and press cider in the old stone cellar every single autumn for our neighbours.",
    "Our people",
    "The pressing is led every season by our friend Marguerite Vandersloot who also keeps the bees.",
    "Money and targets",
    "We want to sell far more cider to the village shops and the two markets before the frost comes.",
    "Next season",
    "The cellar should hold 90 barrels and the shop price moves to twelve dollars a bottle by spring.",
  ].join("\n");
  const docs = [{ path: DOC, text: SECRET }];
  // The partner's public material: his README names the ledger as the source for the site.
  const README = "Start here. The ledger is the source for the website. The site brief has the page list.";
  const diffOf = (...added: string[]) => ["diff --git a/site/index.html b/site/index.html", "--- a/site/index.html", "+++ b/site/index.html", "@@ -1,2 +1,9 @@", " <main>", ...added.map((l) => `+${l}`), " </main>"].join("\n");
  const run = (diff: string | null, publicTexts: string[] = [README]) => privateProof({ reading: READING, paths: PATHS, docs, diff, publicTexts });

  it("the Worker's constraint is the one the Mac reads, and it names the document by the partner's own word or by a private file name", () => {
    expect(privateSentenceOf({ reading: READING })).toBe(SENTENCE);
    expect(privateSentenceOf({ reading: { privacy: null, live: "preview_only" } })).toBeNull();
    expect(privateSentenceOf({}), "a job with no reading is unknown, never 'not private'").toBeUndefined();
    expect(privateDocsIn(PATHS, SENTENCE), "'ledger' is his word for it").toEqual([DOC]);
    expect(privateDocsIn(["a/Plan (full, private)", "a/Site brief.txt"], "Keep this private.")).toEqual(["a/Plan (full, private)"]);
  });

  it("a clean PR passes and says how many documents it read", () => {
    const out = run(diffOf("<h1>Pears and cider from the hill</h1>", "<p>Visit us each autumn.</p>"));
    expect(out).toMatchObject({ ok: true, checked: 1, used: [] });
    expect(out.line).toContain("1 document(s) read");
  });

  it("plain prose used as site copy, on a job whose material names the document as the source, is recorded with file and line and does not fail", () => {
    const out = run(diffOf("<h1>Welcome</h1>", "<p>We grow pears on the <b>north hill</b> and press cider in the old stone cellar — every single autumn.</p>"));
    expect(out.ok).toBe(true);
    expect(out.used).toEqual([{ file: "site/index.html", line: 3, words: 18 }]);
    expect(out.line).toContain("1 plain-prose passage(s)");
    expect(out.line).toContain("site/index.html:3");
    // The same prose fails when nothing public names the document as a source.
    expect(run(diffOf("<p>We grow pears on the north hill and press cider in the old stone cellar.</p>"), ["Start here. The site brief has the page list."]).ok).toBe(false);
  });

  it("a passage with a figure, with a name from the document, or from a money or targets section fails the build, and the failure never repeats the document's words", () => {
    const cases: Array<[string, RegExp]> = [
      ["<p>The cellar should hold 90 barrels and the shop price moves on.</p>", /number, amount or date/],
      ["<p>The pressing is led every season by our friend Marguerite Vandersloot.</p>", /name from the document/],
      ["<p>we want to sell far more cider to the village shops, and the two markets</p>", /finance, contract, pay or targets section/],
    ];
    for (const [leak, why] of cases) {
      const out = run(diffOf("<h1>Welcome</h1>", leak));
      expect(out.ok, leak).toBe(false);
      expect(out.reason, leak).toMatch(why);
      expect(out.reason).toContain(DOC);
      expect(out.reason).toContain("site/index.html:3");
      expect(out.files).toEqual(["site/index.html"]);
      expect(out.reason).not.toMatch(/barrels|Marguerite|Vandersloot|village shops|twelve dollars/i);
    }
    // A line the PR REMOVES, and an overlap shorter than a passage, are not a copy.
    expect(run(["diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -1 +0,0 @@", "-The cellar should hold 90 barrels and the shop price moves on."].join("\n")).ok).toBe(true);
    const short = "The cellar should hold 90 barrels and the shop price".split(" ").slice(0, PASSAGE_WORDS - 1).join(" ");
    expect(run(diffOf(`<p>${short}</p>`)).ok).toBe(true);
  });

  it("a privacy rule with nothing checked is a failure: no document identified, the document unreadable, or the diff unreadable", () => {
    const clean = diffOf("<h1>Welcome</h1>");
    const none = privateProof({ reading: READING, paths: ["01-site/Site brief.txt"], docs: [], diff: clean, publicTexts: [README] });
    expect(none).toMatchObject({ ok: false, checked: 0 });
    const unreadable = privateProof({ reading: READING, paths: PATHS, docs: [{ path: DOC, text: null }], diff: clean, publicTexts: [README] });
    expect(unreadable.ok).toBe(false);
    expect(unreadable.reason).toContain("could not be read");
    expect(run(null).ok).toBe(false);
    // No privacy rule on the job: nothing to prove, nothing fails.
    expect(privateProof({ reading: { privacy: null, live: "unstated" }, paths: PATHS, docs: [], diff: clean })).toEqual({ ok: true, checked: 0, line: null });
  });

  it("a privacy sentence carried from a merged job never stops a build whose package holds no file it names", () => {
    const clean = diffOf("<h1>Welcome</h1>");
    const carried = { ...READING, carried: true as const };
    const noDoc = ["01-site/Site brief.txt"];
    expect(privateProof({ reading: carried, paths: noDoc, docs: [], diff: clean, publicTexts: [README] })).toMatchObject({ ok: true, checked: 0 });
    // With the named file in the package, the carried sentence is checked like any other.
    const leak = diffOf("<p>The cellar should hold 90 barrels and the shop price moves on.</p>");
    expect(privateProof({ reading: carried, paths: PATHS, docs, diff: leak, publicTexts: [README] }).ok).toBe(false);
  });

  it("NO READING on the job fails the proof as unknown, never passes as 'not private'", () => {
    const out = privateProof({ reading: undefined, paths: PATHS, docs, diff: "x" });
    expect(out.ok).toBe(false);
    expect(out.reason).toContain("unknown");
  });
});

/** #990 review, 1 Jan 2027: a merge moves the emailed files, so the check reads them on the real path. Invented words. */
describe("the emailed files of a merged job are read as Drive files are", () => {
  const made: string[] = [];
  afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
  const BUDGET = "The spring supper budget allows forty two seats at ninety dollars each for guests.";
  const READING = { privacy: "The attached budget is for the two of us only.", live: "unstated", carried: true };
  const merged = (filename: string) => ({ filename, merged: true });

  /** A package with these emailed files (and Drive files), and a PR branch that adds `page` (and `added`). */
  async function proof(files: Record<string, string | Buffer>, attachments: Array<{ filename: string; merged?: boolean }>, page: string, more: { reading?: typeof READING | { privacy: string; live: string }; drive?: Record<string, Buffer>; added?: Record<string, Buffer> } = {}) {
    const root = mkdtempSync(path.join(tmpdir(), "private-proof-"));
    made.push(root);
    const repo = path.join(root, "repo");
    const drive = path.join(root, "package", "drive");
    for (const d of [repo, drive, path.join(root, "package", "attachments")]) mkdirSync(d, { recursive: true });
    for (const [name, body] of Object.entries(files)) writeFileSync(path.join(root, "package", "attachments", name), body);
    for (const [name, body] of Object.entries(more.drive ?? {})) {
      mkdirSync(path.dirname(path.join(drive, name)), { recursive: true }); // a Drive file may sit in a folder
      writeFileSync(path.join(drive, name), body);
    }
    writeFileSync(path.join(drive, "DRIVE_MANIFEST.json"), JSON.stringify({ files: Object.keys(more.drive ?? {}).map((p) => ({ path: p })) }));
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    writeFileSync(path.join(repo, "index.html"), page);
    for (const [name, body] of Object.entries(more.added ?? {})) writeFileSync(path.join(repo, name), body);
    git("add", "-A");
    git("commit", "-q", "-m", "page");
    return privateProofFor({ reading: more.reading ?? READING, attachments, request: "Make the footer green." }, drive, repo, {}, root, () => {});
  }

  // A sentence whose words a site's own photo can share.
  const DINNER = { ...READING, privacy: "The dinner budget is for the two of us only." };
  const OWN = { privacy: DINNER.privacy, live: "unstated" };
  const PHOTO = Buffer.from("\u00ff\u00d8\u00ff a photo of the dinner table \u0000\u0001");
  const CLEAN = "<footer>green</footer>";

  it("the job's own photo that shares a word with the sentence builds, with or without a merged budget", async () => {
    const drive = { "dinner hero.jpg": PHOTO };
    expect(await proof({ "Dinner budget.txt": BUDGET }, [{ filename: "Dinner budget.txt" }], CLEAN, { reading: OWN, drive })).toMatchObject({ ok: true, checked: 1 });
    expect(await proof({ "Dinner budget.txt": BUDGET, "dinner hero.jpg": PHOTO }, [merged("Dinner budget.txt"), { filename: "dinner hero.jpg" }], CLEAN, { reading: DINNER })).toMatchObject({ ok: true, checked: 1 });
  });

  it("a merged photo is never a file that came over: a lone image0.jpeg builds", async () => {
    expect(await proof({ "image0.jpeg": PHOTO }, [merged("image0.jpeg")], CLEAN, { reading: DINNER })).toMatchObject({ ok: true, checked: 0 });
  });

  it("a named picture stops the build when it is all there is to read", async () => {
    const alone = await proof({}, [], CLEAN, { reading: OWN, drive: { "dinner hero.jpg": PHOTO } });
    expect(alone.ok).toBe(false);
    expect(alone.reason).toContain("could not be read");
  });

  it("the job's own photo that shares a word with the sentence builds when the PR adds it unchanged", async () => {
    const files = { "Dinner budget.txt": BUDGET };
    const added = { "hero.jpg": PHOTO };
    expect(await proof(files, [{ filename: "Dinner budget.txt" }], CLEAN, { reading: OWN, drive: { "dinner hero.jpg": PHOTO }, added })).toMatchObject({ ok: true, checked: 1 });
    expect(await proof({ ...files, "dinner hero.jpg": PHOTO }, [{ filename: "Dinner budget.txt" }, { filename: "dinner hero.jpg" }], CLEAN, { reading: OWN, added })).toMatchObject({ ok: true, checked: 1 });
  });

  it("a picture the PR adds stops the build when it came over with a merged job, or its name says private or confidential", async () => {
    const added = { "hero.jpg": PHOTO };
    const came = await proof({ "Dinner budget.txt": BUDGET, "dinner hero.jpg": PHOTO }, [merged("Dinner budget.txt"), merged("dinner hero.jpg")], CLEAN, { reading: DINNER, added });
    expect(came.ok).toBe(false);
    expect(came.files).toEqual(["hero.jpg"]);
    for (const name of ["private venue.jpg", "confidential-map.png"]) {
      const own = await proof({ "Dinner budget.txt": BUDGET }, [{ filename: "Dinner budget.txt" }], CLEAN, { reading: OWN, drive: { [name]: PHOTO }, added });
      expect(own.ok).toBe(false);
      expect(own.files).toEqual(["hero.jpg"]);
    }
  });

  it("a picture named after the private document stops the build, and one with a word of its own does not", async () => {
    const added = { "hero.jpg": PHOTO };
    const own = (name: string, doc = "Dinner budget.txt", reading = OWN) => proof({ [doc]: BUDGET }, [{ filename: doc }], CLEAN, { reading, drive: { [name]: PHOTO }, added });
    const held = ["Dinner budget page 1.png", "dinner-budget.jpg", "Budget.PNG", "budget scan.heic", "Dinner budget.webp", "Dinner budget.pdf.png", "dinner_budget_p2.gif", "DinnerBudget2.png", "Dinner budget/page 1.png", "dinner budget final hero.jpg"];
    for (const name of held) expect({ name, ok: (await own(name)).ok }).toEqual({ name, ok: false });
    for (const name of ["dinner hero.jpg", "budget hero.jpg", "IMG_2041.jpg", "hero.jpg"]) expect({ name, ok: (await own(name)).ok }).toEqual({ name, ok: true });
    // A picture no word of the sentence names is still matched to the document's own name.
    expect((await own("venue-floor.png", "Private venue floor.txt", { privacy: "Keep the numbers to us.", live: "unstated" })).ok).toBe(false);
  });

  it("the job's own files need one named document read, no more", async () => {
    const binary = Buffer.from("budget \u0000\u0001");
    expect(await proof({ "Dinner budget.txt": BUDGET, "budget scan.bin": binary }, [{ filename: "Dinner budget.txt" }, { filename: "budget scan.bin" }], CLEAN)).toMatchObject({ ok: true, checked: 1 });
  });

  it("an unreadable merged PDF, Word file or binary stops the build, even beside a readable one", async () => {
    for (const [name, body] of [["budget scan.pdf", "%PDF-1.4 broken"], ["budget notes.docx", "PK broken"], ["budget dump.bin", "budget \u0000\u0001"]] as const) {
      const out = await proof({ "Dinner budget.txt": BUDGET, [name]: Buffer.from(body) }, [merged("Dinner budget.txt"), merged(name)], CLEAN);
      expect(out.ok).toBe(false);
      expect(out.reason).toContain(`(emailed attachment/${name}) could not be read`);
    }
  });

  it("its words in the PR stop the build, and a PR without them passes", async () => {
    const files = { "Dinner budget.txt": BUDGET };
    const leak = await proof(files, [merged("Dinner budget.txt")], `<p>${BUDGET}</p>`);
    expect(leak.ok).toBe(false);
    expect(leak.files).toContain("index.html");
    expect(await proof(files, [merged("Dinner budget.txt")], "<footer>green</footer>")).toMatchObject({ ok: true, checked: 1 });
  });

  it("one that cannot be read stops the build: binary, never downloaded, or beside a readable one", async () => {
    const binary = Buffer.from("budget seats dinner price guests plan spring total forty two\u0000\u0001");
    const clean = "<footer>green</footer>";
    for (const out of [
      await proof({ "Dinner budget.bin": binary }, [merged("Dinner budget.bin")], clean),
      await proof({}, [merged("Dinner budget.txt")], clean),
      await proof({ "Dinner budget.txt": BUDGET, "budget scan.bin": binary }, [merged("Dinner budget.txt"), merged("budget scan.bin")], clean),
    ]) {
      expect(out.ok).toBe(false);
      expect(out.reason).toContain("could not be read");
    }
  });

  it("a merged file the sentence does not name stops the build; the job's own file does not", async () => {
    const files = { "notes.txt": BUDGET };
    const clean = "<footer>green</footer>";
    const out = await proof(files, [merged("notes.txt")], clean);
    expect(out.ok).toBe(false);
    expect(out.reason).toContain("could be identified");
    expect(await proof(files, [{ filename: "notes.txt" }], clean)).toMatchObject({ ok: true, checked: 0 });
  });
});
