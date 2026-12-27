import { softMax } from "../scripts/validate/lib/soft-limit.mjs";
import { replyIntent } from "./helpers/aiShapes";
import { roundFirst } from "../scripts/duties/web-property-change.mjs";
import { sitesOf } from "../src/shared/intake/webPropertyChange";
import { describe, expect, it } from "vitest";
import {
  cleanPreviewUrls,
  currentPreviewLine,
  decidedSoFar,
  doneNotice,
  liveUrlsFrom,
  noticeWords,
  planNotice,
  previewReplyForms,
  previewNotice,
  questionNotice,
  STAGE,
  stageSubject,
  stuckNotice,
  type NoticeEmail,
  pagePathsFrom,
  withChangedPages,
} from "../src/shared/work/porterNotices";
import { lintExecEmail, renderExecEmail } from "../src/shared/email/execEmail";
import { changesTextOf, everyAskRecommended, opensWithApproval, LATE_THREAD_NOTE_PREFIX, NO_RECOMMENDATION, readApprovalReply, readAsks, stripLateThreadPrefix } from "../src/shared/work/approvalReply";
import { FAULT_PREFIX, keywordIntent, parseReplyIntent } from "../src/worker/services/replyIntent";
import { plainTitle } from "../src/shared/work/siteChange";
import { rebuildIntentFor } from "../src/worker/services/webPropertyChange";
// The Mac's reader, held to the same answers as the Worker's (one rule, two runtimes).
import { previewUrlsFrom, branchAlias, undeployedPreviewReason } from "../scripts/duties/web-property-change.mjs";

/**
 * PORTER'S EMAILS, ONE SCREEN, THE ANSWER FIRST (owner, 23 Sep 2026).
 *
 * "too long and i have no idea what he wants from me. it says blocked and i have no idea how to
 * unblock" — then: the reply options ARE the TL;DR; missing items are optional; the plan is on the
 * card; a preview link at every stopping point; the stage in plain words in the subject; "blocked"
 * only when he is.
 */

const render = (n: NoticeEmail) => renderExecEmail({ employee: "Porter", ...n, details: null });

const SIX_ASKS = [
  { question: "Orange: the package approves black and orange but gives no hex. Use the orange already live on westpeek.ventures (#c45a3c)?", recommended: "Yes, #c45a3c, held in one CSS token so a later change is one line" },
  { question: "Workshops copy: the brief calls the \"curated 'rooms'\" wording an early draft. Ship it as written?", recommended: "Yes, ship the brief's wording as written" },
  { question: "History gallery: the archive has 184 Instagram posts. Show nine event series, one flyer each, with a one-line description?", recommended: "Yes, those nine, and you edit the lines on the preview" },
  { question: "Replacing /about with the history retires public claims now on joinwestpeek.com. Retire them?", recommended: "Yes, retire them; the brief's story replaces them" },
  { question: "Image rights: the Ep 1–3 headshots came from third-party pages. OK to publish?", recommended: "For Ep 2 and 3, use the founder photos already live on westpeek.ventures" },
  { question: "Fonts: does West Peek's Maax licence cover self-hosting them as web fonts?", recommended: "Yes, self-host Maax" },
];
const FOUR_MISSING = [
  { item: "Sengo application link", where: "the pitch page" },
  { item: "Sengo logo", where: "the pitch page" },
  { item: "past pitch-winner records", where: "the pitch page" },
  { item: "Ep 4 and Ep 5 YouTube links", where: "the episodes page" },
];
const ROW_GREEN = { preview_url: "https://work-wpc-c9e36e8b.west-peek-community.pages.dev", pr_url: "https://github.com/seq23/join-west-peek-main/pull/31", check_state: "GREEN", check_green_at: "2026-09-23T17:40:00.000Z", placeholders_json: JSON.stringify(FOUR_MISSING.map((m) => m.item)) };

