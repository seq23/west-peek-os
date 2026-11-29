// THE SITES LIST ON A PHONE (chiefs PR 2): the owner adds and removes a site for Wren at 320 and 390 px, light and
// dark. A marked TEST site goes in through the real form and route, the stored row is read back, and the remove takes
// it out of the database, not only off the screen. Fails on a page wider than the phone.
import { expect, test } from "@playwright/test";
import { PARTNERS } from "../src/shared/registry/partners";
import { gotoSurface } from "./support/nav";
import { queryLocalD1 } from "./support/provision";

const owner = PARTNERS.find((partner) => partner.firstName === "Sequoia")!;

for (const width of [320, 390]) {
  for (const scheme of ["light", "dark"] as const) {
    test(`the owner adds and removes a TEST site for Wren at ${width} px, ${scheme}`, async ({ page }, testInfo) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height: 844 });
      const origin = `https://test-sites-${width}-${scheme}.example`;
      await page.goto("/");
      await page.getByTestId("dev-login-email").fill(owner.email);
      await page.getByTestId("dev-login-submit").click();
      await expect(page.getByTestId("identity-status")).toContainText(owner.fullName);
      // The signed-out identity probe before the dev login answers 401 by design; from here on the console is clean.
      page.on("console", (entry) => { if (entry.type() === "error") errors.push(entry.text()); });
      await gotoSurface(page, "Employees");
      await page.getByTestId("employee-open-aie_wren").click();
      const sites = page.getByRole("region", { name: "Wren’s sites" });
      await expect(sites).toBeVisible();
      await sites.getByLabel("Add a site").fill(origin);
      await sites.getByRole("button", { name: "Add site" }).click();
      const row = sites.getByTestId("chief-site").filter({ hasText: origin });
      await expect(row).toBeVisible();
      expect(queryLocalD1<{ mode: string; private: number }>(`SELECT mode, private FROM chief_site WHERE chief_id = 'aie_wren' AND origin = '${origin}'`))
        .toEqual([{ mode: "READ", private: 0 }]);
      // Nothing on the page is wider than the phone.
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await row.scrollIntoViewIfNeeded();
      await sites.screenshot({ path: testInfo.outputPath(`sites-${width}-${scheme}.png`) });
      await row.getByRole("button", { name: "Remove" }).click();
      await row.getByRole("button", { name: "Confirm remove" }).click();
      await expect(row).toHaveCount(0);
      expect(queryLocalD1(`SELECT id FROM chief_site WHERE chief_id = 'aie_wren' AND origin = '${origin}'`)).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
}
