// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { APPROVED_REPLY } from "../src/shared/work/previewReplies";
import type { WorkCardRow } from "../src/client/pages/work/types";

/**
 * THE PREVIEW PANEL SAYS ITS OUTCOME NEXT TO ITS BUTTONS (28 Sep 2026).
 *
 * The incident: a partner pressed "Publish it" on the Work page, the server refused, and the refusal went to the
 * page-level notice at the top of the page, nowhere near the button. To her, nothing happened.
 *
 * Pinned here, in a real DOM (jsdom) against the real component:
 *   · what a door says back renders INSIDE the panel (`work-card-preview-message-<id>`), and still
 *     reaches the page-level notice;
 *   · EITHER PARTNER PUBLISHES (her ruling, 13 Dec 2026): one press, one call, on a card handed to the other partner
 *     too. The old "Only <primary> can approve this now" and "Take it back and publish it" are gone.
 */

const fake = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; body: unknown }>,
  answer: ((_path: string) => ({ status: 200, data: {} })) as (path: string) => { status: number; data: unknown },
}));

vi.mock("../src/client/lib/api", () => ({
  api: vi.fn(async (path: string, options: { method?: string; body?: unknown } = {}) => {
    fake.calls.push({ path, body: options.body });
    return fake.answer(path);
  }),
}));

import { PreviewReadyPanel } from "../src/client/pages/work/PreviewReadyPanel";

const CARD_ID = "wc_77f52b33";
const REFUSAL = "This preview was already answered.";
const card = { id: CARD_ID, title: "Community site redesign", state: "BLOCKED", owner_name: "Porter", requested_by_email: "scooter@westpeek.ventures", secondary_partner_email: "sequoia@westpeek.ventures" } as unknown as WorkCardRow;

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let pageNotice: string | null;

function mount(): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root.render(
      createElement(PreviewReadyPanel, {
        card,
        link: "https://work-wpc-77f52b33.west-peek-community.pages.dev",
        missing: [],
        busy: false,
        setBusy: () => {},
        setMessage: (next: string | null) => {
          pageNotice = next;
        },
        reload: () => {},
      }),
    );
  });
}

const byId = (id: string): HTMLElement | null => host.querySelector(`[data-testid="${id}-${CARD_ID}"]`);

async function click(id: string): Promise<void> {
  const el = byId(id);
  if (!el) throw new Error(`no element ${id}-${CARD_ID}`);
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

beforeEach(() => {
  fake.calls.length = 0;
  fake.answer = () => ({ status: 200, data: {} });
  pageNotice = null;
  document.body.innerHTML = "";
});

describe("PreviewReadyPanel — the outcome is said next to the buttons", () => {
  it("either partner publishes with one press: no 'Only … can approve', nothing to take back first", async () => {
    mount();
    expect(byId("work-card-preview-publish")?.textContent).toBe("Publish it");
    expect((byId("work-card-preview-publish") as HTMLButtonElement).disabled).toBe(false);
    expect(host.textContent).not.toMatch(/only .* can approve|take it back/i);
    await click("work-card-preview-publish");
    expect(fake.calls).toEqual([{ path: `/api/work-cards/${CARD_ID}/unblock`, body: { action: "ANSWER", text: APPROVED_REPLY } }]);
    expect(byId("work-card-preview-message")!.textContent).toContain(`"${APPROVED_REPLY}"`);
  });

  it("a refusal from the publish door renders inside the panel, not only at the top of the page", async () => {
    mount();
    fake.answer = () => ({ status: 403, data: { error: "refused", detail: REFUSAL } });
    await click("work-card-preview-publish");
    const inline = byId("work-card-preview-message");
    expect(inline).not.toBeNull();
    expect(inline!.textContent).toContain(REFUSAL);
    // Inside the panel — a descendant of the preview section, not a sibling somewhere above it.
    expect(byId("work-card-preview-ready")!.contains(inline)).toBe(true);
    expect(pageNotice).toContain(REFUSAL);
  });
});