describe("the plan email (the 12:42 email she could not use, rewritten)", () => {
  const n = planNotice({ title: "Community site redesign", asks: SIX_ASKS, missing: FOUR_MISSING, previewLine: null, cardId: "wc_c9e36e8b" });
  const r = render(n);

  it("the subject names the stage: \"<plain title>: Plan ready\" — never \"blocked\", never the brief cut mid-word", () => {
    expect(r.subject).toBe("ACTION REQUIRED: Porter: Community site redesign: Plan ready");
    expect(r.subject).not.toMatch(/blocked|…/i);
  });

  it("the first line says what to do, with \"approved\"; the TL;DR block is first and carries all four reply forms", () => {
    const lines = r.text.split("\n");
    // 21 Nov 2026: the ask comes first, in bold, with what happens if he says nothing; then where it stands.
    expect(lines[0]).toMatch(/^\*\*TL;DR:\*\* \*\*Reply "approved" and I\'ll build the preview now, or "changes: …" with what to change first\.\*\* If I don\'t hear back, nothing goes live, it stays where it is, and I\'ll ask again in a couple of days\. Plan ready, with placeholders for the \*\*4\*\* missing items\. Nothing goes live until you approve the preview\./);
    expect(lines.slice(1, 5)).toEqual([
      "• **approved**: take my 6 recommendations and build the preview",
      "• **approved to production**: skip the preview and land on green",
      "• **changes: …**: hold it and tell me what to change",
      "• anything else: read as your answers to the decisions below",
    ]);
    expect(r.text.match(/\*\*approved\*\*:/g), "the options once, at the top — no duplicate at the bottom").toHaveLength(1);
  });

  it("six decisions, one line each with the recommendation in bold; missing items OPTIONAL, every one listed, never \"…and N more\"", () => {
    expect(r.text).toMatch(/\*\*6 decisions \(my recommendation in bold\)\*\*\n(• .+ → \*\*.+\*\*\n){6}/);
    expect(r.text).toMatch(/\*\*Missing items \(optional\)\*\*\n• Sengo application link\n• Sengo logo\n• past pitch-winner records\n• Ep \*{0,2}4\*{0,2} and Ep \*{0,2}5\*{0,2} YouTube links\n• You don't need these to continue\. I'll use placeholders; add them to Drive or attach them to any reply and I'll rebuild\./);
    expect(r.text).not.toMatch(/and \d+ more|please send/i);
  });

  it("no plan body, one card link, the first preview promised; under the length cap; a valid exec email", () => {
    expect(r.text).not.toMatch(/THE PLAN|WHAT WAS PROVEN|# /);
    expect(r.text).toMatch(/The full plan is on the card: https:\/\/os\.joinwestpeek\.com\/#\/work \(card wc_c9e36e8b\)/);
    expect(r.text).toMatch(/The first preview comes right after you approve the plan\./);
    softMax(noticeWords(n), 250, "plan notice words (fits one phone screen without the decisions)");
    expect(r.text.replace(/card wc_\S+/, "")).not.toMatch(/blocked/i);
    expect(lintExecEmail(r.subject, r.text, "Porter")).toEqual([]);
  });

  it("a plan re-sent after a preview exists carries the current preview line instead of the promise", () => {
    const again = render(planNotice({ title: "Community site redesign", asks: SIX_ASKS, missing: [], previewLine: currentPreviewLine(ROW_GREEN), cardId: "wc_x" }));
    expect(again.text).toMatch(/Current preview \(built 12:40 CT, \*\*4\*\* placeholders\): https:\/\/work-wpc-c9e36e8b\.west-peek-community\.pages\.dev/);
    expect(again.text).not.toMatch(/first preview comes/);
  });
});

describe("the preview email (owner's spec, 23 Sep 2026)", () => {
  const n = previewNotice({ title: "Community site redesign", previewLine: currentPreviewLine(ROW_GREEN), placeholders: FOUR_MISSING.map((m) => m.item), cardId: "wc_c9e36e8b" });
  const r = render(n);

  it("\"<title>: Preview ready\"; the TL;DR is the four reply options, first; then the link, what is still missing, the card", () => {
    expect(r.subject).toBe("ACTION REQUIRED: Porter: Community site redesign: Preview ready");
    const lines = r.text.split("\n");
    expect(lines[0]).toBe(`**TL;DR:** **Reply "approved" to put it live, or "changes: …" with what to adjust.** If I don't hear back, nothing goes live, it stays where it is, and I'll ask again in a couple of days. Preview ready, with **4** placeholders. Reply with one of these:`);
    expect(lines.slice(1, 5)).toEqual(previewReplyForms(4).map((f) => `• ${f}`));
    expect(r.text).toMatch(/\*\*Preview\*\*\n• Current preview \(built 12:40 CT, \*\*4\*\* placeholders\): https:\/\/work-wpc-c9e36e8b\.west-peek-community\.pages\.dev\n/);
    expect(r.text).toMatch(/\*\*Still missing \(optional\)\*\*\n• Sengo application link\n/);
    expect(r.text, "no PR link, no proof dump, no details block").not.toMatch(/github\.com|WHAT WAS PROVEN|Full details/);
    expect(lintExecEmail(r.subject, r.text, "Porter")).toEqual([]);
    softMax(noticeWords(n), 250, "preview notice words");
  });

  it("the preview lists what was decided, one line each, and how — so whoever holds the card sees what they signed off", () => {
    const answers = SIX_ASKS.map((a, i) => `${i + 1}. ${a.recommended} (approved as recommended)`);
    const decided = decidedSoFar(SIX_ASKS, answers, "Sequoia");
    expect(decided).toHaveLength(6);
    // "<topic>: <chosen answer, short>" (owner review, 23 Sep 2026) — the answer, not its backstory,
    // and never a line cut mid-sentence.
    expect(decided[0]).toBe("Orange: #c45a3c");
    expect(decided).toEqual(["Orange: #c45a3c", "Workshops copy: ship the brief's wording as written", "History gallery: those nine", "Replacing /about with the history retires public claims now on joinwestpeek.com: retire them", "Image rights: For Ep 2 and 3, use the founder photos already live on westpeek.ventures", "Fonts: self-host Maax"]);
    const r2 = render(previewNotice({ title: "Community site redesign", previewLine: currentPreviewLine(ROW_GREEN), placeholders: [], decided, cardId: "wc_x" }));
    expect(r2.text).toMatch(/\*\*Decided so far\*\*\n(• [^\n(…]+\n){6}/);
    expect(decidedSoFar(SIX_ASKS.slice(0, 1), ["use black, not orange"], "Scooter")).toEqual(["Orange: use black, as Scooter answered"]);
  });
});

describe("every notice names its stage, and no partner notice says \"Blocked\"", () => {
  const line = currentPreviewLine(ROW_GREEN);
  const notices: Array<[string, NoticeEmail]> = [
    [STAGE.PLAN, planNotice({ title: "T", asks: SIX_ASKS.slice(0, 1), missing: [], previewLine: line, cardId: "wc_1" })],
    [STAGE.PREVIEW, previewNotice({ title: "T", previewLine: line, placeholders: [], cardId: "wc_1" })],
    [STAGE.REBUILD, previewNotice({ title: "T", previewLine: line, placeholders: [], round: 3, cardId: "wc_1" })],
    [STAGE.QUESTION, questionNotice({ title: "T", question: ["Which Sengo logo — the black or the white?"], previewLine: line, missing: ["Sengo logo"], cardId: "wc_1" })],
    [STAGE.DONE, doneNotice({ title: "T", liveUrls: liveUrlsFrom("https://joinwestpeek.com/ → 200\nhttps://joinwestpeek.com/pitch → 200"), missing: ["Sengo logo"], previewLine: line, cardId: "wc_1" })],
    [STAGE.STUCK, stuckNotice({ title: "T", blockedBy: "the Mac has been asleep for 46 minutes", next: "Sequoia has been told.", previewLine: line, cardId: "wc_1" })],
  ];
  for (const [stage, n] of notices) {
    it(`${stage}: the subject is "<title>: ${stage}", the preview link rides on it, and it never says "blocked"`, () => {
      const r = render(n);
      expect(r.subject).toBe(`${stage === STAGE.DONE || stage === STAGE.STUCK ? "" : "ACTION REQUIRED: "}Porter: T: ${stage}`);
      expect(r.text).toMatch(/https:\/\/work-wpc-c9e36e8b\.west-peek-community\.pages\.dev/);
      const said = `${r.subject}\n${r.text}`.replace(/card wc_\S+/g, "");
      if (stage === STAGE.STUCK) expect(r.text).toMatch(/^\*\*TL;DR:\*\* We're on it, ETA (Mon|Tues|Wednes|Thurs|Fri)day\. What stopped it: the Mac has been asleep for \*\*46\*\* minutes/);
      expect(said).not.toMatch(/blocked/i);
      expect(lintExecEmail(r.subject, r.text, "Porter")).toEqual([]);
    });
  }
});

describe("merged is not said as live (#826 note 51)", () => {
  const base = { title: "T", liveUrls: [], missing: [], previewLine: null, cardId: "wc_1" };
  it("says live only when the live site was read, and otherwise says merged and that it was not checked", () => {
    const read = render(doneNotice({ ...base, proven: true }));
    expect(read.subject).toBe(`Porter: T: ${STAGE.DONE}`);
    expect(read.text).toContain("your change is published");
    for (const unread of [{ proven: false }, { merged: ["joinwestpeek.com: merged"] }]) {
      const said = render(doneNotice({ ...base, ...unread }));
      expect(said.subject).toBe("Porter: T: Merged");
      expect(said.text).toContain("I have not checked it on the live site.");
      expect(said.text).not.toContain("your change is published");
    }
  });
});

describe("the preview link: one per site the card changes, the branch alias, never a hash or another site", () => {
  const COMMENT = [
    "## Deploying with Cloudflare Pages",
    "<tr><td><strong>Preview URL:</strong></td><td><a href='https://3f2a1b9c.west-peek-community.pages.dev'>https://3f2a1b9c.west-peek-community.pages.dev</a></td></tr>",
    "<tr><td><strong>Branch Preview URL:</strong></td><td><a href='https://work-wpc-c9e36e8b.west-peek-community.pages.dev'>https://work-wpc-c9e36e8b.west-peek-community.pages.dev&lt;/a></td></tr>",
  ].join("\n");
  const ALL = [COMMENT, COMMENT.replaceAll("west-peek-community", "west-peek-ventures"), COMMENT.replaceAll("west-peek-community", "west-peek-productions")];
  const MANGLED = "https://3f2a1b9c.west-peek-community.pages.dev' · https://work-wpc-c9e36e8b.west-peek-community.pages.dev&lt;/a · https://3f2a1b9c.west-peek-ventures.pages.dev · https://work-wpc-c9e36e8b.west-peek-ventures.pages.dev · https://3f2a1b9c.west-peek-productions.pages.dev · https://work-wpc-c9e36e8b.west-peek-productions.pages.dev";

  it("the real bot comment for a community-only card yields exactly the community branch alias — on the Mac and in the Worker", () => {
    expect(previewUrlsFrom([], ALL, ["west-peek-community.pages.dev"], "work/wpc-c9e36e8b")).toBe("https://work-wpc-c9e36e8b.west-peek-community.pages.dev");
    expect(cleanPreviewUrls(ALL.join("\n"), ["west-peek-community.pages.dev"], "work/wpc-c9e36e8b")).toBe("https://work-wpc-c9e36e8b.west-peek-community.pages.dev");
  });

  it("13 Nov 2026 (wc_c548d043): the preview is the HEAD's deployment; an earlier commit's bot comment is no preview, and a green Pages build without one fails", () => {
    const old = COMMENT.replace("3f2a1b9", "fd56205");
    expect(previewUrlsFrom([], [old], ["west-peek-community.pages.dev"], "work/wpc-c9e36e8b", "d3fb0c6aa11")).toBeNull();
    expect(previewUrlsFrom([], [old.replace("fd56205", "d3fb0c6")], ["west-peek-community.pages.dev"], "work/wpc-c9e36e8b", "d3fb0c6aa11")).toBe("https://work-wpc-c9e36e8b.west-peek-community.pages.dev");
    expect(undeployedPreviewReason("GREEN", null, ["west-peek-community.pages.dev"], "https://github.com/x/y/pull/1")).toMatch(/has not deployed the latest commit/);
    expect(undeployedPreviewReason("GREEN", "https://work-x.west-peek-community.pages.dev", ["west-peek-community.pages.dev"], "pr")).toBeNull();
    expect(undeployedPreviewReason("GREEN", null, [], "pr")).toBeNull();
  });

  it("the mangled value stored on wc_c9e36e8b reaches her as the one clean link", () => {
    expect(currentPreviewLine({ ...ROW_GREEN, preview_url: MANGLED }, [], { pagesHosts: ["west-peek-community.pages.dev"], branch: "work/wpc-c9e36e8b" })).toMatch(/: https:\/\/work-wpc-c9e36e8b\.west-peek-community\.pages\.dev$/);
  });

  it("the two readers agree on every fixture", () => {
    const cases: Array<[string[], string[], string]> = [
      [ALL, ["west-peek-community.pages.dev"], "work/wpc-c9e36e8b"],
      [[COMMENT], [], ""],
      [["https://11aa22bb.west-peek-ventures.pages.dev"], ["west-peek-community.pages.dev"], "b"],
      [["| Preview URL | https://3f9a1c2e-west-peek-live.seq-taylor.workers.dev |"], [], ""],
      [["deployed to https://west-peek-live.seq-taylor.workers.dev"], [], ""],
    ];
    for (const [bodies, hosts, branch] of cases) expect(cleanPreviewUrls(bodies.join("\n"), hosts, branch)).toBe(previewUrlsFrom([], bodies, hosts, branch));
    expect(branchAlias("work/wpc-c9e36e8b")).toBe("work-wpc-c9e36e8b");
  });
});

describe("the words", () => {
  it("\"publish\" and \"changes:\" are read, and each maps to what she asked of a preview", () => {
    expect(readApprovalReply("publish").kind).toBe("PUBLISH");
    expect(readApprovalReply("Publish!\n\nSent from my iPhone").kind).toBe("PUBLISH");
    expect(readApprovalReply("changes: swap the logo"), "\"changes: …\" is instructions, never a hold (27 Sep 2026)").toEqual({ kind: "CHANGES", text: "changes: swap the logo" });
    expect(readApprovalReply("no")).toEqual({ kind: "REFUSED", text: "no" });
    expect(rebuildIntentFor("publish", readApprovalReply("publish"))).toBe("PUBLISH");
    expect(rebuildIntentFor("preview", readApprovalReply("preview"))).toBe("PREVIEW");
    expect(rebuildIntentFor("I added missing items", readApprovalReply("I added missing items"))).toBe("PREVIEW");
    expect(rebuildIntentFor("Attached: logo.png", readApprovalReply("Attached: logo.png"))).toBe("PREVIEW");
    expect(rebuildIntentFor("changes: bigger header", readApprovalReply("changes: bigger header"))).toBe("CHANGES");
    // FREE TEXT IS NOT A KEYWORD REBUILD (27 Sep 2026): the runner reads it for its intent — CONTINUE
    // with changes rebuilds, CONTINUE without lands, STOP holds, a QUESTION is answered.
    expect(rebuildIntentFor("make the header bigger", readApprovalReply("make the header bigger")), "free text is read for intent by the runner, not here").toBeNull();
    expect(keywordIntent("make the header bigger")).toBeNull();
    expect(rebuildIntentFor("approved", readApprovalReply("approved")), "approved lands; it is not a rebuild").toBeNull();
    expect(rebuildIntentFor("stop", readApprovalReply("stop")), "stop holds").toBeNull();
    expect(rebuildIntentFor("approved to production", readApprovalReply("approved to production"))).toBeNull();
  });
});

describe("the plan as an FYI: every ask carries a recommendation (owner, 27 Sep 2026)", () => {
  const SIX = [
    { question: "Orange: the package approves black and orange but gives no hex. Use the orange already live on westpeek.ventures (#c45a3c)?", recommended: "Yes, #c45a3c, held in one CSS token" },
    { question: "Workshops copy: ship the brief's wording as written?", recommended: "Yes, ship it as written" },
  ];
  const render = (n: NoticeEmail) => renderExecEmail({ employee: "Porter", what: n.what, tldr: n.tldr, tldrBullets: n.tldrBullets, sections: n.sections, ask: n.ask, details: null });

  it("everyAskRecommended: no asks, or every ask with a recommendation → true; one ask without → false; readAsks marks a missing one", () => {
    expect(everyAskRecommended([])).toBe(true);
    expect(everyAskRecommended(SIX)).toBe(true);
    expect(everyAskRecommended([...SIX, { question: "Which headshot?", recommended: NO_RECOMMENDATION }])).toBe(false);
    expect(everyAskRecommended([{ question: "Which headshot?", recommended: "   " }])).toBe(false);
    expect(readAsks([{ question: "Which headshot?" }])).toEqual([{ question: "Which headshot?", recommended: NO_RECOMMENDATION }]);
    expect(everyAskRecommended(readAsks(["Which headshot? — recommended: the studio one"]))).toBe(true);
  });

  it("the FYI says \"Going ahead\" in the subject and first line, lists the decisions as taken, never asks for \"approved\", and still promises the preview stop", () => {
    const r = render(planNotice({ title: "Community site redesign", asks: SIX, missing: [{ item: "Sengo logo", where: "/pitch" }], previewLine: null, cardId: "wc_77f52b33", fyi: true }));
    expect(r.subject).toBe("Porter: Community site redesign: Going ahead");
    expect(r.text).toMatch(/^\*\*TL;DR:\*\* Going ahead with these — every decision had my recommendation, so I've taken them and started the build, with placeholders for the \*{0,2}1\*{0,2} missing item\. Reply \*\*changes: …\*\* to steer\. Nothing goes live until you approve the preview\.\n• nothing needed: I've taken my \*{0,2}2\*{0,2} recommendations and started the build\n• \*\*changes: …\*\*: I'll make them as I build\n• \*\*stop\*\*: hold it — nothing is built or landed until you say otherwise\n• anything else you write is read as instructions\n/);
    expect(r.text).toMatch(/\*\*2 decisions, taken as I recommended \(in bold\)\*\*\n• Orange: .* → \*\*Yes, #c45a3c, held in one CSS token\*\*\n/);
    expect(r.text).toMatch(/\*\*Preview\*\*\n• The preview link comes when the build is green; nothing goes live until you approve it\./);
    expect(r.text, "an FYI asks for nothing").not.toMatch(/Reply \*\*approved\*\*|\*\*approved\*\*:/);
    expect(lintExecEmail(r.subject, r.text, "Porter")).toEqual([]);
    // The asking form is unchanged for a plan with a real question.
    const asking = render(planNotice({ title: "Community site redesign", asks: SIX, missing: [], previewLine: null, cardId: "wc_1" }));
    expect(asking.subject).toBe("ACTION REQUIRED: Porter: Community site redesign: Plan ready");
    expect(asking.text).toMatch(/\*\*Reply "approved" and I'll build the preview now/);
  });

  it("ACTION REQUIRED leads the subject only when the partner must act, once, before the employee's name (owner, 17 Nov 2026)", () => {
    const subject = (stage: string, title = "Community site redesign") => renderExecEmail({ employee: "Porter", what: stageSubject(title, stage), tldr: "x", tldrBullets: [], sections: [{ label: "A", bullets: ["b"] }], details: null }).subject;
    for (const stage of [STAGE.PLAN, STAGE.PREVIEW, STAGE.REBUILD, STAGE.QUESTION, STAGE.UNCHANGED]) {
      expect(subject(stage), stage).toBe(`ACTION REQUIRED: Porter: Community site redesign: ${stage}`);
      expect(lintExecEmail(subject(stage), "**TL;DR:** x", "Porter").filter((v) => /subject/.test(v)), stage).toEqual([]);
    }
    for (const stage of [STAGE.RECEIVED, STAGE.GOING_AHEAD, STAGE.STUCK, STAGE.ASLEEP, STAGE.DONE]) expect(subject(stage), stage).toBe(`Porter: Community site redesign: ${stage}`);
    // Never twice: a title or `what` that already carries it (a card raised from a reply to one of these emails).
    expect(subject(STAGE.PLAN, "ACTION REQUIRED: Porter: Community site redesign")).toBe("ACTION REQUIRED: Porter: Community site redesign: Plan ready");
    expect(renderExecEmail({ employee: "Porter", what: "ACTION REQUIRED: ACTION REQUIRED: Porter: X", tldr: "x", tldrBullets: [], sections: [{ label: "A", bullets: ["b"] }], details: null }).subject).toBe("ACTION REQUIRED: Porter: X");
    expect(plainTitle({ title: "From scooter@westpeek.ventures: Re: ACTION REQUIRED: Porter: Plan ready", kind: "WEB_PROPERTY_CHANGE", host: null, subject: "Re: ACTION REQUIRED: Porter: Plan ready", ask: "Carlos image. All good." })).toBe("Plan ready");
  });

  it("the employee prefix is added once, whatever the title carries (\"Porter: Porter: Got it\", 27 Sep 2026)", () => {
    const r = renderExecEmail({ employee: "Porter", what: stageSubject("Porter: Got it", STAGE.PLAN), tldr: "x", tldrBullets: [], sections: [{ label: "A", bullets: ["b"] }], details: null });
    expect(r.subject).toBe("ACTION REQUIRED: Porter: Got it: Plan ready");
    expect(renderExecEmail({ employee: "Porter", what: "Porter: Porter: Got it", tldr: "x", tldrBullets: [], sections: [{ label: "A", bullets: ["b"] }], details: null }).subject).toBe("Porter: Got it");
    // And the title never becomes "Porter" in the first place: a request that arrived as a reply to
    // one of Porter's own emails is named by what the email was about.
    expect(plainTitle({ title: "From scooter@westpeek.ventures: Porter: Community site redesign — now yours", kind: "WEB_PROPERTY_CHANGE", host: null, subject: "Porter: Community site redesign — now yours", ask: "Hey Hey!\n\nI saw the community-site preview and the placeholders." })).toBe("Community site redesign");
    expect(plainTitle({ title: "From scooter@westpeek.ventures: Re: Porter: Porter: Plan ready", kind: "WEB_PROPERTY_CHANGE", host: null, subject: "Re: Porter: Porter: Plan ready", ask: "Carlos image. All good." })).toBe("Plan ready");
  });
});

describe("a partner's reply is permission to continue (owner, 27 Sep 2026): the pure readers", () => {
  it("only an explicit stop is REFUSED; \"No problem, looks great\" is not", () => {
    for (const stop of ["no", "No.", "stop", "Stop the build for now", "hold off", "Hold off until Monday", "not approved", "don't build it yet", "Do not land this", "wait, I want to look first", "not yet"]) {
      expect(readApprovalReply(stop).kind, stop).toBe("REFUSED");
    }
    for (const go of ["No problem, looks great", "No worries — approved", "Nope, nothing to change, go", "Not bad! ship it", "Carlos image\n\nI was saying we don't have a hero image but we just need to design it without. All good. Yes will upload 4 and 5 for sure soon"]) {
      expect(readApprovalReply(go).kind, go).toBe("ANSWERS");
    }
    expect(readApprovalReply("approved").kind).toBe("APPROVED");
    // A salutation is never the reply (19 Nov 2026, wc_c548d043).
    expect(readApprovalReply("Hey Porter!\n\nApproved.").kind).toBe("APPROVED");
    expect(readApprovalReply("Hi Porter and Sequoia,\n\nstop").kind).toBe("REFUSED");
    expect(readApprovalReply("Hey, stop the build").kind, "'Hey, stop' is not a greeting to skip").toBe("ANSWERS");
    expect(opensWithApproval("Hey Porter!\n\nApproved. Please publish it and send the live links.")).toBe(true);
    expect(opensWithApproval("Approved, but swap the logo first")).toBe(false);
    expect(opensWithApproval("Approved to production. Ship it")).toBe(false);
    expect(opensWithApproval("Hey Porter!\n\nPlease swap the logo.")).toBe(false);
    expect(opensWithApproval("Hey Porter!")).toBe(false);

    expect(readApprovalReply("changes: swap the logo").kind).toBe("CHANGES");
    expect(changesTextOf("changes: swap the logo")).toBe("swap the logo");
    expect(changesTextOf("Change: swap the logo")).toBe("swap the logo");
  });

  it("keywordIntent (the last resort when no reader answered) decides the keywords and returns null for free text", () => {
    expect(keywordIntent("approved")).toMatchObject({ kind: "CONTINUE", changes: null, reading: { kind: "APPROVED" }, source: "KEYWORD" });
    expect(keywordIntent("Publish!\n\nSent from my iPhone")).toMatchObject({ kind: "CONTINUE", reading: { kind: "PUBLISH" } });
    expect(keywordIntent("changes: swap the logo")).toMatchObject({ kind: "CONTINUE", changes: "swap the logo", reading: { kind: "CHANGES" } });
    expect(keywordIntent("hold off")).toMatchObject({ kind: "STOP", reading: { kind: "REFUSED" } });
    expect(keywordIntent("Attached: logo.png")).toMatchObject({ kind: "CONTINUE", changes: null });
    expect(keywordIntent("No problem, looks great"), "free text goes to the reader").toBeNull();
    expect(keywordIntent("Can we make the orange darker on mobile?")).toBeNull();
    expect(keywordIntent("Do you have a link to the dashboard yet?"), "a plain question is still read by the reader").toBeNull();
  });

  it("a partner reporting that what Porter built does not work is a fix to rebuild, never a question (Scooter, 13 Nov 2026)", () => {
    const scooter = "Hey porter, i tried accessing the dashboard and got the screenshot below.\ncna you resend the link with the password\n\nI keep getting this error";
    // The one reader reads it as a FIX: carried as the change to make, so at the preview it rebuilds.
    const read = parseReplyIntent(replyIntent({ intent: "FIX", door: "BUILD", reason: "the sign-in refused him" }), scooter);
    expect(read).toMatchObject({ kind: "CONTINUE", question: null, door: "BUILD", source: "MODEL" });
    expect(read.changes).toContain(FAULT_PREFIX);
    expect(read.changes).toContain("resend the link with the password");
    // A reader that cannot run still carries his words on as the change — never an answer to a question.
    expect(parseReplyIntent("", scooter)).toMatchObject({ kind: "CONTINUE", changes: scooter, source: "FALLBACK" });
    // A fault report is free text for the reader, never decided by a word list.
    expect(keywordIntent(scooter)).toBeNull();
  });

  it("a fault report the reader filed under the answer door still goes to the build door, in his words", () => {
    const scooter = "The sign-up button on the page you made does nothing when I tap it";
    const read = parseReplyIntent(replyIntent({ intent: "FIX", door: "ANSWER", reason: "a broken button" }), scooter);
    expect(read).toMatchObject({ kind: "CONTINUE", door: "BUILD", question: null, nothing: false });
    expect(read.changes).toBe(`${FAULT_PREFIX}${scooter}`);
  });

  it("parseReplyIntent reads the fixed format strictly and FAILS OPEN to CONTINUE with the words carried", () => {
    expect(parseReplyIntent(replyIntent({ intent: "CONTINUE", reason: "agreement in other words" }), "No problem, looks great")).toMatchObject({ kind: "CONTINUE", changes: null, question: null, source: "MODEL" });
    expect(parseReplyIntent(replyIntent({ intent: "CONTINUE", changes: "make the hero the group shot", reason: "go-ahead with one change" }), "Looks good but make the hero the group shot"), "the change carried is his whole reply, never the reader's line").toMatchObject({ kind: "CONTINUE", changes: "Looks good but make the hero the group shot" });
    expect(parseReplyIntent(replyIntent({ intent: "STOP", reason: "says to hold" }), "Let's not do this yet")).toMatchObject({ kind: "STOP" });
    expect(parseReplyIntent(replyIntent({ intent: "QUESTION", question: "Is the orange the final hex?", reason: "asks" }), "Is the orange the final hex?")).toMatchObject({ kind: "QUESTION", question: "Is the orange the final hex?" });
    expect(parseReplyIntent(replyIntent({ intent: "QUESTION", reason: "asks" }), "Is it final?"), "a QUESTION with no question text carries the reply as the question").toMatchObject({ kind: "QUESTION", question: "Is it final?" });
    expect(parseReplyIntent("garbage", "Looks great to me"), "unreadable → CONTINUE, the words carried as instructions, never a block").toMatchObject({ kind: "CONTINUE", changes: "Looks great to me", source: "FALLBACK" });
    expect(parseReplyIntent("", "Looks great to me")).toMatchObject({ kind: "CONTINUE", source: "FALLBACK" });
  });

  it("a long reply's content reaches the build whole, never the reader's one-line summary (Scooter's case studies, 18 Nov 2026)", () => {
    const cases = ["NCTA Education Foundation", "Executive Leadership Council", "Foundation for The Mid-South", "TNTP"]
      .map((c, i) => `Client: ${c}\nThe Problem: problem ${i}.\nWhat we did: work ${i}.\nResults: result ${i}, reach up 327%.`).join("\n\n");
    const scooter = `Hey Porter,\n\nCase-study copy for the site is below. Please add it to the Case studies page as written and send me another preview.\n\n-----\n\n${cases}`;
    const summary = "Add the case-study copy to the Case studies page as written, with the five attached images. Send me another preview.";
    for (const intent of ["CONTINUE", "QUESTION"]) {
      const read = parseReplyIntent(replyIntent({ intent: intent as never, door: "BUILD", buildIn: "EXISTING", changes: summary, question: `What is needed to point the domain?`, reason: `copy to add` }), scooter);
      expect(read.changes, intent).toBe(scooter);
      for (const c of ["Executive Leadership Council", "result 3, reach up 327%"]) expect(read.changes, `${intent}: ${c}`).toContain(c);
    }
    // Nothing to change stays nothing: the reader still decides WHETHER there is a change.
    expect(parseReplyIntent(replyIntent({ intent: "CONTINUE", reason: `thanks` }), scooter).changes).toBeNull();
  });

  it("a late-thread note is marked with one prefix, read back by the runner", () => {
    const note = `${LATE_THREAD_NOTE_PREFIX}approved`;
    expect(stripLateThreadPrefix(note)).toEqual({ late: true, text: "approved" });
    expect(stripLateThreadPrefix("approved")).toEqual({ late: false, text: "approved" });
  });
});

describe("pagePathsFrom / withChangedPages — the preview links each changed page (9 Oct 2026)", () => {
  it("reads public pages from a PR's changed files and skips everything that is not a page", () => {
    expect(
      pagePathsFrom(["public/entry.html", "public/rules/index.html", "public/index.html", "functions/api/vote.ts", "public/app.js", "public/styles.css", "README.md", "src/pages/about.astro", "src/pages/[slug].astro", "app/(site)/press/page.tsx", "public/404.html"]),
    ).toEqual(["/", "/entry", "/rules", "/about", "/press"]);
    expect(pagePathsFrom(["functions/_middleware.ts", "wrangler.toml"])).toEqual([]);
    expect(pagePathsFrom(null)).toEqual([]);
  });
  it("in a repo of several sites, links only the job's own site's pages, at that site's root (13 Nov 2026)", () => {
    // The real PR (join-west-peek-main#36) a Productions job opened: it rebuilt dist/community/* too.
    const files = ["RUNBOOK.md", "dist/community/404.html", "dist/community/about.html", "dist/community/episodes/kimberly-gant/index.html", "dist/community/join.html",
      "dist/productions/about.html", "dist/productions/index.html", "dist/productions/work.html", "dist/productions/community-as-a-service/index.html", "dist/productions/assets/productions.css",
      "dist/ventures/thesis.html", "shared/identity.json", "sites/productions/about.html", "sites/productions/start.html", "sites/productions/what-we-do.html", "sites/productions/_redirects"];
    const pages = pagePathsFrom(files, 8, sitesOf("westpeekproductions.com"));
    expect(pages).toEqual(["/", "/about", "/work", "/community-as-a-service", "/start", "/what-we-do"]);
    // Negative: unscoped, the same files led with another site's pages under the wrong prefix.
    expect(pagePathsFrom(files)).toContain("/community/about");
    expect(pages.some((p) => p.startsWith("/community/") || p.startsWith("/productions") || p.startsWith("/sites/"))).toBe(false);
    // A one-site repo (".") or an unknown host is unscoped, as before.
    expect(pagePathsFrom(["public/entry.html"], 8, ["."])).toEqual(["/entry"]);
    expect(pagePathsFrom(["public/entry.html"], 8, sitesOf(null))).toEqual(["/entry"]);
  });
  it("a rebuild links the pages THIS round changed, even when the PR changed more than fit (18 Nov 2026, wc_c548d043)", () => {
    // The real PR (join-west-peek-main#37): Scooter's photos and menu reorder touched /work and every page's menu,
    // but the PR's whole diff sorted and cut at eight linked /about … /in-house-vs-agency-event-production and never /work.
    const pr = ["dist/productions/about.html", "dist/productions/community-as-a-service/index.html", "dist/productions/dashboard/index.html", "dist/productions/event-production-cost.html",
      "dist/productions/get-in-touch.html", "dist/productions/how-to-choose-a-virtual-event-platform.html", "dist/productions/in-house-vs-agency-event-production.html",
      "dist/productions/index.html", "dist/productions/start.html", "dist/productions/what-we-do.html", "dist/productions/work.html", "sites/productions/work.html"];
    const round = ["dist/productions/assets/img/work/fms-1.webp", "sites/productions/work.html", "dist/productions/work.html", "scripts/first_run.mjs"];
    const pages = pagePathsFrom(roundFirst(pr, round), 8, sitesOf("westpeekproductions.com"));
    expect(pages).toHaveLength(8);
    expect(pages.slice(0, 2)).toEqual(["/", "/work"]);
    // Negative: the PR's files alone (a first build) keep their own order, and /work falls past the cut.
    expect(pagePathsFrom(roundFirst(pr, []), 8, sitesOf("westpeekproductions.com"))).not.toContain("/work");
  });
  it("adds one link per changed page to a single clean link; the root page is the root link itself", () => {
    const root = "https://work-wpc-739461bd.topbarz-voting.pages.dev";
    expect(withChangedPages(root, JSON.stringify(["/", "/entry", "/rules"]))).toBe(`${root} — changed pages: ${root}/entry · ${root}/rules`);
    expect(withChangedPages(root, null)).toBe(root);
    expect(withChangedPages(`${root} · https://x.other.pages.dev`, JSON.stringify(["/entry"]))).toBe(`${root} · https://x.other.pages.dev`);
    expect(withChangedPages(null, JSON.stringify(["/entry"]))).toBeNull();
  });
});

describe("a fault of ours reads \"we're on it\" with a day, and asks nothing of a partner", () => {
  it("the day is two working days out, skipping the weekend, in Central time", async () => {
    const { etaDay } = await import("../src/shared/work/blocks");
    expect(etaDay(new Date("2026-12-22T15:00:00Z")), "Tuesday").toBe("Thursday");
    expect(etaDay(new Date("2026-12-24T15:00:00Z")), "Thursday").toBe("Monday");
    expect(etaDay(new Date("2026-12-26T15:00:00Z")), "Saturday").toBe("Tuesday");
    expect(etaDay(new Date("2026-12-23T03:00:00Z")), "Tuesday evening in Chicago").toBe("Thursday");
  });
  it("a re-ask for our own fault carries no ask and never says waiting on you or blocked", async () => {
    const { reAskEmail } = await import("../src/shared/work/blocks");
    const base = { nag: 2, days: 4, title: "T", cardId: "wc_1", needed: "The job stopped part way.", nextAskAt: "2026-12-29T15:00:00Z", now: new Date("2026-12-22T15:00:00Z") };
    const ours = reAskEmail({ ...base, onUs: true });
    expect(ours.what).toBe("T: we're on it");
    expect(ours.tldr).toBe("We're on it, ETA Thursday. Nothing for you to do.");
    expect(ours.ask).toBeUndefined();
    expect(JSON.stringify(ours)).not.toMatch(/waiting on you|blocked/i);
    expect(reAskEmail(base).ask, "a real question still asks").toBeDefined();
  });
});
