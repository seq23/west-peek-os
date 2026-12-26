import { expect, test, type Page } from "@playwright/test";
import { gotoSurface } from "./support/nav";

/**
 * HER EMERGENCY CLAUDE KEY SWITCH, CLICKED THROUGH (her ask, 26 Dec 2026: "i fel like i want to have an emergency
 * switch in the UX to use my personal claude key"). The real server has no Boss OS behind it here, so it says it
 * cannot read the switch and never claims it is on or off. The on and off states are walked against a stand-in for
 * the server's own answer. Scooter, a Managing Partner too, never sees the card.
 */

const PATH = "**/api/developer/emergency-key";
const HOUR = 3_600_000;

test.use({ viewport: { width: 390, height: 844 } });

async function signInAs(page: Page, email: string, name: string): Promise<void> {
  await page.goto("/");
  const login = page.getByTestId("dev-login-email");
  await login.waitFor({ state: "visible" });
  await login.fill(email);
  await page.getByTestId("dev-login-submit").click();
  await expect(page.getByTestId("identity-status")).toContainText(name);
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

async function fits(page: Page, width: number): Promise<void> {
  const box = await page.getByTestId("emergency-key-card").boundingBox();
  expect(box && box.x >= 0 && box.x + box.width).toBeLessThanOrEqual(width);
  // What sticks out past the screen is named in the failure, so a red run says which box to fix.
  const { scrollWidth, wide } = await page.evaluate((limit) => {
    const wide = [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((el) => el.getBoundingClientRect().right > limit + 0.5)
      .slice(0, 12)
      .map((el) => `${el.tagName}.${el.className}[${el.dataset.testid ?? ""}] ${Math.round(el.getBoundingClientRect().right)}`);
    return { scrollWidth: document.documentElement.scrollWidth, wide };
  }, width);
  expect(scrollWidth, wide.join("\n")).toBeLessThanOrEqual(width);
}

test("the real server with no Boss OS behind it says it cannot read the switch", async ({ page }) => {
  await signInAs(page, "sequoia@westpeek.ventures", "Sequoia");
  await gotoSurface(page, "Set up");
  await expect(page.getByTestId("emergency-key-state")).toContainText("it is not known whether it is on");
  await expect(page.getByTestId("emergency-key-on")).toHaveCount(0);
  await expect(page.getByTestId("emergency-key-off")).toBeVisible();
});

test("her switch turns on with a countdown and the spend, and turns off, at phone and laptop widths", async ({ page }, info) => {
  await signInAs(page, "sequoia@westpeek.ventures", "Sequoia");
  const errors = collectErrors(page);

  let until: number | null = null;
  const posted: unknown[] = [];
  await page.route(PATH, async (route) => {
    const request = route.request();
    const now = Date.now();
    if (request.method() === "POST") {
      const body = request.postDataJSON() as { on: boolean };
      posted.push(body);
      until = body.on ? now + 24 * HOUR : null;
    }
    await route.fulfill({
      json: { state: until === null ? "off" : "on", until, spentCents: until === null ? null : 137, now, last: null },
    });
  });

  await gotoSurface(page, "Set up");
  const state = page.getByTestId("emergency-key-state");
  await expect(state).toContainText("Off. Your key is not used.");
  // Claimed on screen: what the switch does not reach yet (chiefs and first reads never use her key on this head).
  await expect(page.getByTestId("emergency-key-not-yet")).toContainText("Wren, Walker and first reads do not use your key yet");
  await page.getByTestId("emergency-key-on").click();
  await expect(state).toContainText("Turns itself off");
  await expect(state).toContainText(/in (24 h 0 min|23 h 59 min)/);
  await expect(state).toContainText("$1.37");

  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.getByTestId("emergency-key-card").scrollIntoViewIfNeeded();
      await fits(page, width);
      await page.getByTestId("emergency-key-card").screenshot({ path: info.outputPath(`card-${width}-${colorScheme}.png`) });
    }
  }

  // A wider UI font (Linux, Android) must not push the Set up page sideways: the Mac's own font hid this once.
  await page.setViewportSize({ width: 320, height: 844 });
  await page.addStyleTag({ content: ":root { --font-ui: Verdana, 'DejaVu Sans', sans-serif; }" });
  await fits(page, 320);

  await page.getByTestId("emergency-key-off").click();
  await expect(state).toContainText("Off. Your key is not used.");
  expect(posted).toEqual([{ on: true }, { on: false }]);
  expect(errors).toEqual([]);
});

test("Scooter never sees the card", async ({ page }) => {
  await signInAs(page, "scooter@westpeek.ventures", "Scooter Taylor");
  let asked = 0;
  page.on("request", (r) => { if (r.url().endsWith("/api/developer/emergency-key")) asked += 1; });
  await gotoSurface(page, "Set up");
  await expect(page.getByTestId("setup-page")).toBeVisible();
  await expect(page.getByTestId("emergency-key-card")).toHaveCount(0);
  expect(asked).toBe(0);
});
