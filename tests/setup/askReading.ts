import { vi } from "vitest";

// Every suite: a card's reading of a partner's request comes from the test stand-in (tests/helpers/askReadingStandIn.ts)
// unless the test passes its own reader. Wraps askReading only, so suites that mock runAi keep their own mock.
vi.mock("../../src/worker/services/askReading", async (orig) => (await import("../helpers/askReadingStandIn")).withAskReading(await orig()));
