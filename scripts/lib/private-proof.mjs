/**
 * WHAT IS PRIVATE IN A PRIVATE DOCUMENT STAYS OUT OF THE PR (13 Nov 2026, issue #357).
 *
 * A partner's "keep this private" rides on the job as a standing constraint
 * (`src/shared/intake/askReading.ts`, read from his words by the chief). That constraint is an instruction to a model; this is
 * the check. After BUILD opens its PR, the script itself finds the private document(s) in the
 * package, reads them, and compares them with what the PR adds.
 *
 *   · WHICH DOCUMENTS. A file whose name says private or confidential, or whose name carries a
 *     word of the partner's sentence ("the plan doc is for us only" → the file named "…plan…").
 *   · A PASSAGE is PASSAGE_WORDS or more consecutive words of the document, compared with case,
 *     punctuation and markup removed.
 *   · WHAT FAILS THE BUILD (owner's ruling, 13 Nov 2026: what is private is the document's
 *     substance). A passage that carries a number, an amount, a percentage or a date; a name the
 *     document uses that the partner's public material does not; or anything from a section about
 *     finance, contracts, pay or targets.
 *   · WHAT IS RECORDED, NOT FAILED. Plain prose with none of those, on a job whose public material
 *     tells the builder to use the document as its source (the partner's README: "the source for
 *     the website"). It goes into the build's proof with the files and lines, so the partner can
 *     see what was taken. Without that instruction, plain prose fails too.
 *   · ZERO IS A FAILURE. A privacy rule with no document identified, none that could be read, or
 *     no diff proves nothing, so the build fails and says which.
 *
 * PURE: no network, no file reads. `web-property-change.mjs` supplies the names, texts and diff.
 * A failure never repeats the document's words. Safety, not wording: this check stays
 * (tests/privateMaterial.test.ts).
 */
export const PASSAGE_WORDS = 8;

/**
 * The partner's own privacy sentence, from the chief's reading of his words that rides on the job (`job.reading`,
 * `src/shared/intake/askReading.ts`): a string, null when he asked for none, or undefined when the job carries no
 * reading at all. No word list decides it (15 Dec 2026, wc_540eb071).
 */
export function privateSentenceOf(job) {
  const r = job?.reading;
  if (!r || typeof r !== "object" || !("privacy" in r)) return undefined;
  return typeof r.privacy === "string" && r.privacy.trim() ? r.privacy.trim() : null;
}

const words = (s) => String(s ?? "").toLowerCase().normalize("NFKD").match(/[a-z0-9]+/g) ?? [];
/** Words of a privacy sentence that name nothing: the instruction itself, and what every file is. */
const NOT_A_NAME = new Set(
  "private privately confidential copy copied forward forwarded share shared publish post please dont never only keep kept this that these those them they with from have into your yours ours mine anyone anybody everyone nobody else also just here there about full final draft version doc docs document documents file files folder folders sheet deck package drive link".split(" "),
);
const nameWords = (p) => words(String(p).split("/").pop());
const saysPrivate = (p) => nameWords(p).some((w) => w === "private" || w === "confidential");

const sentenceNames = (sentence) => words(sentence).filter((w) => w.length >= 4 && !NOT_A_NAME.has(w));

/** What a file name says besides its name: connecting words, page and scan marks, file types. */
const NAMES_NOTHING = new Set([
  ...NOT_A_NAME,
  ..."the and for of our to an on in at by page pages pg scan scanned img image images photo photos picture pic screenshot screen shot old new ver rev pdf docx xls xlsx txt md csv rtf ppt pptx jpg jpeg png gif webp heic heif avif bmp tif tiff svg ico".split(" "),
]);
/** The words that are a file's own: letters only, so a page number or a camera's count is not one. */
const ownWords = (s) => words(s).flatMap((w) => w.match(/[a-z]+/g) ?? []).filter((w) => w.length >= 2 && !NAMES_NOTHING.has(w));
const baseName = (p) => String(p).split("/").pop();
/** The private documents whose names a picture is held against. */
const documentNames = (paths) => paths.filter((p) => !isPicture(p) || saysPrivate(p)).map((p) => ownWords(baseName(p))).filter((n) => n.length);

