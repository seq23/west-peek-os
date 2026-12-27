import { vi } from "vitest";

// Every suite: the real gate on the owner's inbox runs (page record, Wren told, her address removed). It is only
// watched, so a suite that asks what she was told can see a held note too (tests/helpers/ownerPage.ts, seeHeld).
vi.mock("../../src/worker/services/ownerMailGate", async (orig) => {
  const real = await orig<typeof import("../../src/worker/services/ownerMailGate")>();
  const { toldHeld } = await import("../helpers/ownerPage");
  return {
    ...real,
    gateOwnerMail: async (...args: Parameters<typeof real.gateOwnerMail>) => {
      const out = await real.gateOwnerMail(...args);
      toldHeld(args[1], out);
      return out;
    },
  };
});
