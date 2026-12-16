import { expect, test } from "@playwright/test";
import { gotoSurface } from "./support/nav";

/**
 * HER AGY AND CODEX SWITCH, CLICKED THROUGH AT 390 PX (her ruling 10 Dec 2026: "i want agy and codex to be available
 * in a switch to flip manually if i want in the settings in the UX"). She sees it off, flips it on, sees it on with
 * the day it changed, flips it back off; the console stays clean. Scooter, a Managing Partner too, never sees it.
 */

test.use({ viewport: { width: 390, height: 844 } });

async function signInAs(page: import("@playwright/test").Page, email: string, name: string): Promise<void> {
  await page.goto("/");
  const login = page.getByTestId("dev-login-email");
  await login.waitFor({ state: "visible" });
  await login.fill(email);
  await page.getByTestId("dev-login-submit").click();
  await expect(page.getByTestId("identity-status")).toContainText(name);
}

test("her switch: off by default, flips on and back off at 390 px, console clean", async ({ page }) => {
  await signInAs(page, "sequoia@westpeek.ventures", "Sequoia");
  // Errors counted from her signed-in page on (the sign-in page's own /api/me is a 401 before she signs in).
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  await gotoSurface(page, "Cockpit");
  await expect(page.getByTestId("ai-ops-page")).toBeVisible();

  const toggle = page.getByTestId("backup-lanes-toggle");
  const state = page.getByTestId("backup-lanes-state");
  await expect(toggle).not.toBeChecked();
  await expect(state).toContainText("agy and Codex are not used");

  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(state).toContainText("after West Peek's own Claude plan cannot, before its capped API credit");
  await expect(state).toContainText("Last changed");
  const box = await page.getByTestId("backup-lanes").boundingBox();
  expect(box && box.x + box.width).toBeLessThanOrEqual(390);

  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(state).toContainText("agy and Codex are not used");
  expect(errors).toEqual([]);
});

test("anyone but her never sees the switch", async ({ page }) => {
  await signInAs(page, "scooter@westpeek.ventures", "Scooter Taylor");
  // Wait for the route's own answer first, so an empty page that has not asked yet can never pass this.
  const answer = page.waitForResponse((r) => r.url().endsWith("/api/ai/backup-lanes") && r.request().method() === "GET");
  await gotoSurface(page, "Cockpit");
  expect((await answer).status()).toBe(404);
  await expect(page.getByTestId("ai-ops-page")).toBeVisible();
  await expect(page.getByTestId("ai-ops-page")).not.toContainText("agy and Codex");
  await expect(page.getByTestId("backup-lanes")).toHaveCount(0);
});