/**
 * A picture named after a private document: its path (folders too) carries every word of that document's name, or its
 * file name has no word beyond the documents' names and the sentence's.
 */
function namedLikeDocument(picture, names, sentence) {
  const anywhere = ownWords(String(picture).replace(/^emailed attachment\//, ""));
  const joined = anywhere.join("");
  if (names.some((n) => n.every((w) => anywhere.includes(w)) || (n.length > 1 && joined.includes(n.join(""))))) return true;
  const known = new Set([...names.flat(), ...sentenceNames(sentence)]);
  const own = ownWords(baseName(picture));
  return own.length > 0 && own.every((w) => known.has(w));
}

/**
 * The package files the privacy rule is about: named private/confidential, named by a word of the sentence, or a
 * picture named after one of those documents.
 */
export function privateDocsIn(paths, sentence) {
  const all = Array.isArray(paths) ? paths : [];
  const named = new Set(sentenceNames(sentence));
  const first = all.filter((p) => saysPrivate(p) || nameWords(p).some((w) => named.has(w)));
  const names = documentNames(first);
  return all.filter((p) => first.includes(p) || (isPicture(p) && namedLikeDocument(p, names, sentence)));
}

/** A picture, by its file type. It has no words to compare, so it is never a document that came over with a merged job. */
export const isPicture = (p) => /\.(?:jpe?g|png|gif|webp|heic|heif|avif|bmp|tiff?|svg|ico)$/i.test(String(p));

/** A .docx body (word/document.xml) or any marked-up text, as plain text, one paragraph per line. */
export function plainText(raw) {
  return String(raw ?? "")
    .replace(/<\/w:p>|<w:br\s*\/?>|<\/p>|<br\s*\/?>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'");
}

/** What a unified diff ADDS, as one text. */
export function addedText(diff) {
  return String(diff ?? "")
    .split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1))
    .join("\n");
}

/** Per file: every added word with the line of the new file it sits on. */
function addedWordsByFile(diff) {
  const out = [];
  for (const block of String(diff ?? "").split(/^diff --git /m).slice(1)) {
    const file = /^a\/(.+?) b\//.exec(block)?.[1] ?? "(unnamed)";
    const w = [];
    let line = 0;
    let inHunk = false;
    for (const l of block.split("\n")) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l);
      if (hunk) {
        inHunk = true;
        line = Number(hunk[1]) - 1;
      } else if (l.startsWith("+") && (inHunk || !l.startsWith("+++"))) {
        // "+++ …" is the file header only before the first hunk; after it, it is an added line that begins "++".
        line += 1;
        for (const t of words(plainText(l.slice(1)))) w.push({ t, line });
      } else if (!l.startsWith("-") && !l.startsWith("\\")) line += 1;
    }
    out.push({ file, w });
  }
  return out;
}

const SENSITIVE_SECTION = /\b(financ\w*|budget\w*|revenue|pricing|prices?|fees?|rates?|contracts?|contractors?|pay|payroll|compensation|salar\w+|invoic\w+|costs?|profit\w*|margin\w*|targets?|goals?|forecast\w*|projection\w*|kpis?|numbers|clients?|pipeline)\b/i;

/** The document as words, each with: its section heading, and whether it is a name the public material does not use. */
function readDoc(text, publicWords) {
  const out = [];
  let heading = "";
  const lower = new Set(String(text).match(/\b[a-z][a-z0-9]+\b/g) ?? []);
  for (const para of String(text).split("\n")) {
    const raw = para.match(/[A-Za-z0-9]+/g) ?? [];
    if (raw.length === 0) continue;
    // A heading: a short line that does not end a sentence.
    if (raw.length <= 8 && !/[.!?:;,]\s*$/.test(para.trim())) heading = para.trim();
    const sensitiveSection = SENSITIVE_SECTION.test(heading);
    raw.forEach((tok, i) => {
      const t = tok.toLowerCase().normalize("NFKD");
      // A NAME: capitalised mid-sentence, never written in lower case in the document, and not a word the public material uses.
      const name = i > 0 && /^[A-Z][a-z]+$/.test(tok) && !lower.has(t) && !publicWords.has(t);
      out.push({ t, digit: /\d/.test(tok), name, sensitiveSection });
    });
  }
  return out;
}

