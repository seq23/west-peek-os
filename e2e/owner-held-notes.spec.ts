// A NOTE KEPT OFF THE OWNER'S INBOX ON A PHONE (26 Dec 2026): it is on the Notifications page, marked "not emailed",
// and "Read it" opens every word of it at 320 and 390 px, light and dark, with nothing wider than the phone. A marked
// TEST row in the gate's own shape goes into the local database; the page is read the way she would read it.
import { expect, test } from "@playwright/test";
import { signIn } from "./support/measure";
import { provisionLocalD1 } from "./support/provision";

const LINK = "https://os.joinwestpeek.com/work/wc_test_0000000000000000000000000000000000000000000000000000";

for (const width of [320, 390]) {
  for (const scheme of ["light", "dark"] as const) {
    test(`the owner reads a note that was not emailed at ${width} px, ${scheme}`, async ({ page }, testInfo) => {
      const id = `ntf_test_held_${width}_${scheme}`;
      const title = `TEST Walker: a question for you (${width} ${scheme})`;
      provisionLocalD1(
        `INSERT OR IGNORE INTO notification (id, kind, severity, title, body, firm_user_id, dedupe_key)
         VALUES ('${id}', 'EMPLOYEE_EXCEPTION', 'INFO', '${title}', 'TEST first line of the note.
TEST second line: ${LINK}', 'fu_sequoia_taylor', 'ownermail:page:question:work_card:wc_test:${width}${scheme}')`,
      );
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height: 844 });
      await signIn(page);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (entry) => { if (entry.type() === "error") errors.push(entry.text()); });
      // By address: on the home page at phone widths the header button is hidden.
      await page.goto("/#/notifications");
      await expect(page.getByTestId("notifications-page")).toBeVisible();
      const row = page.getByTestId(`notification-${id}`);
      await expect(row).toContainText(title);
      await expect(row).toContainText("not emailed");
      await expect(row.getByText("TEST first line of the note.")).toBeHidden();
      await row.getByText("Read it").click();
      await expect(row.getByText("TEST first line of the note.")).toBeVisible();
      await expect(row).toContainText(LINK);
      // Nothing on the page is wider than the phone, with the note open.
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await row.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`held-${width}-${scheme}.png`) });
      expect(errors).toEqual([]);
    });
  }
}
