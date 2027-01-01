# Trend story link check: a refused visit is not a dead page

Built: the quarterly trend story reads 401, 403, 405, 429 and a Cloudflare bot challenge as turned away, not
dead. Not found, gone, server faults, timeouts and no answer are still dead. When the story is refused, the
card names the links that did not open with what each answered.

PROVEN: `tests/trendLinkCheck.test.ts` (local test database and stand-ins, no live web).
UNPROVEN: what the two links in the refused story answered to the Worker (not recorded at the time). A story
still stops on one cited dead link. The other Learning Club checks, Productions and the blog keep the old check.

## After review (failed at 82365850)

A refused page is no longer counted as a live source: a story needs three pages that opened. A refused page is
kept in the Research library marked "Not opened" with what it answered, gets no `tlc_source` row, and the card
says how many would not open. `tests/trendLinkCheck.test.ts` now also runs `runTlcCard` with its own default
check (a stand-in `fetch`): with the old check put back, four of those tests go red. A topic idea's refused link
is marked the same way.