/** Does the partner's public material tell the builder to use this document as its source? */
export function namedAsSource(docPath, publicTexts) {
  const own = nameWords(docPath).filter((w) => w.length >= 4 && !NOT_A_NAME.has(w));
  for (const t of Array.isArray(publicTexts) ? publicTexts : []) {
    for (const s of String(t ?? "").replace(/\s+/g, " ").split(/(?<=[.!?])\s+/)) {
      const sw = new Set(words(s));
      if (own.some((w) => sw.has(w)) && /\b(?:source|basis|based on|build from|built from|draw from|drawn from|start with|read the|use the)\b/i.test(s)) return true;
    }
  }
  return false;
}

/** Every passage of the document in what the PR adds: where it is in the repo, and whether it carries what is private. */
export function passagesIn(docText, diff, publicTexts = []) {
  const publicWords = new Set((Array.isArray(publicTexts) ? publicTexts : []).flatMap((t) => words(t)));
  const doc = readDoc(docText, publicWords);
  if (doc.length < PASSAGE_WORDS) return [];
  const at = new Map();
  for (let i = 0; i + PASSAGE_WORDS <= doc.length; i += 1) {
    const k = doc.slice(i, i + PASSAGE_WORDS).map((d) => d.t).join(" ");
    if (!at.has(k)) at.set(k, i);
  }
  const found = [];
  for (const { file, w } of addedWordsByFile(diff)) {
    let open = null;
    for (let i = 0; i + PASSAGE_WORDS <= w.length; i += 1) {
      const start = at.get(w.slice(i, i + PASSAGE_WORDS).map((x) => x.t).join(" "));
      if (start === undefined) {
        open = null;
        continue;
      }
      if (open && start === open.docEnd - PASSAGE_WORDS + 1) open.docEnd += 1;
      else {
        open = { file, line: w[i].line, docStart: start, docEnd: start + PASSAGE_WORDS };
        found.push(open);
      }
    }
  }
  return found.map((p) => {
    const span = doc.slice(p.docStart, p.docEnd);
    const why = span.some((d) => d.sensitiveSection) ? "from a finance, contract, pay or targets section" : span.some((d) => d.digit) ? "carries a number, amount or date" : span.some((d) => d.name) ? "carries a name from the document" : null;
    return { file: p.file, line: p.line, words: span.length, sensitive: why !== null, why };
  });
}

/**
 * THE VERDICT. `docs` = [{ path, text | null, inPr? }] for the files `privateDocsIn` named (text null = unreadable; inPr =
 * where this PR adds those same bytes); `publicTexts` = the partner's request and the package's other documents;
 * `cameOver` = the paths of the emailed files a merge brought over.
 */
