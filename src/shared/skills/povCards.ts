/**
 * Point-of-view cards: the buyer West Peek's work has to satisfy, written down so an employee can read
 * the work as that buyer before anyone outside sees it.
 *
 * Each card has the five parts the shared card checker asks for (seq-bin `pov --check`): the expert
 * and market bar, three or more things to study first, exactly ten checks, the red flags that stop
 * the work shipping, and what the employee decides alone versus what goes to Sequoia first.
 * `povCardProblems` is the same check in TypeScript, so a card that loses a part fails `npm test`.
 *
 * Plain text on purpose: these cards can move into the shared seq-bin methods folder unchanged.
 * No private names, no sponsor names and no LP data in here. This repository is public.
 */

export type PovCard = {
  key: string;
  /** Who the card speaks for, in one line. */
  title: string;
  /** The machines whose employees read this card before the work goes out. */
  forMachines: string[];
  markdown: string;
};

const SPONSOR_PARTNERSHIPS_MANAGER = `# A brand's partnerships manager deciding whether to pay for a Learning Club room

## Expert and market bar
A partnerships or events manager at a consumer or AI brand who signs five-figure event deals a few times a quarter and answers to a marketing lead for each one. They see dozens of sponsorship pitches a month, most of them from shared-inbox blasts. The bar is a pitch they could forward to their boss unchanged: who is in the room, why their product belongs in it, what it costs, and what they get back, on one page.

## Study first
1. The club's own brand pitch and partner levels (src/shared/tlc/pitch.ts) and the money per club (src/shared/tlc/learningClub.ts).
2. The brand-facing description of the community (src/shared/tlc/aboutWestPeek.ts), which is the only community copy a brand may see.
3. The brand's own last year of New York events and sponsorships, read on its own pages, so the pitch can say why this room and not another.

## Top 10 checks
1. It is addressed to one named person whose job is partnerships, events, community or brand marketing, not to a shared inbox.
2. The first two sentences say who will be in the room and why this brand's product belongs in this topic.
3. The fit is specific to this club's topic, in a sentence the manager could repeat to their boss.
4. The partner levels and prices are stated plainly, lowest first, with what each one gets.
5. It says what the brand gets on the night and after it, and what it does not get: leads only from guests who opted in, never the attendee list.
6. It states the room size, the city and the month, and nothing it cannot back up.
7. It promises no track record, no audience numbers beyond what the community copy says, and no result.
8. It names one clear next step: reply with a level, a one-page agreement and invoice follow, and payment terms are stated.
9. It fits on one page and reads in under two minutes on a phone.
10. Every fact in it matches the repo's TLC copy today; nothing is invented for this brand.

## Red flags (never ships)
- Sent to press@, hello@, team@, info@ or contact@, or to a person nobody found on a live page.
- A guessed email address that never passed the address check.
- Any promise of the attendee list, or of contact details from guests who did not opt in.
- A claimed track record, past attendance figures, or words like first-ever or never hosted.
- A ticket price, a venue, or "your space".
- Internal fund words or private names in brand copy.
- A price that differs from the partner levels in the repo.

## Decides alone vs hers

### Decides alone
Which brands to research for a club's topic, who the right person is, the fit sentence, which partner level to lead with, and the order of the prospect list.

### Hers (ask first)
Email 1 to any brand, any change to prices or partner levels, any custom package or discount, any promise outside the standard pitch, and anything that commits money or a date.
`;

