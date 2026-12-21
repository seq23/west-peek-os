## West Peek OS add-on: executive-briefing

These are the West Peek OS specifics for this method.

- Three kinds, one bar. The daily is the Executive Intelligence Report (`docs/EXECUTIVE_BRIEF_SPECIFICATION.md`, prompt `PROMPT_VERSION` in `src/shared/intelligence/reportSchema.ts`). The weekly and the topic briefing are on request only, through the chief's `briefing` tool, never on a schedule (`src/shared/briefings/briefingRules.mjs`, `scripts/chiefs/briefing.mjs`).
- The readers are the two partners. Wren writes for the fund and the market; Walker for marketing, brand, culture and sponsors. "What this means for West Peek" is written from the west-peek and west-peek-ventures brains' Company, Priorities and Voice sections only (`scripts/chiefs/briefing-context.mjs`), and reaches the writer's prompt only, never the web-research task.
- Barred in every kind: astrology, horoscopes, tarot and anything spiritual; Fund I size, terms, fees, projections and offer language; brokerage material; LP, deal and partner names. The writer is told, a grader reads the meaning, and `wordFallback` is the last cut. A partner who asks for a barred topic gets one plain line (`NOT_COVERED_LINE`). Partner-facing text never names the owner's other system.
- Every briefing ends with the internal footer (`INTERNAL_FOOTER`): internal research, not an offer or recommendation, not to be forwarded. A briefing never goes to anyone but the partner who asked, on a private page behind their sign-in.
- Model order is `src/shared/ai/modelOrder.json`; never type a model id here.
