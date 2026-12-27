import { vi } from "vitest";

// Every suite: a card's reading of a partner's request comes from the test stand-in (tests/helpers/askReadingStandIn.ts)
// unless the test passes its own reader. Wraps askReading only, so suites that mock runAi keep their own mock.
vi.mock("../../src/worker/services/askReading", async (orig) => (await import("../helpers/askReadingStandIn")).withAskReading(await orig()));
// The reading of an ask a chief is about to send Sequoia (ownerAsk.ts): with no model in a suite, every ask would be
// held as unread. The stand-in lets it through; tests/ownerAsk.test.ts sets its own reader, or restores the real one.
vi.mock("../../src/worker/services/ownerAsk", async (orig) => {
  const real = await orig<typeof import("../../src/worker/services/ownerAsk")>();
  real.setOwnerAskReader(async () => "not_an_ask");
  return real;
});