export function privateProof({ reading, paths, docs, diff, publicTexts = [], cameOver = [] }) {
  const sentence = privateSentenceOf({ reading });
  // No reading is never "no privacy": the build waits for the chief's reading rather than pass on a guess.
  // `unknown`: the check could not look. It still stops, and is told apart from having found the document.
  if (sentence === undefined) return { ok: false, unknown: true, checked: 0, reason: "the chief's reading of the partner's words is not on the job, so whether anything is private is unknown" };
  if (sentence === null) return { ok: true, checked: 0, line: null };
  const named = privateDocsIn(paths, sentence);
  // A merged job's sentence about a document this build never fetched cannot block the kept job: the file is not here to
  // copy. A merged job's emailed documents ARE here: then one of them has to be found and read.
  const moved = cameOver.filter((p) => !isPicture(p));
  if (named.length === 0 && reading.carried === true && moved.length === 0) return { ok: true, checked: 0, line: "private-document check: the privacy request came with a job merged into this one, and no file in this package is the one it names" };
  if (named.length === 0) return { ok: false, checked: 0, reason: "the partner asked for a document to stay private, but no file in the package could be identified as that document (none is named private or confidential, and none carries a word of the partner's sentence), so nothing proves it stayed out of the PR" };
  // The document itself, byte for byte, needs no reading: a file that cannot be read for words can still be published.
  // A picture has its own rule below, because a site's photo often shares a word with the sentence.
  const copied = (Array.isArray(docs) ? docs : []).filter((d) => named.includes(d.path) && !isPicture(d.path) && d.inPr);
  if (copied.length) return { ok: false, checked: 0, files: copied.map((d) => d.inPr), reason: `the private document itself "${copied.map((d) => d.path).join(", ")}" is in what would be pushed, at ${copied.map((d) => d.inPr).join(", ")}. Take it out, then rebuild` };
  const got = (Array.isArray(docs) ? docs : []).filter((d) => named.includes(d.path) && typeof d.text === "string");
  // A document that came over and cannot be read stops the build: nothing says what is in it. The job's own files need one
  // named document read and no more, because a site's photo often shares a word with the sentence.
  const unread = named.filter((p) => moved.includes(p) && !got.some((d) => d.path === p));
  const readable = got.filter((d) => words(d.text).length >= PASSAGE_WORDS);
  if (unread.length || readable.length === 0) return { ok: false, checked: 0, reason: `the private document (${(unread.length ? unread : named).join(", ")}) could not be read, so nothing proves it stayed out of the PR` };
  if (typeof diff !== "string") return { ok: false, unknown: true, checked: 0, reason: "the PR's diff could not be read, so nothing proves the private document stayed out of it" };
  // The job's own photo is there for the site, so one shared word does not keep it off. A picture is held back when it
  // came over with a merged job, its own name says private or confidential, or it is named after a private document.
  const names = documentNames(named);
  const shown = (Array.isArray(docs) ? docs : []).filter(
    (d) => named.includes(d.path) && isPicture(d.path) && d.inPr && (cameOver.includes(d.path) || saysPrivate(d.path) || namedLikeDocument(d.path, names, sentence)),
  );
  if (shown.length) return { ok: false, checked: readable.length, files: shown.map((d) => d.inPr), reason: `the picture "${shown.map((d) => d.path).join(", ")}", named like the private document, is in what this PR adds, at ${shown.map((d) => d.inPr).join(", ")}. Take it out, then rebuild` };
  const where = (ps) => {
    // Sources before built output: the line is fixed where it was written.
    const built = (f) => /^(?:dist|build|out)\//.test(f);
    const sorted = [...ps.filter((p) => !built(p.file)), ...ps.filter((p) => built(p.file))];
    return `${sorted.slice(0, 6).map((p) => `${p.file}:${p.line}`).join(", ")}${sorted.length > 6 ? `, and ${sorted.length - 6} more` : ""}`;
  };
  const used = [];
  for (const d of readable) {
    const passages = passagesIn(d.text, diff, publicTexts);
    const source = namedAsSource(d.path, publicTexts);
    const bad = passages.filter((p) => p.sensitive || !source);
    if (bad.length) {
      const whys = [...new Set(bad.map((p) => p.why ?? "the partner's material does not name this document as a source for the site"))];
      return { ok: false, checked: readable.length, files: [...new Set(bad.map((p) => p.file))], reason: `${bad.length} passage(s) of the private document "${d.path}" are in what this PR adds (${whys.join("; ")}), at ${where(bad)}. Take them out or say them without the document's words, figures and names, then rebuild; the partner asked that this document never be copied` };
    }
    used.push(...passages);
  }
  const line =
    `private-document check: ${readable.length} document(s) read; no figure, name or finance/contract/pay/targets passage in the PR's additions` +
    (used.length ? `. ${used.length} plain-prose passage(s) of the document are used as site copy, as the partner's material directs, at ${where(used)}` : "");
  return { ok: true, checked: readable.length, used: used.map((p) => ({ file: p.file, line: p.line, words: p.words })), line };
}