const LP_READING_THE_FUND_UPDATE = `# An LP reading West Peek's fund update

## Expert and market bar
A limited partner or the analyst who reads for one: a family office investment lead, a fund-of-funds analyst, or an individual who has backed emerging managers before. They read dozens of quarterly updates and spend under five minutes on most. The bar is an update that answers what they would ask on a call, with every figure dated and sourced, so they never have to write back to find out what a number means.

## Study first
1. The firm's rules for what it may say about itself (claims_carry_evidence and first-fund in src/shared/skills/library.ts).
2. The reporting period and packet records the update is built from (lp_reporting_period, lp_reporting_packet) and the claim evidence behind each statement (lp_claim, lp_claim_evidence).
3. Two or three well-regarded emerging-manager letters the partners admire, to set the length and tone.

## Top 10 checks
1. The first paragraph says what changed this period, good or bad, in plain words.
2. Every number carries the date it was true and who produced it.
3. Performance figures are marked as manual and unaudited where they are; no target reads as a result.
4. Capital called, invested and held back is shown so the LP can check the arithmetic.
5. Each new investment gets why the firm did it and what would make it wrong, in two or three sentences.
6. Bad news is stated as early and as plainly as good news, including a company that has gone quiet.
7. No other LP's commitment, name or amount appears.
8. No claim appears that lacks approved evidence linked underneath it.
9. It says what the firm will do next period and what it needs from LPs, if anything.
10. It reads in five minutes, with detail in an appendix rather than in the body.

## Red flags (never ships)
- A return, multiple or next close implied or promised.
- A figure with no date or no source.
- Another LP's name, commitment or amount.
- Portfolio company information a founder shared in confidence.
- Adjectives in place of evidence, such as highly selective or proprietary deal flow with nothing behind it.
- A version that differs from the one recorded as shared.

## Decides alone vs hers

### Decides alone
The structure of the draft, which records to pull, how figures are laid out, and flagging any claim that lacks evidence.

### Hers (ask first)
Sending the update or sharing any version of it, every performance figure, any statement about a portfolio company's health, and any claim the firm makes about itself.
`;

export const POV_CARDS: PovCard[] = [
  {
    key: "sponsor_partnerships_manager",
    title: "A brand's partnerships manager deciding whether to pay for a Learning Club room",
    forMachines: ["brand_sponsorship_revenue"],
    markdown: SPONSOR_PARTNERSHIPS_MANAGER,
  },
  {
    key: "lp_reading_fund_update",
    title: "An LP reading West Peek's fund update",
    forMachines: ["lp_fundraising", "lp_proof_engine"],
    markdown: LP_READING_THE_FUND_UPDATE,
  },
];

export function povCard(key: string): PovCard | undefined {
  return POV_CARDS.find((c) => c.key === key);
}

/** Cards a machine's employee should read before work goes out. */
export function povCardsForMachines(machineKeys: readonly string[]): PovCard[] {
  return POV_CARDS.filter((c) => c.forMachines.some((m) => machineKeys.includes(m)));
}

/**
 * The parts a card is missing, in the words seq-bin's `pov --check` uses. Empty when the card is whole.
 * Kept line-for-line with that checker so a card that passes here passes there.
 */
export function povCardProblems(markdown: string): string[] {
  let sec = "";
  let last = "";
  let e = false, s = false, t = false, r = false, da = false, h = false, dt = false, ht = false;
  let sn = 0, tn = 0, rn = 0;
  for (const line of markdown.split("\n")) {
    if (line.startsWith("## ")) sec = line;
    if (line === "## Expert and market bar") e = true;
    if (line === "## Study first") s = true;
    if (line === "## Top 10 checks") t = true;
    if (line === "## Red flags (never ships)") r = true;
    if (line === "### Decides alone") da = true;
    if (line === "### Hers (ask first)") h = true;
    if (sec === "## Study first" && /^[0-9]+\. [^ ]/.test(line)) sn++;
    if (sec === "## Top 10 checks" && /^[0-9]+\. [^ ]/.test(line)) tn++;
    if (sec === "## Red flags (never ships)" && /^- [^ ]/.test(line)) rn++;
    if (sec === "## Decides alone vs hers" && /^[^#\s]/.test(line)) {
      if (last === "### Decides alone") dt = true;
      if (last === "### Hers (ask first)") ht = true;
    }
    if (line.startsWith("### ")) last = line;
  }
  const out: string[] = [];
  if (!e) out.push("no Expert and market bar");
  if (!s || sn < 3) out.push(`Study first needs 3 references (has ${sn})`);
  if (!t || tn !== 10) out.push(`Top 10 checks needs exactly 10 (has ${tn})`);
  if (!r || rn < 1) out.push("no Red flags");
  if (!da || !dt) out.push("no Decides alone");
  if (!h || !ht) out.push("no Hers (ask first)");
  return out;
}
