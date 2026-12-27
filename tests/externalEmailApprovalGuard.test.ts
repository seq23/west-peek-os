import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import {
  EXTERNAL_EMAIL_APPROVAL_PREFIX,
  ExternalEmailApprovalError,
  assertExternalEmailApprovalValid,
  formatExternalEmailApproval,
  sendPartnerEmail,
  sendPartnersLetter,
  tlcCcKept,
} from "../src/worker/services/execEmail";
import { TLC_PRICING_NOTICE_OBJECT } from "../src/shared/tlc/learningClub";

let t: TestDb;
let env: Env;
const sends: Array<{ to: string | string[]; cc?: string[]; subject: string; text: string }> = [];

const SEQUOIA = "sequoia@westpeek.ventures";
const SCOOTER = "scooter@westpeek.ventures";

beforeAll(async () => {
  t = await createTestDb();
  env = {
    ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs } as Partial<Env>),
    RESEND_API_KEY: "re_test",
    WP_OS_EMAIL_SEND: "enabled",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
  } as Env;

  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; cc?: string[]; subject: string; text: string };
      sends.push({ to: b.to, cc: b.cc, subject: b.subject, text: b.text });
      return new Response(JSON.stringify({ id: `re_${sends.length}` }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });
});

afterEach(() => {
  sends.length = 0;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

describe("Mandatory External-Email Approval Hard Gate", () => {
  const sampleSpec = {
    from: "Wynn · West Peek <wynn@joinwestpeek.com>",
    to: "maya@acme-ai.example",
    cc: "sequoia@westpeek.ventures",
    subject: "The Learning Club — March 2027",
    body: "Hi Maya,\n\nWe are hosting The Learning Club in March 2027 in New York (dates flexible).\n\nBest,\nWynn\n\n2055 Lombard St #471024, San Francisco, CA 94147",
  };

  it("formatExternalEmailApproval produces [ACTION: WILL SEND EXTERNAL EMAIL] subject + exact verbatim headers and body", () => {
    const formatted = formatExternalEmailApproval(sampleSpec);
    expect(formatted.subject.startsWith(EXTERNAL_EMAIL_APPROVAL_PREFIX)).toBe(true);
    expect(formatted.block).toContain(`From: ${sampleSpec.from}`);
    expect(formatted.block).toContain(`To: ${sampleSpec.to}`);
    expect(formatted.block).toContain(`Cc: ${sampleSpec.cc}`);
    expect(formatted.block).toContain(`Subject: ${sampleSpec.subject}`);
    expect(formatted.block).toContain(sampleSpec.body);

    expect(() => assertExternalEmailApprovalValid(formatted.subject, formatted.block, sampleSpec)).not.toThrow();
  });

  it("throws ExternalEmailApprovalError when subject prefix is missing", () => {
    const formatted = formatExternalEmailApproval(sampleSpec);
    expect(() =>
      assertExternalEmailApprovalValid("Wynn: Draft ready for Acme AI", formatted.block, sampleSpec),
    ).toThrow(ExternalEmailApprovalError);
  });

  it("throws ExternalEmailApprovalError when any verbatim header (From/To/Cc/Subject) is missing", () => {
    const formatted = formatExternalEmailApproval(sampleSpec);
    for (const header of ["From:", "To:", "Cc:", "Subject:"]) {
      const broken = formatted.block
        .split("\n")
        .filter((line) => !line.startsWith(header))
        .join("\n");
      expect(() => assertExternalEmailApprovalValid(formatted.subject, broken, sampleSpec)).toThrow(
        ExternalEmailApprovalError,
      );
    }
  });

  it("throws ExternalEmailApprovalError when body is missing or truncated/summarized", () => {
    const formatted = formatExternalEmailApproval(sampleSpec);
    const summarized = formatted.block.replace(sampleSpec.body, "[Summary: pitch to Acme AI for March 2027]");
    expect(() => assertExternalEmailApprovalValid(formatted.subject, summarized, sampleSpec)).toThrow(
      ExternalEmailApprovalError,
    );

    const emptyBody = [
      `From: ${sampleSpec.from}`,
      `To: ${sampleSpec.to}`,
      `Cc: ${sampleSpec.cc}`,
      `Subject: ${sampleSpec.subject}`,
      "",
    ].join("\n");
    expect(() => assertExternalEmailApprovalValid(formatted.subject, emptyBody)).toThrow(ExternalEmailApprovalError);
  });

  it("enforces the hard gate inside sendPartnerEmail and sendPartnersLetter without breaking internal emails", async () => {
    const formatted = formatExternalEmailApproval(sampleSpec);

    // 1. Missing prefix in sendPartnerEmail throws hard error and sends nothing
    await expect(
      sendPartnerEmail(env, {
        kind: "approval_request",
        to: SEQUOIA,
        objectType: "tlc_drip_message",
        objectId: "tdm_bad_1",
        firmScope: "west-peek",
        externalEmailApproval: sampleSpec,
        email: {
          employee: "Wynn",
          what: "Draft for Acme AI",
          tldr: "Approve this draft.",
          sections: [],
          laidOut: {
            subject: "Wynn: Draft for Acme AI",
            text: formatted.block,
            html: `<pre>${formatted.block}</pre>`,
          },
        },
      }),
    ).rejects.toThrow(ExternalEmailApprovalError);
    expect(sends).toHaveLength(0);

    // 2. Truncated body in sendPartnersLetter throws hard error and sends nothing
    await expect(
      sendPartnersLetter(env, {
        kind: "approval_request",
        to: [SEQUOIA],
        employee: "Wynn",
        subject: formatted.subject,
        text: `From: ${sampleSpec.from}\nTo: ${sampleSpec.to}\nCc: ${sampleSpec.cc}\nSubject: ${sampleSpec.subject}\n\nTruncated summary.\n\n— Wynn`,
        objectType: "tlc_drip_message",
        objectId: "tdm_bad_2",
        firmScope: "west-peek",
        externalEmailApproval: sampleSpec,
      }),
    ).rejects.toThrow(ExternalEmailApprovalError);
    expect(sends).toHaveLength(0);

    // 3. Valid external-email approval passes and sends to Sequoia
    const okRes = await sendPartnerEmail(env, {
      kind: "approval_request",
      to: SEQUOIA,
      objectType: "tlc_drip_message",
      objectId: "tdm_good_1",
      firmScope: "west-peek",
      externalEmailApproval: sampleSpec,
      email: {
        employee: "Wynn",
        what: "Approve external email",
        tldr: "Approve in Drafts Queue.",
        sections: [],
        laidOut: {
          subject: formatted.subject,
          text: `${formatted.block}\n\nApprove in Drafts Queue: https://os.joinwestpeek.com/#/learning-club`,
          html: `<pre>${formatted.block}</pre>`,
        },
      },
    });
    expect(okRes.sent).toBe(true);
    expect(sends).toHaveLength(1);
    expect(sends[0]!.subject.startsWith(EXTERNAL_EMAIL_APPROVAL_PREFIX)).toBe(true);
    expect(sends[0]!.text).toContain(sampleSpec.body);

    // 4. Internal non-external partner email (Wren) is completely unaffected
    sends.length = 0;
    const internalRes = await sendPartnerEmail(env, {
      kind: "approval_request",
      to: SEQUOIA,
      objectType: "work_card",
      objectId: "wc_internal_1",
      firmScope: "west-peek",
      email: {
        employee: "Wren",
        what: "Weekly status",
        tldr: "Everything is on track this week.",
        sections: [
          { label: "What I did", bullets: ["Reviewed 3 portfolio updates."] },
          { label: "Your call", bullets: ["Nothing needed from you."] },
        ],
      },
    });
    expect(internalRes.sent).toBe(true);
    expect(sends).toHaveLength(1);
    expect(sends[0]!.subject).toBe("Wren: Weekly status");
  });

  it("preserves Sequoia-first / both-partners-on-pricing approval (tlcCcKept)", () => {
    expect(tlcCcKept("tlc_drip_message", SEQUOIA)).toBe(true);
    expect(tlcCcKept("tlc_drip_message", SCOOTER)).toBe(false);
    expect(tlcCcKept(TLC_PRICING_NOTICE_OBJECT, SCOOTER)).toBe(true);
  });
});
