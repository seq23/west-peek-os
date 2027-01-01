# Trend story link check: a refused visit is not a dead page

Built: the quarterly trend story reads 401, 403, 405, 429 and a Cloudflare bot challenge as turned away, not
dead. Not found, gone, server faults, timeouts and no answer are still dead. When the story is refused, the
card names the links that did not open with what each answered.

PROVEN: `tests/trendLinkCheck.test.ts` (local test database and stand-ins, no live web).
UNPROVEN: what the two links in the refused story answered to the Worker (not recorded at the time). A story
still stops on one cited dead link. The other Learning Club checks, Productions and the blog keep the old check.
