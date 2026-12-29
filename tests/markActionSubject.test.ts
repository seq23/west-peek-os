import { describe, expect, it } from "vitest";
import { markActionSubject } from "../src/shared/email/partnerAction";
import { sendViaGmail } from "../src/worker/effects/googleClient";
import type { Env } from "../src/worker/env";

// An empty do-not-contact list.
const env = { WP_OS_DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } } as unknown as Env;

describe("ACTION REQUIRED on every email that asks its reader to act", () => {
  it("leads the subject with ACTION REQUIRED when the body has a to-do or not-live heading", () => {
    expect(markActionSubject("Venue contract", "Hi,\n\nYOUR TO-DO\nSign page 3.")).toBe("ACTION REQUIRED: Venue contract");
    expect(markActionSubject("Launch", "A) Not live until you reply:\nWhich date?")).toBe("ACTION REQUIRED: Launch");
  });
  it("leaves an email with no ask alone, so a note or cold email never says ACTION REQUIRED", () => {
    expect(markActionSubject("Weekly note", "All good this week. Your to-do list is empty, nothing needed.")).toBe("Weekly note");
  });
  it("never doubles a mark or touches the external-send approval prefix", () => {
    expect(markActionSubject("ACTION REQUIRED: Venue", "YOUR TO-DO\nx")).toBe("ACTION REQUIRED: Venue");
    expect(markActionSubject("[ACTION: WILL SEND EXTERNAL EMAIL] To Acme", "YOUR TO-DO\nx")).toBe("[ACTION: WILL SEND EXTERNAL EMAIL] To Acme");
  });
  it("is applied at the Gmail transport, so the sent subject carries it", async () => {
    let raw = "";
    const fetchImpl = (async (_u: string, init: { body: string }) => {
      const b64 = JSON.parse(init.body).raw.replace(/-/g, "+").replace(/_/g, "/");
      raw = new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
      return new Response(JSON.stringify({ id: "1", threadId: "t" }), { status: 200 });
    }) as unknown as typeof fetch;
    await sendViaGmail(env, "tok", { to: "a@example.com", from: "b@example.com", subject: "Contract", text: "YOUR TO-DO\nSign it." }, fetchImpl);
    expect(raw).toMatch(/ACTION REQUIRED: Contract/);
  });
});
